use alloc::vec::Vec;
/// Index of scalar boundaries in the editor and in UTF-8 source.
pub struct Utf16Index(Vec<(usize, usize)>);

#[derive(Debug, thiserror::Error)]
#[error("offset is outside the document or inside a scalar")]
pub struct InvalidOffset;

impl Utf16Index {
    #[must_use]
    pub fn new(text: &str) -> Self {
        let mut units = 0;
        let mut offsets: Vec<_> = text
            .char_indices()
            .map(|(byte, ch)| {
                let previous = units;
                units += ch.len_utf16();
                (previous, byte)
            })
            .collect();
        offsets.push((units, text.len()));
        Self(offsets)
    }

    /// # Errors
    /// Returns an error for a split surrogate pair or an out-of-range offset.
    pub fn byte(&self, units: usize) -> Result<usize, InvalidOffset> {
        self.0
            .binary_search_by_key(&units, |p| p.0)
            .map(|i| self.0[i].1)
            .map_err(|_| InvalidOffset)
    }

    /// # Errors
    /// Returns an error for a non-boundary byte offset.
    pub fn units(&self, byte: usize) -> Result<usize, InvalidOffset> {
        self.0
            .binary_search_by_key(&byte, |p| p.1)
            .map(|i| self.0[i].0)
            .map_err(|_| InvalidOffset)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn chinese_and_astral_boundaries() {
        let index = Utf16Index::new("A中🙂");
        for (units, bytes) in [(0, 0), (1, 1), (2, 4), (4, 8)] {
            assert_eq!(index.byte(units).ok(), Some(bytes));
            assert_eq!(index.units(bytes).ok(), Some(units));
        }
        assert!(index.byte(3).is_err());
        assert!(index.units(5).is_err());
        assert!(index.byte(5).is_err());
    }
}
