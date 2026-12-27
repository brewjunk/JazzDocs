//! The fonts of exported **Markdown Documents**. Western text uses the standard PDF fonts, which
//! every viewer has. For everything else the glyphs are taken from the fonts that come with
//! Windows, and only the ones that the text needs are put into the PDF.

use flate2::{write::ZlibEncoder, Compression};
use std::cell::{OnceCell, RefCell};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fmt::Write as _;
use std::io::Write as _;
use std::path::PathBuf;
use subsetter::GlyphRemapper;
use ttf_parser::{name_id, Permissions};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum FontKey {
    Regular,    // /F1 Helvetica
    Bold,       // /F2 Helvetica-Bold
    Italic,     // /F3 Helvetica-Oblique
    BoldItalic, // /F4 Helvetica-BoldOblique
    Mono,       // /F5 Courier
    MonoBold,   // /F6 Courier-Bold
}

pub(crate) const STANDARD_FONTS: [&str; 6] = [
    "Helvetica",
    "Helvetica-Bold",
    "Helvetica-Oblique",
    "Helvetica-BoldOblique",
    "Courier",
    "Courier-Bold",
];

/// The files in the Windows font folder. Arial and Courier New look like the standard fonts and
/// cover Latin, Greek and Cyrillic. The others are Chinese, Japanese, Korean and symbols.
const FONT_FILES: [&str; 13] = [
    "arial.ttf",
    "arialbd.ttf",
    "ariali.ttf",
    "arialbi.ttf",
    "cour.ttf",
    "courbd.ttf",
    "msyh.ttc",
    "msyhbd.ttc",
    "simsun.ttc",
    "msgothic.ttc",
    "malgun.ttf",
    "malgunbd.ttf",
    "seguisym.ttf",
];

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
        matches!(
            self,
            FontKey::Bold | FontKey::BoldItalic | FontKey::MonoBold
        )
    }

    /// Where to look for a glyph, as positions in [`FONT_FILES`], best match first.
    fn candidates(self) -> &'static [usize] {
        match self {
            FontKey::Regular => &[0, 6, 8, 9, 10, 12],
            FontKey::Bold => &[1, 7, 6, 8, 9, 11, 10, 12],
            FontKey::Italic => &[2, 0, 6, 8, 9, 10, 12],
            FontKey::BoldItalic => &[3, 1, 7, 6, 8, 9, 11, 10, 12],
            FontKey::Mono => &[4, 0, 6, 8, 9, 10, 12],
            FontKey::MonoBold => &[5, 1, 7, 6, 8, 9, 11, 10, 12],
        }
    }
}

struct WindowsFont {
    bytes: Vec<u8>,
    glyph_ids: RefCell<GlyphRemapper>,
}

#[derive(Debug, Clone, Copy)]
struct Glyph {
    font: usize,
    /// The glyph's number in the part of the font that is put into the PDF.
    cid: u16,
    advance_em: f32,
}

/// How one character is shown.
enum Shown {
    Standard(u8),
    Glyph(Glyph),
    Ascii(&'static str),
    Nothing,
    Unsupported,
}

pub(crate) struct TextFonts {
    fonts_dir: PathBuf,
    /// The fonts of [`FONT_FILES`], read when a character first needs them.
    fonts: [OnceCell<Option<WindowsFont>>; FONT_FILES.len()],
    glyphs: RefCell<HashMap<(char, FontKey), Option<Glyph>>>,
    unsupported: RefCell<BTreeSet<char>>,
}

/// The parts of a Windows font as PDF objects. The first one is the font itself.
pub(crate) struct EmbeddedFont {
    pub(crate) resource_name: String,
    pub(crate) objects: Vec<Vec<u8>>,
}

impl TextFonts {
    pub(crate) fn new() -> Self {
        let windows = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
        Self {
            fonts_dir: PathBuf::from(windows).join("Fonts"),
            fonts: std::array::from_fn(|_| OnceCell::new()),
            glyphs: RefCell::default(),
            unsupported: RefCell::default(),
        }
    }

