//! The fonts of the text that JazzDocs writes into PDF files: exported **Markdown Documents** and
//! text boxes. Western text uses the standard PDF fonts, which
//! every viewer has. For everything else the glyphs are taken from the fonts that come with
//! Windows, and only the ones that the text needs are put into the PDF.

use flate2::{write::ZlibEncoder, Compression};
use lopdf::{dictionary, Dictionary, Object, Stream};
use std::cell::{OnceCell, RefCell};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fmt::Write as _;
use std::io::Write as _;
use std::path::PathBuf;
use subsetter::GlyphRemapper;
use ttf_parser::{name_id, Permissions};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum FontKey {
    Regular,
    Bold,
    Italic,
    BoldItalic,
    Mono,
    MonoBold,
}

/// The files in the Windows font folder. Arial and Courier New look like the standard fonts and
/// cover Latin, Greek and Cyrillic. The others are Chinese, Japanese, Korean and symbols.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum FontFile {
    Arial,
    ArialBold,
    ArialItalic,
    ArialBoldItalic,
    Courier,
    CourierBold,
    YaHei,
    YaHeiBold,
    SimSun,
    /// The rare Chinese characters.
    SimSunExtB,
    MsGothic,
    Malgun,
    MalgunBold,
    SegoeSymbol,
}

impl FontFile {
    const COUNT: usize = Self::SegoeSymbol as usize + 1;

    fn file_name(self) -> &'static str {
        match self {
            Self::Arial => "arial.ttf",
            Self::ArialBold => "arialbd.ttf",
            Self::ArialItalic => "ariali.ttf",
            Self::ArialBoldItalic => "arialbi.ttf",
            Self::Courier => "cour.ttf",
            Self::CourierBold => "courbd.ttf",
            Self::YaHei => "msyh.ttc",
            Self::YaHeiBold => "msyhbd.ttc",
            Self::SimSun => "simsun.ttc",
            Self::SimSunExtB => "simsunb.ttf",
            Self::MsGothic => "msgothic.ttc",
            Self::Malgun => "malgun.ttf",
            Self::MalgunBold => "malgunbd.ttf",
            Self::SegoeSymbol => "seguisym.ttf",
        }
    }

    fn resource_name(self) -> String {
        format!("U{}", self as usize)
    }
}

impl FontKey {
    const ALL: [Self; 6] = [
        Self::Regular,
        Self::Bold,
        Self::Italic,
        Self::BoldItalic,
        Self::Mono,
        Self::MonoBold,
    ];

    /// The standard PDF font.
    fn base_font(self) -> &'static str {
        match self {
            Self::Regular => "Helvetica",
            Self::Bold => "Helvetica-Bold",
            Self::Italic => "Helvetica-Oblique",
            Self::BoldItalic => "Helvetica-BoldOblique",
            Self::Mono => "Courier",
            Self::MonoBold => "Courier-Bold",
        }
    }

    fn resource_name(self) -> String {
        format!("F{}", self as usize + 1)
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

    /// Where to look for a glyph, best match first.
    fn candidates(self) -> impl Iterator<Item = FontFile> {
        use FontFile::*;
        let same_style: &[FontFile] = match self {
            Self::Regular => &[Arial],
            Self::Bold => &[ArialBold],
            Self::Italic => &[ArialItalic, Arial],
            Self::BoldItalic => &[ArialBoldItalic, ArialBold],
            Self::Mono => &[Courier, Arial],
            Self::MonoBold => &[CourierBold, ArialBold],
        };
        let other_scripts: &[FontFile] = if self.is_bold() {
            &[YaHeiBold, YaHei, SimSun, SimSunExtB, MsGothic, MalgunBold, Malgun, SegoeSymbol]
        } else {
            &[YaHei, SimSun, SimSunExtB, MsGothic, Malgun, SegoeSymbol]
        };
        same_style.iter().chain(other_scripts).copied()
    }
}

struct WindowsFont {
    bytes: Vec<u8>,
    glyph_ids: RefCell<GlyphRemapper>,
}

#[derive(Debug, Clone, Copy)]
struct Glyph {
    font: FontFile,
    /// The glyph's number in the part of the font that is put into the PDF.
    cid: u16,
    advance_em: f32,
}

/// A glyph that is put into the PDF, and the character that copying it gives.
struct UsedGlyph {
    ch: char,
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
    /// One for each [`FontFile`], read when a character first needs it.
    fonts: [OnceCell<Option<WindowsFont>>; FontFile::COUNT],
    glyphs: RefCell<HashMap<(char, FontKey), Option<Glyph>>>,
    unsupported: RefCell<BTreeSet<char>>,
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

