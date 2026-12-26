use crate::core::CoreError;
use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};

const PAGE_WIDTH_PT: f32 = 612.0;
const PAGE_HEIGHT_PT: f32 = 792.0;
const MARGIN_X_PT: f32 = 54.0;
const MARGIN_TOP_PT: f32 = 54.0;
const MARGIN_BOTTOM_PT: f32 = 54.0;
const CONTENT_WIDTH_PT: f32 = PAGE_WIDTH_PT - 2.0 * MARGIN_X_PT;

const BODY_FONT_SIZE: f32 = 10.5;
const BODY_LINE_HEIGHT: f32 = 15.0;
const CODE_FONT_SIZE: f32 = 9.0;
const CODE_LINE_HEIGHT: f32 = 12.8;

#[derive(Debug, Clone, Copy)]
struct Rgb(f32, f32, f32);

impl Rgb {
    const INK: Self = Self(0.094, 0.094, 0.106);
    const HEADING_INK: Self = Self(0.035, 0.035, 0.043);
    const QUOTE_INK: Self = Self(0.247, 0.247, 0.275);
    const MUTED: Self = Self(0.443, 0.443, 0.478);
    const BORDER: Self = Self(0.831, 0.831, 0.847);
    const RULE: Self = Self(0.894, 0.894, 0.906);
    const SURFACE: Self = Self(0.957, 0.957, 0.961);
    const CODE_PILL: Self = Self(0.945, 0.945, 0.953);
    const LINK: Self = Self(0.114, 0.306, 0.847);
    const ACCENT: Self = Self(0.145, 0.388, 0.922);
    const QUOTE_BAR: Self = Self(0.631, 0.631, 0.667);

    fn fill(self) -> String {
        format!("{:.3} {:.3} {:.3} rg", self.0, self.1, self.2)
    }

    fn stroke(self) -> String {
        format!("{:.3} {:.3} {:.3} RG", self.0, self.1, self.2)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FontKey {
    Regular,     // /F1 Helvetica
    Bold,        // /F2 Helvetica-Bold
    Italic,      // /F3 Helvetica-Oblique
    BoldItalic,  // /F4 Helvetica-BoldOblique
    Mono,        // /F5 Courier
    MonoBold,    // /F6 Courier-Bold
}

impl FontKey {
    fn pdf_name(self) -> &'static str {
        match self {
            FontKey::Regular => "/F1",
            FontKey::Bold => "/F2",
            FontKey::Italic => "/F3",
            FontKey::BoldItalic => "/F4",
            FontKey::Mono => "/F5",
            FontKey::MonoBold => "/F6",
        }
    }

    fn is_mono(self) -> bool {
        matches!(self, FontKey::Mono | FontKey::MonoBold)
    }

    fn is_bold(self) -> bool {
        matches!(self, FontKey::Bold | FontKey::BoldItalic | FontKey::MonoBold)
    }
}

#[derive(Debug, Clone)]
struct StyledSpan {
    text: String,
    font: FontKey,
    code: bool,
    strike: bool,
    link: bool,
}

impl StyledSpan {
    fn effective_font_size(&self, base_size: f32) -> f32 {
        if self.code {
            base_size * 0.90
        } else {
            base_size
        }
    }

    fn pad_x(&self) -> f32 {
        if self.code { 2.5 } else { 0.0 }
    }