    /// The characters that were replaced with a question mark.
    pub(crate) fn unsupported_characters(&self) -> Vec<String> {
        self.unsupported.borrow().iter().map(char::to_string).collect()
    }

    fn font(&self, index: usize) -> Option<&WindowsFont> {
        self.fonts[index]
            .get_or_init(|| {
                let bytes = std::fs::read(self.fonts_dir.join(FONT_FILES[index])).ok()?;
                let face = ttf_parser::Face::parse(&bytes, 0).ok()?;
                let may_embed = face.permissions() != Some(Permissions::Restricted)
                    && face.is_subsetting_allowed();
                if !may_embed || face.tables().glyf.is_none() {
                    return None;
                }
                Some(WindowsFont {
                    bytes,
                    glyph_ids: RefCell::new(GlyphRemapper::new()),
                })
            })
            .as_ref()
    }

    fn glyph(&self, ch: char, key: FontKey) -> Option<Glyph> {
        *self
            .glyphs
            .borrow_mut()
            .entry((ch, key))
            .or_insert_with(|| {
                key.candidates().iter().find_map(|&index| {
                    let font = self.font(index)?;
                    let face = ttf_parser::Face::parse(&font.bytes, 0).ok()?;
                    let id = face.glyph_index(ch).filter(|id| id.0 != 0)?;
                    let advance = face.glyph_hor_advance(id)?;
                    Some(Glyph {
                        font: index,
                        cid: font.glyph_ids.borrow_mut().remap(id.0),
                        advance_em: f32::from(advance) / f32::from(face.units_per_em()),
                    })
                })
            })
    }

    fn resolve(&self, ch: char, key: FontKey) -> Shown {
        if is_invisible(ch) {
            return Shown::Nothing;
        }
        if let Some(byte) = unicode_to_winansi(ch) {
            return Shown::Standard(byte);
        }
        if needs_shaping(ch) {
            return Shown::Unsupported;
        }
        if let Some(glyph) = self.glyph(ch, key) {
            return Shown::Glyph(glyph);
        }
        ascii_fallback(ch).map_or(Shown::Unsupported, Shown::Ascii)
    }

    pub(crate) fn char_width_em(&self, ch: char, key: FontKey) -> f32 {
        match self.resolve(ch, key) {
            Shown::Standard(_) => standard_width_em(ch, key),
            Shown::Glyph(glyph) => glyph.advance_em,
            Shown::Ascii(text) => text.chars().map(|c| standard_width_em(c, key)).sum(),
            Shown::Nothing => 0.0,
            Shown::Unsupported => standard_width_em('?', key),
        }
    }

    pub(crate) fn text_width(&self, text: &str, key: FontKey, font_size: f32) -> f32 {
        text.chars().map(|c| self.char_width_em(c, key)).sum::<f32>() * font_size
    }

    /// The operators that show `text` at the current position of a PDF text object.
    pub(crate) fn show_text(&self, text: &str, key: FontKey, font_size: f32) -> String {
        let mut out = String::with_capacity(text.len() + 24);
        // What the open string is in: a Windows font, or `None` for the standard font.
        let mut open: Option<Option<usize>> = None;
        let mut switch_to = |out: &mut String, font: Option<usize>| {
            if open == Some(font) {
                return;
            }
            out.push_str(match open {
                Some(None) => ") Tj ",
                Some(Some(_)) => "> Tj ",
                None => "",
            });
            let _ = match font {
                None => write!(out, "{} {font_size:.2} Tf (", key.pdf_name()),
                Some(index) => write!(out, "/U{index} {font_size:.2} Tf <"),
            };
            open = Some(font);
        };
        for ch in text.chars() {
            match self.resolve(ch, key) {
                Shown::Standard(byte) => {
                    switch_to(&mut out, None);
                    push_literal(&mut out, byte);
                }
                Shown::Glyph(glyph) => {
                    switch_to(&mut out, Some(glyph.font));
                    let _ = write!(&mut out, "{:04X}", glyph.cid);
                }
                Shown::Ascii(text) => {
                    switch_to(&mut out, None);
                    text.bytes().for_each(|byte| push_literal(&mut out, byte));
                }
                Shown::Nothing => {}
                Shown::Unsupported => {
                    self.unsupported.borrow_mut().insert(ch);
                    switch_to(&mut out, None);
                    out.push('?');
                }
            }
        }
        out.push_str(match open {
            Some(None) => ") Tj",
            Some(Some(_)) => "> Tj",
            None => "",
        });
        out
    }

