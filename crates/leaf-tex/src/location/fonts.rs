//! The EC package provides metrics but no outlines. Without CM-Super, use the
//! bundled Latin Modern outlines for the private locator PDF only. The XDV
//! already contains the line breaks and glyph positions.
use std::fmt::Write;

pub(super) fn ec_map() -> String {
    let mut map = String::new();
    // EC design sizes are in hundredths of a point.
    for size in [
        500, 600, 700, 800, 900, 1000, 1095, 1200, 1440, 1728, 2074, 2488, 2986, 3583,
    ] {
        let roman = (size / 100).min(12);
        let sans = roman.max(8);
        let body = if size >= 1728 { 17 } else { roman };
        for (shape, face, optical) in [
            ("rm", "r", body),
            ("bx", "bx", roman),
            ("ti", "ri", roman.max(7)),
            ("sl", "ro", body.max(8)),
            ("bi", "bxi", 10),
            ("bl", "bxo", 10),
            ("rb", "b", 10),
            ("cc", "csc", 10),
            ("sc", "csco", 10),
            ("ss", "ss", body.max(8)),
            ("si", "sso", body.max(8)),
            ("sx", "ssbx", 10),
            ("so", "ssbo", 10),
            ("tt", "tt", sans),
            ("it", "tti", 10),
            ("st", "tto", 10),
            ("tc", "tcsc", 10),
            ("vt", "vtt", 10),
            ("vi", "vtto", 10),
        ] {
            for (prefix, encoding) in [("ec", "ec"), ("tc", "ts1")] {
                let _ = writeln!(
                    map,
                    "{prefix}{shape}{size:04} lm-{encoding} lm{face}{optical}"
                );
            }
        }
    }
    map
}