    fn width(&self, base_size: f32) -> f32 {
        let eff = self.effective_font_size(base_size);
        measure_text_width(&self.text, self.font, eff) + self.pad_x() * 2.0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Alignment {
    Left,
    Center,
    Right,
}

#[derive(Debug, Clone)]
enum ListMarker {
    Bullet,
    Ordered(String),
    Task(bool),
}

#[derive(Debug, Clone)]
struct ListItem {
    indent: usize,
    marker: ListMarker,
    spans: Vec<StyledSpan>,
}

#[derive(Debug, Clone)]
enum Block {
    Heading {
        level: u8,
        spans: Vec<StyledSpan>,
    },
    Paragraph {
        spans: Vec<StyledSpan>,
    },
    CodeBlock {
        language: String,
        lines: Vec<String>,
    },
    Blockquote {
        paragraphs: Vec<Vec<StyledSpan>>,
    },
    List {
        items: Vec<ListItem>,
    },
    Table {
        alignments: Vec<Alignment>,
        header: Vec<Vec<StyledSpan>>,
        rows: Vec<Vec<Vec<StyledSpan>>>,
    },
    Image {
        alt: String,
        src: String,
    },
    HorizontalRule,
}

enum ImageEncoding {
    RawRgb(Vec<u8>),
    JpegRgb(Vec<u8>),
    JpegGray(Vec<u8>),
}

struct EmbeddedImage {
    name: String,
    width_px: u32,
    height_px: u32,
    encoding: ImageEncoding,
}

struct PageBuilder {
    stream: String,
    image_names: Vec<String>,
}

impl PageBuilder {
    fn new() -> Self {
        let mut stream = String::with_capacity(2048);
        // Always paint explicit white paper background regardless of app Theme
        let _ = writeln!(
            &mut stream,
            "q 1 1 1 rg 0 0 {PAGE_WIDTH_PT:.2} {PAGE_HEIGHT_PT:.2} re f Q"
        );
        Self {
            stream,
            image_names: Vec::new(),
        }
    }
}

struct PdfLayout {
    pages: Vec<PageBuilder>,
    images: Vec<EmbeddedImage>,
    cursor_y: f32,
    base_dir: Option<PathBuf>,
}

impl PdfLayout {
    fn new(base_dir: Option<PathBuf>) -> Self {
        Self {
            pages: vec![PageBuilder::new()],
            images: Vec::new(),
            cursor_y: PAGE_HEIGHT_PT - MARGIN_TOP_PT,
            base_dir,
        }
    }

    fn current_page(&mut self) -> &mut PageBuilder {
        self.pages.last_mut().expect("at least one page")
    }

    fn available_height(&self) -> f32 {
        (self.cursor_y - MARGIN_BOTTOM_PT).max(0.0)
    }

    fn new_page(&mut self) {
        self.pages.push(PageBuilder::new());
        self.cursor_y = PAGE_HEIGHT_PT - MARGIN_TOP_PT;
    }

    fn ensure_space(&mut self, needed_pt: f32) {
        if self.available_height() < needed_pt
            && self.cursor_y < PAGE_HEIGHT_PT - MARGIN_TOP_PT - 1.0
        {
            self.new_page();
        }
    }

    fn advance_y(&mut self, delta: f32) {
        self.cursor_y -= delta;
    }

    fn render_blocks(&mut self, blocks: &[Block]) {
        for (idx, block) in blocks.iter().enumerate() {
            let is_first = idx == 0;
            match block {
                Block::Heading { level, spans } => {
                    self.render_heading(*level, spans, is_first);
                }
                Block::Paragraph { spans } => {
                    self.render_paragraph(spans, MARGIN_X_PT, CONTENT_WIDTH_PT, Rgb::INK);
                    self.advance_y(8.0);
                }
                Block::CodeBlock { language, lines } => {
                    self.render_code_block(language, lines);
                    self.advance_y(9.0);
                }
                Block::Blockquote { paragraphs } => {
                    self.render_blockquote(paragraphs);
                    self.advance_y(8.0);
                }
                Block::List { items } => {
                    self.render_list(items);
                    self.advance_y(8.0);
                }
                Block::Table {
                    alignments,
                    header,
                    rows,
                } => {
                    self.render_table(alignments, header, rows);
                    self.advance_y(10.0);
                }
                Block::Image { alt, src } => {
                    self.render_image(alt, src);
                    self.advance_y(10.0);
                }
                Block::HorizontalRule => {
                    self.ensure_space(16.0);
                    self.advance_y(6.0);
                    let y = self.cursor_y;
                    let page = self.current_page();
                    let _ = writeln!(
                        &mut page.stream,
                        "q {} 0.75 w {MARGIN_X_PT:.2} {y:.2} m {:.2} {y:.2} l S Q",
                        Rgb::BORDER.stroke(),
                        MARGIN_X_PT + CONTENT_WIDTH_PT
                    );
                    self.advance_y(10.0);
                }
            }
        }
    }

    fn render_heading(&mut self, level: u8, spans: &[StyledSpan], is_first: bool) {
        let (font_size, line_height, space_before, space_after, with_rule) = match level {
            1 => (21.0, 26.0, if is_first { 0.0 } else { 14.0 }, 10.0, true),
            2 => (16.0, 21.0, if is_first { 0.0 } else { 12.0 }, 8.0, true),
            3 => (13.5, 18.0, if is_first { 0.0 } else { 10.0 }, 6.0, false),
            4 => (11.5, 16.0, if is_first { 0.0 } else { 8.0 }, 5.0, false),
            _ => (10.5, 15.0, if is_first { 0.0 } else { 6.0 }, 4.0, false),
        };

        let bold_spans: Vec<StyledSpan> = spans
            .iter()
            .map(|s| StyledSpan {
                text: s.text.clone(),
                font: if s.code {
                    FontKey::MonoBold
                } else if matches!(s.font, FontKey::Italic | FontKey::BoldItalic) {
                    FontKey::BoldItalic
                } else {
                    FontKey::Bold
                },
                code: s.code,
                strike: s.strike,
                link: s.link,
            })
            .collect();

        let wrapped = wrap_styled_spans(&bold_spans, font_size, CONTENT_WIDTH_PT);
        let heading_height = (wrapped.len().max(1) as f32) * line_height
            + if with_rule { 6.0 } else { 0.0 }
            + space_after;
        // Keep heading together with at least 2 lines of following content
        self.ensure_space(space_before + heading_height + BODY_LINE_HEIGHT * 2.0);
        if self.cursor_y < PAGE_HEIGHT_PT - MARGIN_TOP_PT - 1.0 {
            self.advance_y(space_before);
        }

        for line in &wrapped {
            self.ensure_space(line_height);
            let baseline = self.cursor_y - font_size;
            self.draw_styled_line(line, MARGIN_X_PT, baseline, font_size, Rgb::HEADING_INK);
            self.advance_y(line_height);
        }

        if with_rule {
            let rule_y = self.cursor_y - 2.0;
            let page = self.current_page();
            let _ = writeln!(
                &mut page.stream,
                "q {} 0.75 w {MARGIN_X_PT:.2} {rule_y:.2} m {:.2} {rule_y:.2} l S Q",
                Rgb::RULE.stroke(),
                MARGIN_X_PT + CONTENT_WIDTH_PT
            );
            self.advance_y(6.0);
        }

        self.advance_y(space_after);
    }

    fn render_paragraph(
        &mut self,
        spans: &[StyledSpan],
        x: f32,
        max_width: f32,
        color: Rgb,
    ) {
        let wrapped = wrap_styled_spans(spans, BODY_FONT_SIZE, max_width);
        for line in &wrapped {
            self.ensure_space(BODY_LINE_HEIGHT);
            let baseline = self.cursor_y - BODY_FONT_SIZE;
            self.draw_styled_line(line, x, baseline, BODY_FONT_SIZE, color);
            self.advance_y(BODY_LINE_HEIGHT);
        }
    }

    fn render_blockquote(&mut self, paragraphs: &[Vec<StyledSpan>]) {
        let indent = 14.0;
        let x = MARGIN_X_PT + indent;
        let max_width = CONTENT_WIDTH_PT - indent;

        for (p_idx, spans) in paragraphs.iter().enumerate() {
            let wrapped = wrap_styled_spans(spans, BODY_FONT_SIZE, max_width);
            for line in &wrapped {
                self.ensure_space(BODY_LINE_HEIGHT);
                let top_y = self.cursor_y;
                let baseline = top_y - BODY_FONT_SIZE;
                let page = self.current_page();
                let _ = writeln!(
                    &mut page.stream,
                    "q {} {:.2} {:.2} 2.5 {:.2} re f Q",
                    Rgb::QUOTE_BAR.fill(),
                    MARGIN_X_PT + 3.0,
                    top_y - BODY_LINE_HEIGHT,
                    BODY_LINE_HEIGHT
                );
                self.draw_styled_line(line, x, baseline, BODY_FONT_SIZE, Rgb::QUOTE_INK);
                self.advance_y(BODY_LINE_HEIGHT);
            }
            if p_idx + 1 < paragraphs.len() {
                self.advance_y(5.0);
            }
        }
    }

    fn render_list(&mut self, items: &[ListItem]) {
        for item in items {
            let indent_pt = (item.indent.min(6) as f32) * 14.0;
            let marker_x = MARGIN_X_PT + indent_pt + 4.0;
            let marker_gap = match &item.marker {
                ListMarker::Ordered(label) => {
                    (measure_text_width(label, FontKey::Regular, BODY_FONT_SIZE) + 6.0).max(16.0)
                }
                _ => 16.0,
            };
            let text_x = marker_x + marker_gap;
            let max_width = (MARGIN_X_PT + CONTENT_WIDTH_PT - text_x).max(120.0);
            let wrapped = wrap_styled_spans(&item.spans, BODY_FONT_SIZE, max_width);

            self.ensure_space(BODY_LINE_HEIGHT);
            let first_top = self.cursor_y;
            let first_baseline = first_top - BODY_FONT_SIZE;

            match &item.marker {
                ListMarker::Bullet => {
                    let page = self.current_page();
                    let cy = first_baseline + 3.2;
                    let _ = writeln!(
                        &mut page.stream,
                        "q {} {:.2} {:.2} 3.2 3.2 re f Q",
                        Rgb::QUOTE_INK.fill(),
                        marker_x + 2.0,
                        cy - 1.6
                    );
                }
                ListMarker::Ordered(label) => {
                    let page = self.current_page();
                    let encoded = pdf_winansi_literal(label);
                    let _ = writeln!(
                        &mut page.stream,
                        "BT {} /F1 {BODY_FONT_SIZE:.2} Tf 1 0 0 1 {marker_x:.2} {first_baseline:.2} Tm ({encoded}) Tj ET",
                        Rgb::QUOTE_INK.fill()
                    );
                }
                ListMarker::Task(checked) => {
                    let page = self.current_page();
                    let box_size = 8.5;
                    let box_x = marker_x + 1.0;
                    let box_y = first_baseline + 0.5;
                    if *checked {
                        let _ = writeln!(
                            &mut page.stream,
                            "q {} {} 0.8 w {box_x:.2} {box_y:.2} {box_size:.2} {box_size:.2} re B Q",
                            Rgb::ACCENT.fill(),
                            Rgb::ACCENT.stroke()
                        );
                        // White checkmark stroke inside checked box
                        let _ = writeln!(
                            &mut page.stream,
                            "q 1 1 1 RG 1.2 w 1 J 1 j {:.2} {:.2} m {:.2} {:.2} l {:.2} {:.2} l S Q",
                            box_x + 1.8,
                            box_y + 4.3,
                            box_x + 3.6,
                            box_y + 2.3,
                            box_x + 6.9,
                            box_y + 6.4
                        );
                    } else {
                        let _ = writeln!(
                            &mut page.stream,
                            "q 1 1 1 rg {} 0.9 w {box_x:.2} {box_y:.2} {box_size:.2} {box_size:.2} re B Q",
                            Rgb::MUTED.stroke()
                        );
                    }
                }
            }

            for (line_idx, line) in wrapped.iter().enumerate() {
                if line_idx > 0 {
                    self.ensure_space(BODY_LINE_HEIGHT);
                }
                let baseline = self.cursor_y - BODY_FONT_SIZE;
                self.draw_styled_line(line, text_x, baseline, BODY_FONT_SIZE, Rgb::INK);
                self.advance_y(BODY_LINE_HEIGHT);
            }
            if wrapped.is_empty() {
                self.advance_y(BODY_LINE_HEIGHT);
            }
            self.advance_y(2.5);
        }
    }

    fn render_code_block(&mut self, language: &str, lines: &[String]) {
        let pad_x = 10.0;
        let pad_y = 8.0;
        let inner_width = CONTENT_WIDTH_PT - 2.0 * pad_x;
        let char_width = CODE_FONT_SIZE * 0.60;
        let max_chars = ((inner_width / char_width).floor() as usize).max(20);

        let mut wrapped_lines: Vec<String> = Vec::new();
        for raw_line in lines {
            let expanded = raw_line.replace('\t', "    ");
            if expanded.is_empty() {
                wrapped_lines.push(String::new());
                continue;
            }
            let chars: Vec<char> = expanded.chars().collect();
            let mut start = 0;
            while start < chars.len() {
                let end = (start + max_chars).min(chars.len());
                wrapped_lines.push(chars[start..end].iter().collect());
                start = end;
            }
        }
        if wrapped_lines.is_empty() {
            wrapped_lines.push(String::new());
        }

        let mut line_idx = 0;
        while line_idx < wrapped_lines.len() {
            let header_extra = if line_idx == 0 && !language.is_empty() {
                12.0
            } else {
                0.0
            };
            let min_box = pad_y * 2.0 + header_extra + CODE_LINE_HEIGHT;
            self.ensure_space(min_box);

            let avail = self.available_height();
            let max_lines_fit = (((avail - pad_y * 2.0 - header_extra) / CODE_LINE_HEIGHT)
                .floor() as usize)
                .max(1);
            let take = max_lines_fit.min(wrapped_lines.len() - line_idx);
            let chunk = &wrapped_lines[line_idx..line_idx + take];
            let box_height = pad_y * 2.0 + header_extra + (chunk.len() as f32) * CODE_LINE_HEIGHT;
            let top_y = self.cursor_y;
            let box_bottom = top_y - box_height;

            {
                let page = self.current_page();
                let _ = writeln!(
                    &mut page.stream,
                    "q {} {} 0.6 w {MARGIN_X_PT:.2} {box_bottom:.2} {CONTENT_WIDTH_PT:.2} {box_height:.2} re B Q",
                    Rgb::SURFACE.fill(),
                    Rgb::RULE.stroke()
                );
                if line_idx == 0 && !language.is_empty() {
                    let lang_y = top_y - pad_y - 7.0;
                    let encoded = pdf_winansi_literal(language);
                    let _ = writeln!(
                        &mut page.stream,
                        "BT {} /F2 7.5 Tf 1 0 0 1 {:.2} {lang_y:.2} Tm ({encoded}) Tj ET",
                        Rgb::MUTED.fill(),
                        MARGIN_X_PT + pad_x
                    );
                }
                let mut text_y = top_y - pad_y - header_extra - CODE_FONT_SIZE;
                for code_line in chunk {
                    let encoded = pdf_winansi_literal(code_line);
                    let _ = writeln!(
                        &mut page.stream,
                        "BT {} /F5 {CODE_FONT_SIZE:.2} Tf 1 0 0 1 {:.2} {text_y:.2} Tm ({encoded}) Tj ET",
                        Rgb::INK.fill(),
                        MARGIN_X_PT + pad_x
                    );
                    text_y -= CODE_LINE_HEIGHT;
                }
            }

            self.advance_y(box_height);
            line_idx += take;
            if line_idx < wrapped_lines.len() {
                self.new_page();
            }
        }
    }

    fn render_table(
        &mut self,
        alignments: &[Alignment],
        header: &[Vec<StyledSpan>],
        rows: &[Vec<Vec<StyledSpan>>],
    ) {
        let col_count = header.len().max(1);
        let col_width = CONTENT_WIDTH_PT / (col_count as f32);
        let cell_pad_x = 6.0;
        let cell_pad_y = 5.0;
        let cell_font_size = 9.5;
        let cell_line_height = 13.0;
        let inner_col_width = (col_width - 2.0 * cell_pad_x).max(24.0);

        let layout_row = |cells: &[Vec<StyledSpan>], is_header: bool| {
            let wrapped_cells: Vec<Vec<Vec<StyledSpan>>> = (0..col_count)
                .map(|c| {
                    let raw = cells.get(c).cloned().unwrap_or_default();
                    let styled: Vec<StyledSpan> = if is_header {
                        raw.into_iter()
                            .map(|mut s| {
                                s.font = if s.code {
                                    FontKey::MonoBold
                                } else {
                                    FontKey::Bold
                                };
                                s
                            })
                            .collect()
                    } else {
                        raw
                    };
                    wrap_styled_spans(&styled, cell_font_size, inner_col_width)
                })
                .collect();

            let max_lines = wrapped_cells
                .iter()
                .map(|lines| lines.len().max(1))
                .max()
                .unwrap_or(1);
            let row_height = cell_pad_y * 2.0 + (max_lines as f32) * cell_line_height;
            (wrapped_cells, row_height)
        };

        let draw_laid_out_row = |layout: &mut PdfLayout,
                                 wrapped_cells: &[Vec<Vec<StyledSpan>>],
                                 row_height: f32,
                                 is_header: bool| {
            layout.ensure_space(row_height);

            let top_y = layout.cursor_y;
            let bottom_y = top_y - row_height;

            // Row background + cell borders
            {
                let page = layout.current_page();
                if is_header {
                    let _ = writeln!(
                        &mut page.stream,
                        "q {} {MARGIN_X_PT:.2} {bottom_y:.2} {CONTENT_WIDTH_PT:.2} {row_height:.2} re f Q",
                        Rgb::SURFACE.fill()
                    );
                }
                let _ = writeln!(
                    &mut page.stream,
                    "q {} 0.6 w {MARGIN_X_PT:.2} {bottom_y:.2} {CONTENT_WIDTH_PT:.2} {row_height:.2} re S Q",
                    Rgb::BORDER.stroke()
                );
                for c in 1..col_count {
                    let vx = MARGIN_X_PT + (c as f32) * col_width;
                    let _ = writeln!(
                        &mut page.stream,
                        "q {} 0.6 w {vx:.2} {bottom_y:.2} m {vx:.2} {top_y:.2} l S Q",
                        Rgb::BORDER.stroke()
                    );
                }
            }

            for (c, lines) in wrapped_cells.iter().enumerate() {
                let cell_left = MARGIN_X_PT + (c as f32) * col_width + cell_pad_x;
                let align = alignments.get(c).copied().unwrap_or(Alignment::Left);
                for (l_idx, line) in lines.iter().enumerate() {
                    let line_w = measure_line_width(line, cell_font_size);
                    let x = match align {
                        Alignment::Left => cell_left,
                        Alignment::Center => cell_left + ((inner_col_width - line_w) * 0.5).max(0.0),
                        Alignment::Right => cell_left + (inner_col_width - line_w).max(0.0),
                    };
                    let baseline = top_y - cell_pad_y - (l_idx as f32) * cell_line_height - cell_font_size;
                    layout.draw_styled_line(line, x, baseline, cell_font_size, Rgb::INK);
                }
            }

            layout.advance_y(row_height);
        };

        let (header_cells, header_h) = layout_row(header, true);
        let laid_out_rows: Vec<_> = rows.iter().map(|r| layout_row(r, false)).collect();
        // Keep table header together with at least the first body row
        let min_table_start = header_h + laid_out_rows.first().map_or(0.0, |(_, h)| *h);
        self.ensure_space(min_table_start);

        draw_laid_out_row(self, &header_cells, header_h, true);
        for (cells, row_h) in &laid_out_rows {
            draw_laid_out_row(self, cells, *row_h, false);
        }
    }

    fn render_image(&mut self, alt: &str, src: &str) {
        let Some(resolved) = resolve_local_image_path(src, self.base_dir.as_deref()) else {
            self.render_image_fallback(alt, src);
            return;
        };
        let Ok(bytes) = fs::read(&resolved) else {
            self.render_image_fallback(alt, src);
            return;
        };
        let Some((width_px, height_px, encoding)) = decode_image_for_pdf(&bytes) else {
            self.render_image_fallback(alt, src);
            return;
        };

        let img_idx = self.images.len() + 1;
        let name = format!("Im{img_idx}");
        self.images.push(EmbeddedImage {
            name: name.clone(),
            width_px,
            height_px,
            encoding,
        });

        // Convert pixels to points (72 / 96 = 0.75) and scale down to fit content width / page height
        let mut draw_w = (width_px as f32) * 0.75;
        let mut draw_h = (height_px as f32) * 0.75;
        let max_h = (PAGE_HEIGHT_PT - MARGIN_TOP_PT - MARGIN_BOTTOM_PT) * 0.75;
        if draw_w > CONTENT_WIDTH_PT {
            let scale = CONTENT_WIDTH_PT / draw_w;
            draw_w *= scale;
            draw_h *= scale;
        }
        if draw_h > max_h {
            let scale = max_h / draw_h;
            draw_w *= scale;
            draw_h *= scale;
        }

        self.ensure_space(draw_h + 4.0);
        let y = self.cursor_y - draw_h;
        let page = self.current_page();
        page.image_names.push(name.clone());
        let _ = writeln!(
            &mut page.stream,
            "q {draw_w:.2} 0 0 {draw_h:.2} {MARGIN_X_PT:.2} {y:.2} cm /{name} Do Q"
        );
        self.advance_y(draw_h + 4.0);
    }

    fn render_image_fallback(&mut self, alt: &str, src: &str) {
        let label = if alt.trim().is_empty() {
            format!("[Image: {src}]")
        } else {
            format!("[Image: {alt}]")
        };
        let span = vec![StyledSpan {
            text: label,
            font: FontKey::Italic,
            code: false,
            strike: false,
            link: false,
        }];
        self.render_paragraph(&span, MARGIN_X_PT, CONTENT_WIDTH_PT, Rgb::MUTED);
    }

    fn draw_styled_line(
        &mut self,
        spans: &[StyledSpan],
        start_x: f32,
        baseline_y: f32,
        font_size: f32,
        base_color: Rgb,
    ) {
        let page = self.current_page();
        let mut x = start_x;
        for span in spans {
            if span.text.is_empty() {
                continue;
            }
            let effective_size = span.effective_font_size(font_size);
            let text_w = measure_text_width(&span.text, span.font, effective_size);
            let pad = span.pad_x();

            if span.code {
                let _ = writeln!(
                    &mut page.stream,
                    "q {} {:.2} {:.2} {:.2} {:.2} re f Q",
                    Rgb::CODE_PILL.fill(),
                    x,
                    baseline_y - 2.2,
                    text_w + pad * 2.0,
                    effective_size + 3.8
                );
            }

            let color = if span.link { Rgb::LINK } else { base_color };
            let encoded = pdf_winansi_literal(&span.text);
            let _ = writeln!(
                &mut page.stream,
                "BT {} {} {effective_size:.2} Tf 1 0 0 1 {:.2} {baseline_y:.2} Tm ({encoded}) Tj ET",
                color.fill(),
                span.font.pdf_name(),
                x + pad
            );

            if span.link {
                let underline_y = baseline_y - 1.4;
                let _ = writeln!(
                    &mut page.stream,
                    "q {} 0.6 w {:.2} {underline_y:.2} m {:.2} {underline_y:.2} l S Q",
                    color.stroke(),
                    x + pad,
                    x + pad + text_w
                );
            }
            if span.strike {
                let strike_y = baseline_y + effective_size * 0.32;
                let _ = writeln!(
                    &mut page.stream,
                    "q {} 0.7 w {:.2} {strike_y:.2} m {:.2} {strike_y:.2} l S Q",
                    color.stroke(),
                    x + pad,
                    x + pad + text_w
                );
            }

            x += text_w + pad * 2.0;
        }
    }

    fn into_pdf_bytes(mut self) -> Vec<u8> {
        // Add subtle page numbers on multi-page Documents
        let total_pages = self.pages.len();
        if total_pages > 1 {
            for (idx, page) in self.pages.iter_mut().enumerate() {
                let footer = format!("Page {} of {}", idx + 1, total_pages);
                let footer_w = measure_text_width(&footer, FontKey::Regular, 8.5);
                let x = (PAGE_WIDTH_PT - footer_w) * 0.5;
                let encoded = pdf_winansi_literal(&footer);
                let _ = writeln!(
                    &mut page.stream,
                    "BT {} /F1 8.50 Tf 1 0 0 1 {x:.2} 28.00 Tm ({encoded}) Tj ET",
                    Rgb::MUTED.fill()
                );
            }
        }

        // Object layout:
        // 1: Catalog
        // 2: Pages
        // 3..=8: 6 Standard Type1 Fonts (/F1..=/F6) with /WinAnsiEncoding
        // 9..(9 + images.len()): Image XObjects
        // Next 2 * pages.len(): Page + Content Stream pairs
        let font_base = 3usize;
        let image_base = font_base + 6;
        let page_base = image_base + self.images.len();
        let total_objects = page_base + 2 * self.pages.len() - 1;

        let mut pdf = Vec::<u8>::with_capacity(16384);
        pdf.extend_from_slice(b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");

        let mut offsets = Vec::<usize>::with_capacity(total_objects + 1);
        offsets.push(0);

        // 1: Catalog
        offsets.push(pdf.len());
        pdf.extend_from_slice(b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

        // 2: Pages
        offsets.push(pdf.len());
        let mut kids = String::new();
        for i in 0..self.pages.len() {
            let _ = write!(&mut kids, "{} 0 R ", page_base + 2 * i);
        }
        pdf.extend_from_slice(
            format!(
                "2 0 obj\n<< /Type /Pages /Kids [ {kids}] /Count {} >>\nendobj\n",
                self.pages.len()
            )
            .as_bytes(),
        );

        // 3..=8: Fonts
        let base_fonts = [
            "Helvetica",
            "Helvetica-Bold",
            "Helvetica-Oblique",
            "Helvetica-BoldOblique",
            "Courier",
            "Courier-Bold",
        ];
        for (i, base_font) in base_fonts.iter().enumerate() {
            let obj_num = font_base + i;
            offsets.push(pdf.len());
            pdf.extend_from_slice(
                format!(
                    "{obj_num} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /{base_font} /Encoding /WinAnsiEncoding >>\nendobj\n"
                )
                .as_bytes(),
            );
        }

        // Image XObjects
        for (i, img) in self.images.iter().enumerate() {
            let obj_num = image_base + i;
            offsets.push(pdf.len());
            let (color_space, filter_entry, data) = match &img.encoding {
                ImageEncoding::RawRgb(raw) => ("/DeviceRGB", "", raw.as_slice()),
                ImageEncoding::JpegRgb(jpeg) => ("/DeviceRGB", " /Filter /DCTDecode", jpeg.as_slice()),
                ImageEncoding::JpegGray(jpeg) => ("/DeviceGray", " /Filter /DCTDecode", jpeg.as_slice()),
            };
            pdf.extend_from_slice(
                format!(
                    "{obj_num} 0 obj\n<< /Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace {color_space} /BitsPerComponent 8{filter_entry} /Length {} >>\nstream\n",
                    img.width_px,
                    img.height_px,
                    data.len()
                )
                .as_bytes(),
            );
            pdf.extend_from_slice(data);
            pdf.extend_from_slice(b"\nendstream\nendobj\n");
        }

        // Pages & Content Streams
        for (i, page) in self.pages.iter().enumerate() {
            let page_obj = page_base + 2 * i;
            let content_obj = page_obj + 1;

            let mut xobjects = String::new();
            for img_name in &page.image_names {
                if let Some(pos) = self.images.iter().position(|im| &im.name == img_name) {
                    let _ = write!(&mut xobjects, "/{img_name} {} 0 R ", image_base + pos);
                }
            }
            let xobj_entry = if xobjects.is_empty() {
                String::new()
            } else {
                format!(" /XObject << {xobjects}>>")
            };

            offsets.push(pdf.len());
            pdf.extend_from_slice(
                format!(
                    "{page_obj} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {PAGE_WIDTH_PT:.2} {PAGE_HEIGHT_PT:.2}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R /F4 6 0 R /F5 7 0 R /F6 8 0 R >>{xobj_entry} >> /Contents {content_obj} 0 R >>\nendobj\n"
                )
                .as_bytes(),
            );

            let stream_bytes = page.stream.as_bytes();
            offsets.push(pdf.len());
            pdf.extend_from_slice(
                format!(
                    "{content_obj} 0 obj\n<< /Length {} >>\nstream\n",
                    stream_bytes.len()
                )
                .as_bytes(),
            );
            pdf.extend_from_slice(stream_bytes);
            pdf.extend_from_slice(b"\nendstream\nendobj\n");
        }

        let xref_offset = pdf.len();
        pdf.extend_from_slice(format!("xref\n0 {}\n", offsets.len()).as_bytes());
        pdf.extend_from_slice(b"0000000000 65535 f \n");
        for offset in &offsets[1..] {
            pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
        }
        pdf.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n",
                offsets.len()
            )
            .as_bytes(),
        );

        pdf
    }
}

pub fn render_markdown_to_pdf_bytes(
    markdown: &str,
    source_path: Option<&Path>,
) -> Result<Vec<u8>, CoreError> {
    let base_dir = source_path.and_then(|p| p.parent()).map(Path::to_path_buf);
    let blocks = parse_gfm_blocks(markdown);
    let mut layout = PdfLayout::new(base_dir);
    layout.render_blocks(&blocks);
    Ok(layout.into_pdf_bytes())
}

pub(crate) fn percent_decode_path(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let h1 = (bytes[i + 1] as char).to_digit(16);
            let h2 = (bytes[i + 2] as char).to_digit(16);
            if let (Some(hi), Some(lo)) = (h1, h2) {
                out.push(((hi << 4) | lo) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| input.to_string())
}

fn resolve_local_image_path(src: &str, base_dir: Option<&Path>) -> Option<PathBuf> {
    let trimmed = src.trim().trim_matches('<').trim_matches('>');
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("data:")
        || lower.starts_with("file:")
    {
        return None;
    }
    let decoded = percent_decode_path(trimmed);
    let candidate = PathBuf::from(decoded);
    let full_path = if candidate.is_absolute() {
        candidate
    } else {
        base_dir?.join(candidate)
    };
    crate::ipc_validation::validate_document_image_path(
        &full_path,
        base_dir,
        crate::ipc_validation::IMAGE_EXTENSIONS,
    )
    .ok()
}

fn decode_image_for_pdf(bytes: &[u8]) -> Option<(u32, u32, ImageEncoding)> {
    // Fast-path raw JPEG embedding via /DCTDecode for RGB (3) or Grayscale (1) JPEGs
    if bytes.starts_with(&[0xFF, 0xD8]) {
        if let Some((w, h, components)) = parse_jpeg_header(bytes) {
            match components {
                3 => return Some((w, h, ImageEncoding::JpegRgb(bytes.to_vec()))),
                1 => return Some((w, h, ImageEncoding::JpegGray(bytes.to_vec()))),
                _ => {}
            }
        }
    }

    // PNG (and any image crate supported format) -> composite alpha over white paper RGB
    let dyn_img = image::load_from_memory(bytes).ok()?;
    let rgba = dyn_img.to_rgba8();
    let (w, h) = rgba.dimensions();
    if w == 0 || h == 0 {
        return None;
    }
    let mut rgb = Vec::with_capacity((w as usize) * (h as usize) * 3);
    for px in rgba.pixels() {
        let a = px.0[3] as u32;
        let inv = 255 - a;
        let r = ((px.0[0] as u32) * a + 255 * inv) / 255;
        let g = ((px.0[1] as u32) * a + 255 * inv) / 255;
        let b = ((px.0[2] as u32) * a + 255 * inv) / 255;
        rgb.push(r as u8);
        rgb.push(g as u8);
        rgb.push(b as u8);
    }
    Some((w, h, ImageEncoding::RawRgb(rgb)))
}

fn parse_jpeg_header(bytes: &[u8]) -> Option<(u32, u32, u8)> {
    let mut i = 2usize;
    while i + 9 < bytes.len() {
        if bytes[i] != 0xFF {
            i += 1;
            continue;
        }
        while i < bytes.len() && bytes[i] == 0xFF {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let marker = bytes[i];
        i += 1;
        if marker == 0xD9 || marker == 0xDA {
            break;
        }
        if i + 2 > bytes.len() {
            break;
        }
        let seg_len = u16::from_be_bytes([bytes[i], bytes[i + 1]]) as usize;
        if seg_len < 2 || i + seg_len > bytes.len() {
            break;
        }
        // SOF0 / SOF1 / SOF2
        if matches!(marker, 0xC0 | 0xC1 | 0xC2) && seg_len >= 8 {
            let height = u16::from_be_bytes([bytes[i + 3], bytes[i + 4]]) as u32;
            let width = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
            let components = bytes[i + 7];
            if width > 0 && height > 0 {
                return Some((width, height, components));
            }
        }
        i += seg_len;
    }
    None
}

fn char_width_em(ch: char, font: FontKey) -> f32 {
    if font.is_mono() {
        return 0.60;
    }
    let base = match ch {
        ' ' => 0.28,
        'i' | 'l' | 'I' | '!' | '.' | ',' | ':' | ';' | '\'' | '|' => 0.26,
        'f' | 'j' | 't' | 'r' | '(' | ')' | '[' | ']' | '"' | '-' => 0.34,
        'm' | 'w' | 'M' | 'W' | '@' | '%' => 0.84,
        'G' | 'O' | 'Q' | 'D' | 'H' | 'N' | 'U' | 'A' | 'B' | 'C' | 'K' | 'R' | 'V' | 'X' | 'Y' => {
            0.70
        }
        c if c.is_ascii_uppercase() => 0.64,
        _ => 0.54,
    };
    if font.is_bold() {
        base * 1.05
    } else {
        base
    }
}

fn measure_text_width(text: &str, font: FontKey, font_size: f32) -> f32 {
    text.chars().map(|c| char_width_em(c, font)).sum::<f32>() * font_size
}

fn measure_line_width(spans: &[StyledSpan], font_size: f32) -> f32 {
    spans.iter().map(|s| s.width(font_size)).sum()
}

fn push_wrapped_line(lines: &mut Vec<Vec<StyledSpan>>, mut current_line: Vec<StyledSpan>) {
    if current_line
        .last()
        .is_some_and(|s| s.text.chars().all(|c| c == ' '))
    {
        current_line.pop();
    }
    if !current_line.is_empty() {
        lines.push(merge_adjacent_spans(current_line));
    }
}

fn wrap_styled_spans(spans: &[StyledSpan], font_size: f32, max_width: f32) -> Vec<Vec<StyledSpan>> {
    // Tokenize into whitespace and non-whitespace runs preserving style
    let mut tokens: Vec<StyledSpan> = Vec::new();
    for span in spans {
        let mut current = String::new();
        let mut current_ws: Option<bool> = None;
        for ch in span.text.chars() {
            let is_ws = ch.is_whitespace();
            if current_ws.is_some() && current_ws != Some(is_ws) {
                tokens.push(StyledSpan {
                    text: std::mem::take(&mut current),
                    ..span.clone()
                });
            }
            current.push(if is_ws { ' ' } else { ch });
            current_ws = Some(is_ws);
        }
        if !current.is_empty() {
            tokens.push(StyledSpan {
                text: current,
                ..span.clone()
            });
        }
    }

    let mut lines: Vec<Vec<StyledSpan>> = Vec::new();
    let mut current_line: Vec<StyledSpan> = Vec::new();
    let mut current_width = 0.0f32;

    for token in tokens {
        let is_ws = token.text.chars().all(|c| c == ' ');
        if is_ws && current_line.is_empty() {
            continue;
        }
        let eff_size = token.effective_font_size(font_size);
        let token_w = token.width(font_size);

        if !current_line.is_empty() && current_width + token_w > max_width {
            push_wrapped_line(&mut lines, std::mem::take(&mut current_line));
            current_width = 0.0;
            if is_ws {
                continue;
            }
        }

        // Break very long single word if wider than max_width
        if token_w > max_width && !is_ws {
            let mut piece = String::new();
            let mut piece_w = 0.0f32;
            for ch in token.text.chars() {
                let cw = char_width_em(ch, token.font) * eff_size;
                if !piece.is_empty() && current_width + piece_w + cw > max_width {
                    current_line.push(StyledSpan {
                        text: std::mem::take(&mut piece),
                        ..token.clone()
                    });
                    push_wrapped_line(&mut lines, std::mem::take(&mut current_line));
                    current_width = 0.0;
                    piece_w = 0.0;
                }
                piece.push(ch);
                piece_w += cw;
            }
            if !piece.is_empty() {
                current_line.push(StyledSpan {
                    text: piece,
                    ..token.clone()
                });
                current_width += piece_w;
            }
            continue;
        }

        current_line.push(token);
        current_width += token_w;
    }

    push_wrapped_line(&mut lines, current_line);
    lines
}

fn merge_adjacent_spans(spans: Vec<StyledSpan>) -> Vec<StyledSpan> {
    let mut merged: Vec<StyledSpan> = Vec::with_capacity(spans.len());
    for span in spans {
        if let Some(last) = merged.last_mut() {
            if last.font == span.font
                && last.code == span.code
                && last.strike == span.strike
                && last.link == span.link
            {
                last.text.push_str(&span.text);
                continue;
            }
        }
        merged.push(span);
    }
    merged
}

fn unicode_to_winansi(ch: char) -> Option<u8> {
    let cp = ch as u32;
    if (0x20..=0x7E).contains(&cp) {
        return Some(cp as u8);
    }
    if (0xA0..=0xFF).contains(&cp) {
        return Some(cp as u8);
    }
    match ch {
        '\u{20AC}' => Some(0x80), // €
        '\u{201A}' => Some(0x82), // ‚
        '\u{201E}' => Some(0x84), // „
        '\u{2026}' => Some(0x85), // …
        '\u{2018}' => Some(0x91), // ‘
        '\u{2019}' => Some(0x92), // ’
        '\u{201C}' => Some(0x93), // “
        '\u{201D}' => Some(0x94), // ”
        '\u{2022}' => Some(0x95), // •
        '\u{2013}' => Some(0x96), // –
        '\u{2014}' => Some(0x97), // —
        '\u{2122}' => Some(0x99), // ™
        _ => None,
    }
}

fn pdf_winansi_literal(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        if let Some(ascii_fallback) = match ch {
            '\u{2192}' => Some("->"),
            '\u{2190}' => Some("<-"),
            '\u{2194}' => Some("<->"),
            '\u{2265}' => Some(">="),
            '\u{2264}' => Some("<="),
            '\u{2260}' => Some("!="),
            _ => None,
        } {
            out.push_str(ascii_fallback);
            continue;
        }
        let byte = unicode_to_winansi(ch).unwrap_or(b'?');
        match byte {
            b'\\' => out.push_str("\\\\"),
            b'(' => out.push_str("\\("),
            b')' => out.push_str("\\)"),
            0x20..=0x7E => out.push(byte as char),
            _ => {
                let _ = write!(&mut out, "\\{byte:03o}");
            }
        }
    }
    out
}

fn parse_gfm_blocks(markdown: &str) -> Vec<Block> {
    let lines: Vec<&str> = markdown.lines().collect();
    let mut blocks = Vec::new();
    let mut i = 0usize;

    while i < lines.len() {
        let line = lines[i];
        let trimmed = line.trim();

        if trimmed.is_empty() {
            i += 1;
            continue;
        }

        // Fenced code block (``` or ~~~)
        if let Some((fence_char, fence_len, lang)) = parse_fence_open(trimmed) {
            i += 1;
            let mut code_lines = Vec::new();
            while i < lines.len() {
                let t = lines[i].trim();
                if t.len() >= fence_len && t.chars().all(|c| c == fence_char) {
                    i += 1;
                    break;
                }
                code_lines.push(lines[i].to_string());
                i += 1;
            }
            blocks.push(Block::CodeBlock {
                language: lang,
                lines: code_lines,
            });
            continue;
        }

        // ATX Heading (# .. ######)
        if let Some((level, text)) = parse_heading(trimmed) {
            blocks.push(Block::Heading {
                level,
                spans: parse_inline_spans(text),
            });
            i += 1;
            continue;
        }

        // Horizontal rule
        if is_horizontal_rule(trimmed) {
            blocks.push(Block::HorizontalRule);
            i += 1;
            continue;
        }

        // GFM Table (header row + separator row)
        if i + 1 < lines.len() && line.contains('|') {
            if let Some(alignments) = parse_table_separator(lines[i + 1]) {
                let header_cells = split_table_row(line);
                if header_cells.len() == alignments.len() && !header_cells.is_empty() {
                    let header = header_cells
                        .into_iter()
                        .map(|c| parse_inline_spans(&c))
                        .collect();
                    i += 2;
                    let mut rows = Vec::new();
                    while i < lines.len() {
                        let row_line = lines[i].trim();
                        if row_line.is_empty() || !row_line.contains('|') {
                            break;
                        }
                        let cells = split_table_row(lines[i])
                            .into_iter()
                            .map(|c| parse_inline_spans(&c))
                            .collect();
                        rows.push(cells);
                        i += 1;
                    }
                    blocks.push(Block::Table {
                        alignments,
                        header,
                        rows,
                    });
                    continue;
                }
            }
        }

        // Blockquote
        if trimmed.starts_with('>') {
            let mut paragraphs: Vec<Vec<StyledSpan>> = Vec::new();
            let mut current_para = Vec::<String>::new();
            while i < lines.len() && lines[i].trim_start().starts_with('>') {
                let after_gt = lines[i].trim_start().strip_prefix('>').unwrap_or("");
                let stripped = after_gt.strip_prefix(' ').unwrap_or(after_gt);
                if stripped.trim().is_empty() {
                    if !current_para.is_empty() {
                        paragraphs.push(parse_inline_spans(&current_para.join(" ")));
                        current_para.clear();
                    }
                } else {
                    current_para.push(stripped.trim().to_string());
                }
                i += 1;
            }
            if !current_para.is_empty() {
                paragraphs.push(parse_inline_spans(&current_para.join(" ")));
            }
            if !paragraphs.is_empty() {
                blocks.push(Block::Blockquote { paragraphs });
            }
            continue;
        }

        // List (bullet, ordered, or task checklist)
        if parse_list_item(line).is_some() {
            let mut items = Vec::new();
            while i < lines.len() {
                if let Some(item) = parse_list_item(lines[i]) {
                    items.push(item);
                    i += 1;
                } else {
                    break;
                }
            }
            blocks.push(Block::List { items });
            continue;
        }

        // Standalone image block
        if let Some((alt, src)) = parse_standalone_image(trimmed) {
            blocks.push(Block::Image { alt, src });
            i += 1;
            continue;
        }

        // Paragraph (accumulate until blank line or next block construct)
        let mut para_lines = vec![trimmed.to_string()];
        i += 1;
        while i < lines.len() {
            let next = lines[i];
            let next_trimmed = next.trim();
            let starts_table = i + 1 < lines.len()
                && next.contains('|')
                && parse_table_separator(lines[i + 1]).is_some();
            if next_trimmed.is_empty()
                || starts_table
                || parse_fence_open(next_trimmed).is_some()
                || parse_heading(next_trimmed).is_some()
                || is_horizontal_rule(next_trimmed)
                || next_trimmed.starts_with('>')
                || parse_list_item(next).is_some()
                || parse_standalone_image(next_trimmed).is_some()
            {
                break;
            }
            para_lines.push(next_trimmed.to_string());
            i += 1;
        }
        blocks.push(Block::Paragraph {
            spans: parse_inline_spans(&para_lines.join(" ")),
        });
    }

    blocks
}

fn parse_fence_open(trimmed: &str) -> Option<(char, usize, String)> {
    let first = trimmed.chars().next()?;
    if first != '`' && first != '~' {
        return None;
    }
    let count = trimmed.chars().take_while(|&c| c == first).count();
    if count < 3 {
        return None;
    }
    let rest = trimmed[count..].trim();
    if first == '`' && rest.contains('`') {
        return None;
    }
    Some((first, count, rest.to_string()))
}

fn parse_heading(trimmed: &str) -> Option<(u8, &str)> {
    let hashes = trimmed.chars().take_while(|&c| c == '#').count();
    if hashes == 0 || hashes > 6 {
        return None;
    }
    let rest = &trimmed[hashes..];
    if !rest.starts_with(' ') && !rest.is_empty() {
        return None;
    }
    let content = rest.trim();
    // CommonMark: only strip closing `#` sequence if preceded by whitespace (or entire line is `#`)
    let without_closing = content.trim_end_matches('#');
    let final_text = if without_closing.len() < content.len()
        && (without_closing.is_empty() || without_closing.ends_with(' '))
    {
        without_closing.trim_end()
    } else {
        content
    };
    Some((hashes as u8, final_text))
}

fn is_horizontal_rule(trimmed: &str) -> bool {
    let compact: String = trimmed.chars().filter(|c| !c.is_whitespace()).collect();
    if compact.len() < 3 {
        return false;
    }
    let first = compact.chars().next().unwrap_or(' ');
    matches!(first, '-' | '*' | '_') && compact.chars().all(|c| c == first)
}

fn split_table_row(line: &str) -> Vec<String> {
    let trimmed = line.trim();
    let stripped = trimmed
        .strip_prefix('|')
        .unwrap_or(trimmed);
    let stripped = stripped
        .strip_suffix('|')
        .unwrap_or(stripped);

    let mut cells = Vec::new();
    let mut current = String::new();
    let mut chars = stripped.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\\' && chars.peek() == Some(&'|') {
            chars.next();
            current.push('|');
        } else if ch == '|' {
            cells.push(current.trim().to_string());
            current.clear();
        } else {
            current.push(ch);
        }
    }
    cells.push(current.trim().to_string());
    cells
}

fn parse_table_separator(line: &str) -> Option<Vec<Alignment>> {
    if !line.contains('-') || !line.contains('|') {
        return None;
    }
    let cells = split_table_row(line);
    if cells.is_empty() {
        return None;
    }
    let mut alignments = Vec::with_capacity(cells.len());
    for cell in cells {
        let t = cell.trim();
        if t.is_empty() {
            return None;
        }
        let left_colon = t.starts_with(':');
        let right_colon = t.ends_with(':');
        let core = t.trim_matches(':');
        if core.len() < 1 || !core.chars().all(|c| c == '-') {
            return None;
        }
        let align = match (left_colon, right_colon) {
            (true, true) => Alignment::Center,
            (false, true) => Alignment::Right,
            _ => Alignment::Left,
        };
        alignments.push(align);
    }
    Some(alignments)
}

fn parse_list_item(line: &str) -> Option<ListItem> {
    let mut byte_offset = 0usize;
    let mut visual_spaces = 0usize;
    for ch in line.chars() {
        match ch {
            ' ' => {
                visual_spaces += 1;
                byte_offset += 1;
            }
            '\t' => {
                visual_spaces += 2;
                byte_offset += 1;
            }
            _ => break,
        }
    }
    let indent = visual_spaces / 2;
    let rest = line[byte_offset..].trim_end();

    // Unordered or Task checklist: -, *, +
    if let Some(after_bullet) = rest
        .strip_prefix("- ")
        .or_else(|| rest.strip_prefix("* "))
        .or_else(|| rest.strip_prefix("+ "))
    {
        if let Some(task_text) = after_bullet
            .strip_prefix("[ ] ")
            .or_else(|| (after_bullet == "[ ]").then_some(""))
        {
            return Some(ListItem {
                indent,
                marker: ListMarker::Task(false),
                spans: parse_inline_spans(task_text.trim()),
            });
        }
        if let Some(task_text) = after_bullet
            .strip_prefix("[x] ")
            .or_else(|| after_bullet.strip_prefix("[X] "))
            .or_else(|| (after_bullet == "[x]" || after_bullet == "[X]").then_some(""))
        {
            return Some(ListItem {
                indent,
                marker: ListMarker::Task(true),
                spans: parse_inline_spans(task_text.trim()),
            });
        }
        return Some(ListItem {
            indent,
            marker: ListMarker::Bullet,
            spans: parse_inline_spans(after_bullet.trim()),
        });
    }

    // Ordered list: 1. item
    let digits_len = rest.chars().take_while(|c| c.is_ascii_digit()).count();
    if digits_len > 0 && digits_len <= 4 {
        let after_digits = &rest[digits_len..];
        if let Some(item_text) = after_digits.strip_prefix(". ") {
            let label = format!("{}.", &rest[..digits_len]);
            return Some(ListItem {
                indent,
                marker: ListMarker::Ordered(label),
                spans: parse_inline_spans(item_text.trim()),
            });
        }
    }

    None
}

fn parse_standalone_image(trimmed: &str) -> Option<(String, String)> {
    let rest = trimmed.strip_prefix("![")?;
    let close_bracket = rest.find("](")?;
    let alt = rest[..close_bracket].to_string();
    let after = &rest[close_bracket + 2..];
    let close_paren = after.rfind(')')?;
    if close_paren + 1 != after.len() {
        return None;
    }
    let inside = after[..close_paren].trim();
    // Strip optional title `"title"` after URL
    let src = if let Some(space_idx) = inside.find(" \"") {
        inside[..space_idx].trim()
    } else {
        inside
    };
    if src.is_empty() {
        return None;
    }
    Some((alt, src.to_string()))
}

fn parse_inline_spans(input: &str) -> Vec<StyledSpan> {
    let mut spans = Vec::new();
    let mut buf = String::new();
    let bytes = input.as_bytes();
    let mut i = 0usize;

    let flush = |buf: &mut String, spans: &mut Vec<StyledSpan>| {
        if !buf.is_empty() {
            spans.push(StyledSpan {
                text: std::mem::take(buf),
                font: FontKey::Regular,
                code: false,
                strike: false,
                link: false,
            });
        }
    };

    while i < bytes.len() {
        let rest = &input[i..];

        // Escaped punctuation
        if rest.starts_with('\\') && rest.len() >= 2 {
            let next_ch = rest[1..].chars().next().unwrap();
            if next_ch.is_ascii_punctuation() {
                buf.push(next_ch);
                i += 1 + next_ch.len_utf8();
                continue;
            }
        }

        // Inline code `...`
        if rest.starts_with('`') {
            if let Some(end) = rest[1..].find('`') {
                flush(&mut buf, &mut spans);
                spans.push(StyledSpan {
                    text: rest[1..1 + end].to_string(),
                    font: FontKey::Mono,
                    code: true,
                    strike: false,
                    link: false,
                });
                i += end + 2;
                continue;
            }
        }

        // Bold italic ***...***
        if rest.starts_with("***") {
            if let Some(end) = rest[3..].find("***") {
                if end > 0 {
                    flush(&mut buf, &mut spans);
                    spans.push(StyledSpan {
                        text: rest[3..3 + end].to_string(),
                        font: FontKey::BoldItalic,
                        code: false,
                        strike: false,
                        link: false,
                    });
                    i += end + 6;
                    continue;
                }
            }
        }

        // Bold **...** or __...__ (respecting word boundaries for underscores)
        if rest.starts_with("**") || rest.starts_with("__") {
            let delim = &rest[..2];
            let prev_alnum = input[..i]
                .chars()
                .next_back()
                .is_some_and(|c| c.is_alphanumeric());
            if delim != "__" || !prev_alnum {
                if let Some(end) = rest[2..].find(delim) {
                    let after_close_alnum = rest[2 + end + 2..]
                        .chars()
                        .next()
                        .is_some_and(|c| c.is_alphanumeric());
                    if end > 0 && (delim != "__" || !after_close_alnum) {
                        flush(&mut buf, &mut spans);
                        spans.push(StyledSpan {
                            text: rest[2..2 + end].to_string(),
                            font: FontKey::Bold,
                            code: false,
                            strike: false,
                            link: false,
                        });
                        i += end + 4;
                        continue;
                    }
                }
            }
        }

        // Strikethrough ~~...~~
        if rest.starts_with("~~") {
            if let Some(end) = rest[2..].find("~~") {
                if end > 0 {
                    flush(&mut buf, &mut spans);
                    spans.push(StyledSpan {
                        text: rest[2..2 + end].to_string(),
                        font: FontKey::Regular,
                        code: false,
                        strike: true,
                        link: false,
                    });
                    i += end + 4;
                    continue;
                }
            }
        }

        // Italic *...* or _..._ (respecting word boundaries for underscores)
        if rest.starts_with('*') || rest.starts_with('_') {
            let delim = &rest[..1];
            let prev_alnum = input[..i]
                .chars()
                .next_back()
                .is_some_and(|c| c.is_alphanumeric());
            if delim != "_" || !prev_alnum {
                if let Some(end) = rest[1..].find(delim) {
                    let after_close_alnum = rest[1 + end + 1..]
                        .chars()
                        .next()
                        .is_some_and(|c| c.is_alphanumeric());
                    if end > 0
                        && !rest[1..1 + end].starts_with(' ')
                        && (delim != "_" || !after_close_alnum)
                    {
                        flush(&mut buf, &mut spans);
                        spans.push(StyledSpan {
                            text: rest[1..1 + end].to_string(),
                            font: FontKey::Italic,
                            code: false,
                            strike: false,
                            link: false,
                        });
                        i += end + 2;
                        continue;
                    }
                }
            }
        }

        // Link [label](url)
        if rest.starts_with('[') {
            if let Some(close_bracket) = rest.find("](") {
                if let Some(close_paren_rel) = rest[close_bracket + 2..].find(')') {
                    let label = &rest[1..close_bracket];
                    flush(&mut buf, &mut spans);
                    spans.push(StyledSpan {
                        text: label.to_string(),
                        font: FontKey::Regular,
                        code: false,
                        strike: false,
                        link: true,
                    });
                    i += close_bracket + 2 + close_paren_rel + 1;
                    continue;
                }
            }
        }

        let ch = rest.chars().next().unwrap();
        buf.push(ch);
        i += ch.len_utf8();
    }

    flush(&mut buf, &mut spans);
    spans
}
