//! The one place that converts between positions on the displayed page, which the app uses, and
//! page space, in which a **PDF Document** stores them.
//!
//! A normalized position runs from 0 to 1 from the upper left corner of the page as the user
//! sees it: cut to its visible part and turned by its rotation. Page space knows neither.

use super::types::{PdfAnnotation, PdfImagePlacement, PdfNormalizedPoint, PdfNormalizedRect};
use pdfium_render::prelude::{PdfPage, PdfPageRenderRotation, PdfPoints, PdfRect};

/// The visible part of a page, in page space, and how far viewers turn it clockwise.
#[derive(Debug, Clone, Copy)]
pub(super) struct PageBox {
    pub(super) origin_x: f64,
    pub(super) origin_y: f64,
    pub(super) width: f64,
    pub(super) height: f64,
    pub(super) rotation: i32,
}

/// Where a normalized position ends up when the page is turned clockwise in steps of 90 degrees.
fn turn((x, y): (f64, f64), degrees: i32) -> (f64, f64) {
    match degrees.rem_euclid(360) {
        90 => (1.0 - y, x),
        180 => (1.0 - x, 1.0 - y),
        270 => (y, 1.0 - x),
        _ => (x, y),
    }
}

/// The nearest quarter turn, from 0 to 270 degrees.
pub(super) fn quarter_turn(degrees: f64) -> u16 {
    ((degrees / 90.0).round() as i32 * 90).rem_euclid(360) as u16
}

pub(super) fn rotation_to_degrees(rotation: PdfPageRenderRotation) -> u16 {
    match rotation {
        PdfPageRenderRotation::None => 0,
        PdfPageRenderRotation::Degrees90 => 90,
        PdfPageRenderRotation::Degrees180 => 180,
        PdfPageRenderRotation::Degrees270 => 270,
    }
}

impl PageBox {
    pub(super) fn of_page(page: &PdfPage<'_>) -> Self {
        let rotation = rotation_to_degrees(page.rotation().unwrap_or(PdfPageRenderRotation::None));
        // PDFium's bounding box is the visible part of the page, with inherited entries applied.
        let bounds = page.boundaries().bounding().map(|b| b.bounds).unwrap_or_else(|_| {
            let (width, height) = match rotation {
                90 | 270 => (page.height(), page.width()),
                _ => (page.width(), page.height()),
            };
            PdfRect::new(PdfPoints::ZERO, PdfPoints::ZERO, height, width)
        });
        Self {
            origin_x: f64::from(bounds.left().value),
            origin_y: f64::from(bounds.bottom().value),
            width: f64::from(bounds.width().value),
            height: f64::from(bounds.height().value),
            rotation: i32::from(rotation),
        }
    }

    pub(super) fn is_empty(&self) -> bool {
        self.width <= 0.0 || self.height <= 0.0
    }

    /// The part that both boxes cover, with the rotation of this one.
    pub(super) fn intersection(&self, other: &Self) -> Option<Self> {
        let left = self.origin_x.max(other.origin_x);
        let bottom = self.origin_y.max(other.origin_y);
        let right = (self.origin_x + self.width).min(other.origin_x + other.width);
        let top = (self.origin_y + self.height).min(other.origin_y + other.height);
        let common = Self {
            origin_x: left,
            origin_y: bottom,
            width: right - left,
            height: top - bottom,
            rotation: self.rotation,
        };
        (!common.is_empty()).then_some(common)
    }

    fn normalized(&self, x: f64, y: f64) -> (f64, f64) {
        let across = (x - self.origin_x) / self.width;
        let down = 1.0 - (y - self.origin_y) / self.height;
        let (x, y) = turn((across, down), self.rotation);
        (x.clamp(0.0, 1.0), y.clamp(0.0, 1.0))
    }

    /// Turns a normalized position into one in page space.
    pub(super) fn to_page(self, x: f64, y: f64) -> (f64, f64) {
        let (across, down) = turn((x.clamp(0.0, 1.0), y.clamp(0.0, 1.0)), -self.rotation);
        (
            self.origin_x + across * self.width,
            self.origin_y + (1.0 - down) * self.height,
        )
    }

    pub(super) fn normalized_point(&self, x: f64, y: f64) -> PdfNormalizedPoint {
        let (x, y) = self.normalized(x, y);
        PdfNormalizedPoint {
            x: x as f32,
            y: y as f32,
        }
    }

    /// Returns `None` if the rectangle is empty or outside the visible part of the page.
    pub(super) fn normalized_rect(&self, rect: PdfRect) -> Option<PdfNormalizedRect> {
        if self.is_empty() {
            return None;
        }
        let corner = |x: PdfPoints, y: PdfPoints| {
            let (x, y) = self.normalized(f64::from(x.value), f64::from(y.value));
            (x as f32, y as f32)
        };
        let (x1, y1) = corner(rect.left(), rect.top());
        let (x2, y2) = corner(rect.right(), rect.bottom());
        let normalized = PdfNormalizedRect {
            left: x1.min(x2),
            top: y1.min(y2),
            width: (x2 - x1).abs(),
            height: (y2 - y1).abs(),
        };
        (normalized.width > 0.0 && normalized.height > 0.0).then_some(normalized)
    }

    /// The corners of a normalized rectangle in page space: upper left, upper right, lower left
    /// and lower right, as seen by someone looking at content that is turned by `rotation`.
    pub(super) fn page_corners(
        &self,
        rect: &PdfNormalizedRect,
        rotation: i32,
    ) -> [(f64, f64); 4] {
        let upright = rect.turned(-rotation);
        let (left, top) = (f64::from(upright.left), f64::from(upright.top));
        let (right, bottom) = (
            left + f64::from(upright.width),
            top + f64::from(upright.height),
        );
        [(left, top), (right, top), (left, bottom), (right, bottom)].map(|corner| {
            let (x, y) = turn(corner, rotation);
            self.to_page(x, y)
        })
    }
}

impl PdfNormalizedRect {
    /// Where the rectangle ends up when its page is turned clockwise.
    pub(super) fn turned(&self, degrees: i32) -> Self {
        let Self { left, top, width, height } = *self;
        let (left, top, width, height) = match degrees.rem_euclid(360) {
            90 => (1.0 - top - height, left, height, width),
            180 => (1.0 - left - width, 1.0 - top - height, width, height),
            270 => (top, 1.0 - left - width, height, width),
            _ => (left, top, width, height),
        };
        Self { left, top, width, height }
    }
}

impl PdfImagePlacement {
    /// Moves the image to where it ends up when its page is turned clockwise.
    pub(super) fn turn(&mut self, degrees: i32) {
        self.rect = self.rect.turned(degrees);
        self.rotation = quarter_turn(f64::from(self.rotation) + f64::from(degrees));
    }
}

impl PdfAnnotation {
    /// Moves the **Annotation** to where it ends up when its page is turned clockwise.
    pub(super) fn turn(&mut self, degrees: i32) {
        if degrees.rem_euclid(360) == 0 {
            return;
        }
        for rect in &mut self.rects {
            *rect = rect.turned(degrees);
        }
        for point in self.ink_strokes.iter_mut().flatten() {
            let (x, y) = turn((f64::from(point.x), f64::from(point.y)), degrees);
            (point.x, point.y) = (x as f32, y as f32);
        }
        if self.kind.is_text_markup() {
            self.text_rotation = quarter_turn(f64::from(self.text_rotation) + f64::from(degrees));
        }
    }
}
