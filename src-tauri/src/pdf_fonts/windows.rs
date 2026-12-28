//! The fonts that come with Windows.

use super::FontKey;
use std::path::PathBuf;

/// The files in the Windows font folder. Arial and Courier New look like the standard fonts and
/// cover Latin, Greek and Cyrillic. The others are Chinese, Japanese, Korean and symbols.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum FontFile {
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
    pub(super) const COUNT: usize = Self::SegoeSymbol as usize + 1;

    pub(super) fn path(self) -> PathBuf {
        let windows = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
        PathBuf::from(windows).join("Fonts").join(match self {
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
        })
    }

    /// Which font to use of a file that holds several.
    pub(super) fn face_index(self) -> u32 {
        0
    }

    /// Where to look for a glyph, best match first.
    pub(super) fn candidates(key: FontKey) -> impl Iterator<Item = Self> {
        use FontFile::*;
        let same_style: &[Self] = match key {
            FontKey::Regular => &[Arial],
            FontKey::Bold => &[ArialBold],
            FontKey::Italic => &[ArialItalic, Arial],
            FontKey::BoldItalic => &[ArialBoldItalic, ArialBold],
            FontKey::Mono => &[Courier, Arial],
            FontKey::MonoBold => &[CourierBold, ArialBold],
        };
        let other_scripts: &[Self] = if key.is_bold() {
            &[YaHeiBold, YaHei, SimSun, SimSunExtB, MsGothic, MalgunBold, Malgun, SegoeSymbol]
        } else {
            &[YaHei, SimSun, SimSunExtB, MsGothic, Malgun, SegoeSymbol]
        };
        same_style.iter().chain(other_scripts).copied()
    }
}
