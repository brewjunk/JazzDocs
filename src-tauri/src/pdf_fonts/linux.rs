//! Free fonts of Debian-style systems. The `.deb` depends on their packages (`tauri.linux.conf.json`).

use super::FontKey;
use std::path::{Path, PathBuf};

/// The Liberation fonts look like the standard fonts and cover Latin, Greek and Cyrillic. Noto
/// covers Chinese, Japanese and Korean, and DejaVu has symbols.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum FontFile {
    LiberationSans,
    LiberationSansBold,
    LiberationSansItalic,
    LiberationSansBoldItalic,
    LiberationMono,
    LiberationMonoBold,
    NotoCjk,
    NotoCjkBold,
    DejaVu,
    DejaVuBold,
}

impl FontFile {
    pub(super) const COUNT: usize = Self::DejaVuBold as usize + 1;

    pub(super) fn path(self) -> PathBuf {
        Path::new("/usr/share/fonts").join(match self {
            Self::LiberationSans => "truetype/liberation/LiberationSans-Regular.ttf",
            Self::LiberationSansBold => "truetype/liberation/LiberationSans-Bold.ttf",
            Self::LiberationSansItalic => "truetype/liberation/LiberationSans-Italic.ttf",
            Self::LiberationSansBoldItalic => "truetype/liberation/LiberationSans-BoldItalic.ttf",
            Self::LiberationMono => "truetype/liberation/LiberationMono-Regular.ttf",
            Self::LiberationMonoBold => "truetype/liberation/LiberationMono-Bold.ttf",
            Self::NotoCjk => "opentype/noto/NotoSansCJK-Regular.ttc",
            Self::NotoCjkBold => "opentype/noto/NotoSansCJK-Bold.ttc",
            Self::DejaVu => "truetype/dejavu/DejaVuSans.ttf",
            Self::DejaVuBold => "truetype/dejavu/DejaVuSans-Bold.ttf",
        })
    }

    /// Which font to use of a file that holds several.
    pub(super) fn face_index(self) -> u32 {
        match self {
            // Simplified Chinese, after Japanese and Korean. Each has the characters of all.
            Self::NotoCjk | Self::NotoCjkBold => 2,
            _ => 0,
        }
    }

    /// Where to look for a glyph, best match first.
    pub(super) fn candidates(key: FontKey) -> impl Iterator<Item = Self> {
        use FontFile::*;
        let same_style: &[Self] = match key {
            FontKey::Regular => &[LiberationSans],
            FontKey::Bold => &[LiberationSansBold],
            FontKey::Italic => &[LiberationSansItalic, LiberationSans],
            FontKey::BoldItalic => &[LiberationSansBoldItalic, LiberationSansBold],
            FontKey::Mono => &[LiberationMono, LiberationSans],
            FontKey::MonoBold => &[LiberationMonoBold, LiberationSansBold],
        };
        let other_scripts: &[Self] = if key.is_bold() {
            &[NotoCjkBold, NotoCjk, DejaVuBold, DejaVu]
        } else {
            &[NotoCjk, DejaVu]
        };
        same_style.iter().chain(other_scripts).copied()
    }
}