    fn font(&self, file: FontFile) -> Option<&WindowsFont> {
        self.fonts[file as usize]
            .get_or_init(|| {
                let bytes = std::fs::read(self.fonts_dir.join(file.file_name())).ok()?;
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
                key.candidates().find_map(|file| {
                    let font = self.font(file)?;
                    let face = ttf_parser::Face::parse(&font.bytes, 0).ok()?;
                    let id = face.glyph_index(ch).filter(|id| id.0 != 0)?;
                    let advance = face.glyph_hor_advance(id)?;
                    Some(Glyph {
                        font: file,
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

    pub(crate) fn supports(&self, text: &str) -> bool {
        !text
            .chars()
            .any(|ch| matches!(self.resolve(ch, FontKey::Regular), Shown::Unsupported))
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
        let mut open: Option<Option<FontFile>> = None;
        let mut switch_to = |out: &mut String, font: Option<FontFile>| {
            if open == Some(font) {
                return;
            }
            out.push_str(match open {
                Some(None) => ") Tj ",
                Some(Some(_)) => "> Tj ",
                None => "",
            });
            let _ = match font {
                None => write!(out, "/{} {font_size:.2} Tf (", key.resource_name()),
                Some(file) => write!(out, "/{} {font_size:.2} Tf <", file.resource_name()),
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

    /// Splits `text` into lines that fit into `max_width`, and keeps its own line breaks and spaces.
    pub(crate) fn wrap_text(
        &self,
        text: &str,
        key: FontKey,
        font_size: f32,
        max_width: f32,
    ) -> Vec<String> {
        let mut lines = Vec::new();
        for paragraph in text.replace("\r\n", "\n").replace('\t', "        ").split(['\n', '\r']) {
            let mut line = String::new();
            let mut line_width = 0.0;
            let mut chars = paragraph.chars().peekable();
            while let Some(first) = chars.next() {
                let mut run = String::from(first);
                let mut previous = first;
                while let Some(ch) = chars.next_if(|ch| !may_break_between(previous, *ch)) {
                    run.push(ch);
                    previous = ch;
                }
                let run_width = self.text_width(&run, key, font_size);
                // Spaces at the end of a line may stick out.
                if first.is_whitespace() || line_width + run_width <= max_width {
                    line.push_str(&run);
                    line_width += run_width;
                    continue;
                }
                if !line.is_empty() {
                    lines.push(std::mem::take(&mut line));
                    line_width = 0.0;
                }
                for ch in run.chars() {
                    let width = self.char_width_em(ch, key) * font_size;
                    if !line.is_empty() && line_width + width > max_width {
                        lines.push(std::mem::take(&mut line));
                        line_width = 0.0;
                    }
                    line.push(ch);
                    line_width += width;
                }
            }
            lines.push(line);
        }
        lines
    }

    /// The fonts that the text needs, as PDF objects numbered from `first_object`. The first one
    /// is the font dictionary for the resources of a page or drawing.
    pub(crate) fn font_objects(&self, first_object: u32) -> Result<Vec<Object>, String> {
        let mut resources = Dictionary::new();
        let mut objects = vec![Object::Null];
        for key in FontKey::ALL {
            resources.set(key.resource_name(), (first_object + objects.len() as u32, 0));
            objects.push(
                dictionary! {
                    "Type" => "Font",
                    "Subtype" => "Type1",
                    "BaseFont" => key.base_font(),
                    "Encoding" => "WinAnsiEncoding",
                }
                .into(),
            );
        }

        let mut used: BTreeMap<FontFile, BTreeMap<u16, UsedGlyph>> = BTreeMap::new();
        for (&(ch, _), glyph) in self.glyphs.borrow().iter() {
            let Some(glyph) = glyph else { continue };
            // Characters can share a glyph. The first one is what copying the text gives.
            used.entry(glyph.font)
                .or_default()
                .entry(glyph.cid)
                .and_modify(|used| used.ch = ch.min(used.ch))
                .or_insert(UsedGlyph { ch, advance_em: glyph.advance_em });
        }
        for (file, glyphs) in used {
            let Some(font) = self.font(file) else { continue };
            let first = first_object + objects.len() as u32;
            resources.set(file.resource_name(), (first, 0));
            objects.extend(windows_font_objects(font, &glyphs, first).map_err(|err| {
                format!("Failed to embed the font {}: {err}", file.file_name())
            })?);
        }
        objects[0] = resources.into();
        Ok(objects)
    }
}

/// The parts of a Windows font as PDF objects. The first one is the font itself.
fn windows_font_objects(
    font: &WindowsFont,
    glyphs: &BTreeMap<u16, UsedGlyph>,
    first_object: u32,
) -> Result<Vec<Object>, String> {
    let face = ttf_parser::Face::parse(&font.bytes, 0).map_err(|e| e.to_string())?;
    let subset = subsetter::subset(&font.bytes, 0, &font.glyph_ids.borrow())
        .map_err(|e| e.to_string())?;
    let font_name: String = face
        .names()
        .into_iter()
        .filter(|name| name.name_id == name_id::POST_SCRIPT_NAME)
        .find_map(|name| name.to_string())
        .unwrap_or_default()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .collect();
    let base_font = format!("{}+{font_name}", subset_tag(glyphs));

    let per_mille = |value: i16| {
        (f64::from(value) * 1000.0 / f64::from(face.units_per_em())).round() as i64
    };
    let bounds = face.global_bounding_box();
    let bounds = [bounds.x_min, bounds.y_min, bounds.x_max, bounds.y_max];
    let widths: Vec<Object> = glyphs
        .iter()
        .flat_map(|(cid, glyph)| {
            let width = (glyph.advance_em * 1000.0).round() as i64;
            [i64::from(*cid).into(), vec![Object::Integer(width)].into()]
        })
        .collect();

    let reference = |offset: u32| Object::Reference((first_object + offset, 0));
    Ok(vec![
        dictionary! {
            "Type" => "Font",
            "Subtype" => "Type0",
            "BaseFont" => base_font.as_str(),
            "Encoding" => "Identity-H",
            "DescendantFonts" => vec![reference(1)],
            "ToUnicode" => reference(4),
        }
        .into(),
        dictionary! {
            "Type" => "Font",
            "Subtype" => "CIDFontType2",
            "BaseFont" => base_font.as_str(),
            "CIDSystemInfo" => dictionary! {
                "Registry" => Object::string_literal("Adobe"),
                "Ordering" => Object::string_literal("Identity"),
                "Supplement" => 0,
            },
            "FontDescriptor" => reference(2),
            "CIDToGIDMap" => "Identity",
            "W" => widths,
        }
        .into(),
        dictionary! {
            "Type" => "FontDescriptor",
            "FontName" => base_font.as_str(),
            "Flags" => 4,
            "FontBBox" => bounds.map(|value| Object::Integer(per_mille(value))).to_vec(),
            "ItalicAngle" => face.italic_angle().round() as i64,
            "Ascent" => per_mille(face.ascender()),
            "Descent" => per_mille(face.descender()),
            "CapHeight" => per_mille(face.capital_height().unwrap_or_else(|| face.ascender())),
            "StemV" => 80,
            "FontFile2" => reference(3),
        }
        .into(),
        compressed_stream(&subset, dictionary! { "Length1" => subset.len() as i64 })?,
        compressed_stream(to_unicode_cmap(glyphs).as_bytes(), Dictionary::new())?,
    ])
}

/// Six letters that mark a font as incomplete. They have to differ between the parts of a font
/// that are in the same document, which can come from different saves.
fn subset_tag(glyphs: &BTreeMap<u16, UsedGlyph>) -> String {
    let mut hash = glyphs.values().fold(0xcbf2_9ce4_8422_2325_u64, |hash, glyph| {
        (hash ^ u64::from(u32::from(glyph.ch))).wrapping_mul(0x0100_0000_01b3)
    });
    (0..6)
        .map(|_| {
            let letter = b'A' + (hash % 26) as u8;
            hash /= 26;
            char::from(letter)
        })
        .collect()
}

fn compressed_stream(data: &[u8], mut entries: Dictionary) -> Result<Object, String> {
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(data).map_err(|e| e.to_string())?;
    entries.set("Filter", "FlateDecode");
    let compressed = encoder.finish().map_err(|e| e.to_string())?;
    Ok(Stream::new(entries, compressed).into())
}

/// Tells viewers which characters the glyphs stand for, so that text can be searched and copied.
fn to_unicode_cmap(glyphs: &BTreeMap<u16, UsedGlyph>) -> String {
    let mut cmap = String::from(
        "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n",
    );
    let entries: Vec<_> = glyphs.iter().collect();
    // A block may hold 100 entries at most.
    for block in entries.chunks(100) {
        let _ = writeln!(&mut cmap, "{} beginbfchar", block.len());
        for (cid, glyph) in block {
            let _ = write!(&mut cmap, "<{cid:04X}> <");
            for unit in glyph.ch.encode_utf16(&mut [0; 2]) {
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

/// Whether a line may start with `ch` although no space comes before it, as in Chinese text.
fn may_start_line(ch: char) -> bool {
    let is_cjk = matches!(ch, '\u{2E80}'..='\u{9FFF}' | '\u{F900}'..='\u{FAFF}' | '\u{FF00}'..='\u{FFEF}' | '\u{20000}'..='\u{3FFFF}');
    // Closing punctuation stays with the text before it.
    is_cjk && !"、。〉》」』】〕〗！），．：；？］｝～ー々".contains(ch)
}

/// Whether a line of text may end between two characters.
pub(crate) fn may_break_between(previous: char, ch: char) -> bool {
    previous.is_whitespace() != ch.is_whitespace()
        || may_start_line(ch)
        || (may_start_line(previous) && ch.is_alphanumeric())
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