    /// The Windows fonts that the text needs, as PDF objects numbered from `first_object`.
    pub(crate) fn embedded_fonts(&self, first_object: usize) -> Result<Vec<EmbeddedFont>, String> {
        let mut used: BTreeMap<usize, BTreeMap<u16, (char, f32)>> = BTreeMap::new();
        for (&(ch, _), glyph) in self.glyphs.borrow().iter() {
            let Some(glyph) = glyph else { continue };
            // Characters can share a glyph. The first one is what copying the text gives.
            used.entry(glyph.font)
                .or_default()
                .entry(glyph.cid)
                .and_modify(|(first, _)| *first = ch.min(*first))
                .or_insert((ch, glyph.advance_em));
        }
        let mut fonts = Vec::with_capacity(used.len());
        let mut object = first_object;
        for (index, glyphs) in used {
            let Some(font) = self.font(index) else { continue };
            let objects = font_objects(font, index, &glyphs, object)
                .map_err(|err| format!("Failed to embed the font {}: {err}", FONT_FILES[index]))?;
            object += objects.len();
            fonts.push(EmbeddedFont {
                resource_name: format!("/U{index}"),
                objects,
            });
        }
        Ok(fonts)
    }
}

fn font_objects(
    font: &WindowsFont,
    index: usize,
    glyphs: &BTreeMap<u16, (char, f32)>,
    first_object: usize,
) -> Result<Vec<Vec<u8>>, String> {
    let face = ttf_parser::Face::parse(&font.bytes, 0).map_err(|e| e.to_string())?;
    let subset = subsetter::subset(&font.bytes, 0, &font.glyph_ids.borrow())
        .map_err(|e| e.to_string())?;
    let font_name = face
        .names()
        .into_iter()
        .filter(|name| name.name_id == name_id::POST_SCRIPT_NAME)
        .find_map(|name| name.to_string())
        .unwrap_or_default();
    let font_name: String = font_name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .collect();
    // The prefix marks a font as incomplete and has to differ between the fonts of a document.
    let base_font = format!("JAZZD{}+{font_name}", (b'A' + index as u8) as char);

    let per_mille = |value: i16| f32::from(value) * 1000.0 / f32::from(face.units_per_em());
    let bounds = face.global_bounding_box();
    let mut widths = String::new();
    for (cid, (_, advance_em)) in glyphs {
        let _ = write!(&mut widths, "{cid} [{:.0}] ", advance_em * 1000.0);
    }

    let (descendant, descriptor, file, to_unicode) = (
        first_object + 1,
        first_object + 2,
        first_object + 3,
        first_object + 4,
    );
    Ok(vec![
        format!(
            "<< /Type /Font /Subtype /Type0 /BaseFont /{base_font} /Encoding /Identity-H /DescendantFonts [{descendant} 0 R] /ToUnicode {to_unicode} 0 R >>"
        )
        .into_bytes(),
        format!(
            "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /{base_font} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor {descriptor} 0 R /CIDToGIDMap /Identity /W [{widths}] >>"
        )
        .into_bytes(),
        format!(
            "<< /Type /FontDescriptor /FontName /{base_font} /Flags 4 /FontBBox [{:.0} {:.0} {:.0} {:.0}] /ItalicAngle {:.0} /Ascent {:.0} /Descent {:.0} /CapHeight {:.0} /StemV 80 /FontFile2 {file} 0 R >>",
            per_mille(bounds.x_min),
            per_mille(bounds.y_min),
            per_mille(bounds.x_max),
            per_mille(bounds.y_max),
            face.italic_angle(),
            per_mille(face.ascender()),
            per_mille(face.descender()),
            per_mille(face.capital_height().unwrap_or_else(|| face.ascender())),
        )
        .into_bytes(),
        compressed_stream(&subset, &format!(" /Length1 {}", subset.len()))?,
        compressed_stream(to_unicode_cmap(glyphs).as_bytes(), "")?,
    ])
}

fn compressed_stream(data: &[u8], extra_entries: &str) -> Result<Vec<u8>, String> {
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(data).map_err(|e| e.to_string())?;
    let compressed = encoder.finish().map_err(|e| e.to_string())?;
    let mut object = format!(
        "<< /Filter /FlateDecode /Length {}{extra_entries} >>\nstream\n",
        compressed.len()
    )
    .into_bytes();
    object.extend_from_slice(&compressed);
    object.extend_from_slice(b"\nendstream");
    Ok(object)
}

/// Tells viewers which characters the glyphs stand for, so that text can be searched and copied.
fn to_unicode_cmap(glyphs: &BTreeMap<u16, (char, f32)>) -> String {
    let mut cmap = String::from(
        "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n",
    );
    let entries: Vec<_> = glyphs.iter().collect();
    // A block may hold 100 entries at most.
    for block in entries.chunks(100) {
        let _ = writeln!(&mut cmap, "{} beginbfchar", block.len());
        for (cid, (ch, _)) in block {
            let _ = write!(&mut cmap, "<{cid:04X}> <");
            for unit in ch.encode_utf16(&mut [0; 2]) {
                let _ = write!(&mut cmap, "{unit:04X}");
            }
            cmap.push_str(">\n");
        }
        cmap.push_str("endbfchar\n");
    }
    cmap.push_str("endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n");
    cmap
}

/// Characters that say how to treat their neighbours and have no look of their own.
fn is_invisible(ch: char) -> bool {
    ch.is_control()
        || matches!(
            ch,
            '\u{AD}'
                | '\u{200B}'..='\u{200F}'
                | '\u{202A}'..='\u{202E}'
                | '\u{2060}'..='\u{206F}'
                | '\u{FE00}'..='\u{FE0F}'
                | '\u{FEFF}'
        )
}

/// Scripts that are written from right to left, or whose letters change with their neighbours.
/// Placing their glyphs one after the other gives wrong text, which is worse than a warning.
fn needs_shaping(ch: char) -> bool {
    matches!(
        ch,
        '\u{0590}'..='\u{109F}'
            | '\u{1100}'..='\u{11FF}'
            | '\u{1700}'..='\u{18AF}'
            | '\u{1900}'..='\u{1CFF}'
            | '\u{A800}'..='\u{ABFF}'
            | '\u{FB1D}'..='\u{FDFF}'
            | '\u{FE70}'..='\u{FEFE}'
            | '\u{10800}'..='\u{11FFF}'
            | '\u{1E800}'..='\u{1EFFF}'
    )
}

fn ascii_fallback(ch: char) -> Option<&'static str> {
    match ch {
        '\u{2192}' => Some("->"),
        '\u{2190}' => Some("<-"),
        '\u{2194}' => Some("<->"),
        '\u{2265}' => Some(">="),
        '\u{2264}' => Some("<="),
        '\u{2260}' => Some("!="),
        _ => None,
    }
}

fn standard_width_em(ch: char, font: FontKey) -> f32 {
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

fn push_literal(out: &mut String, byte: u8) {
    match byte {
        b'\\' => out.push_str("\\\\"),
        b'(' => out.push_str("\\("),
        b')' => out.push_str("\\)"),
        0x20..=0x7E => out.push(byte as char),
        _ => {
            let _ = write!(out, "\\{byte:03o}");
        }
    }
}
