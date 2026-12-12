//! Comparable characters paired with byte ranges in the original string.
use crate::TextRange;
use alloc::vec::Vec;

pub struct Mapped {
    pub chars: Vec<char>,
    spans: Vec<TextRange>,
}
impl Mapped {
    #[must_use]
    pub fn tex(text: &str) -> Self {
        Self::parse(text, true)
    }
    #[must_use]
    pub fn pdf(text: &str) -> Self {
        Self::parse(text, false)
    }
    fn parse(text: &str, tex: bool) -> Self {
        let mut out = Self {
            chars: Vec::new(),
            spans: Vec::new(),
        };
        let mut it = text.char_indices().peekable();
        while let Some((start, c)) = it.next() {
            if tex && c == '%' {
                while it.next_if(|(_, d)| *d != '\n').is_some() {}
                continue;
            }
            if tex && c == '\\' {
                if it.peek().is_some_and(|(_, d)| d.is_ascii_alphabetic()) {
                    let mut end = start + 1;
                    while let Some((p, d)) = it.next_if(|(_, d)| d.is_ascii_alphabetic()) {
                        end = p + d.len_utf8();
                    }
                    let name = &text[start + 1..end];
                    if let Some(symbol) = symbol(name) {
                        out.push(symbol, start, end);
                    }
                    continue;
                }
                if let Some((p, d)) = it.next() {
                    out.push(d, start, p + d.len_utf8());
                }
                continue;
            }
            if tex && matches!(c, '{' | '}' | '$' | '^' | '_' | '~') {
                continue;
            }
            out.push(c, start, start + c.len_utf8());
        }
        out
    }
    fn push(&mut self, c: char, from: usize, to: usize) {
        if c.is_whitespace() || c == '\u{ad}' {
            return;
        }
        let s = match c {
            'ﬁ' => "fi",
            'ﬂ' => "fl",
            'ﬀ' => "ff",
            'ﬃ' => "ffi",
            'ﬄ' => "ffl",
            _ => "",
        };
        if s.is_empty() {
            self.chars.push(match c {
                '−' => '-',
                '’' | '‘' => '\'',
                '“' | '”' => '"',
                v => v,
            });
            self.spans.push(TextRange { from, to });
        } else {
            for d in s.chars() {
                self.chars.push(d);
                self.spans.push(TextRange { from, to });
            }
        }
    }
    #[must_use]
    pub fn range(&self, start: usize, end: usize) -> Option<TextRange> {
        Some(TextRange {
            from: self.spans.get(start)?.from,
            to: self.spans.get(end.checked_sub(1)?)?.to,
        })
    }
}
fn symbol(name: &str) -> Option<char> {
    Some(match name {
        "alpha" => 'α',
        "beta" => 'β',
        "gamma" => 'γ',
        "delta" => 'δ',
        "Delta" => 'Δ',
        "theta" => 'θ',
        "mu" => 'μ',
        "sigma" => 'σ',
        "pi" => 'π',
        "times" => '×',
        "pm" => '±',
        "leq" => '≤',
        "geq" => '≥',
        "infty" => '∞',
        _ => return None,
    })
}
