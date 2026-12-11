use super::LivePage;
use crate::TexError;
use std::collections::BTreeMap;

/// Captures from the C renderer and pages actually published have different lifetimes.
#[derive(Default)]
pub(super) struct Pages {
    pub(super) shown: BTreeMap<usize, LivePage>,
    pub(super) current: BTreeMap<usize, LivePage>,
    pub(super) sealed: bool,
}

impl Pages {
    pub(super) fn publish(&mut self, page: &LivePage) -> bool {
        if self.sealed {
            return false;
        }
        let index = page.page.index;
        let changed = self
            .shown
            .get(&index)
            .is_none_or(|p| p.page.hash != page.page.hash);
        self.shown.insert(index, page.clone());
        changed
    }
    pub(super) fn finish(&mut self, count: usize) -> Result<(), TexError> {
        if !self.sealed {
            self.current.retain(|&i, _| i <= count);
            if self.current.len() != count {
                return Err(TexError::Live("incomplete shipout".into()));
            }
            self.shown.clone_from(&self.current);
        }
        Ok(())
    }
}
