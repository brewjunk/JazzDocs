//! Draws strokes of the Highlight Brush the way the app shows them. The drawings that viewers make
//! themselves cover the text below instead of coloring the paper around it.

use super::annotations::{parse_hex_color_rgb, resolved_stroke_width};
use super::geometry::PageBox;
use super::types::{PdfAnnotation, PdfAnnotationKind};
use lopdf::{dictionary, Document, Object, ObjectId, Stream};
use std::fmt::Write as _;

/// The brush is ink that lets the page shine through.
pub(super) fn is_brush_stroke(annotation: &PdfAnnotation) -> bool {
    annotation.kind == PdfAnnotationKind::Ink
        && annotation.opacity.is_some_and(|opacity| opacity > 0.0 && opacity < 0.99)
}

/// Gives the entry `id` a drawing, in the coordinates of its page.
pub(super) fn draw_brush_stroke(
    doc: &mut Document,
    id: ObjectId,
    annotation: &PdfAnnotation,
    page_box: PageBox,
) {
    let Some(rect) = doc.get_dictionary(id).ok().and_then(|dict| dict.get(b"Rect").ok()).cloned()
    else {
        return;
    };
    let opacity = f64::from(annotation.opacity.unwrap_or(1.0)).clamp(0.05, 1.0);
    let drawing = doc.add_object(Stream::new(
        dictionary! {
            "Type" => "XObject",
            "Subtype" => "Form",
            "BBox" => rect,
            "Resources" => dictionary! {
                "ExtGState" => dictionary! {
                    "GS" => dictionary! {
                        "Type" => "ExtGState",
                        "CA" => Object::Real(opacity),
                        "BM" => "Multiply",
                    },
                },
            },
        },
        stroke_content(annotation, page_box).into_bytes(),
    ));
    if let Ok(dict) = doc.get_dictionary_mut(id) {
        dict.set("AP", dictionary! { "N" => drawing });
    }
}

/// The same curves as `buildSmoothSvgPath` in `src/lib/pdfAnnotations.ts`.
fn stroke_content(annotation: &PdfAnnotation, page_box: PageBox) -> String {
    let (r, g, b) = parse_hex_color_rgb(&annotation.color);
    let width = resolved_stroke_width(annotation);
    let mut out = format!("/GS gs {r:.4} {g:.4} {b:.4} RG {width:.2} w 1 J 1 j\n");
    for stroke in &annotation.ink_strokes {
        let points: Vec<(f64, f64)> = stroke
            .iter()
            .map(|pt| page_box.to_page(f64::from(pt.x), f64::from(pt.y)))
            .collect();
        let (Some(first), Some(last)) = (points.first(), points.last()) else {
            continue;
        };
        let _ = write!(out, "{:.2} {:.2} m ", first.0, first.1);
        let mut from = *first;
        for pair in points.get(1..).unwrap_or_default().windows(2) {
            let (control, next) = (pair[0], pair[1]);
            let to = ((control.0 + next.0) / 2.0, (control.1 + next.1) / 2.0);
            // PDF only has cubic curves.
            let toward = |end: (f64, f64)| {
                (end.0 + (control.0 - end.0) * 2.0 / 3.0, end.1 + (control.1 - end.1) * 2.0 / 3.0)
            };
            let (c1, c2) = (toward(from), toward(to));
            let _ = write!(
                out,
                "{:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c ",
                c1.0, c1.1, c2.0, c2.1, to.0, to.1
            );
            from = to;
        }
        let _ = writeln!(out, "{:.2} {:.2} l S", last.0, last.1);
    }
    out
}
