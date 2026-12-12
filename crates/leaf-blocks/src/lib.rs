//! Per-file syntax trees and durable semantic identities.
#![forbid(unsafe_code)]
pub mod history;
pub mod library;
mod parse;
mod reconcile;
mod store;
use leaf_core::{TextRange, block::Block};
pub use reconcile::{Edit, reconcile};
use serde::{Deserialize, Serialize};
pub use store::Catalog;
use tree_sitter::{InputEdit, Parser, Point, Tree};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("invalid LaTeX grammar: {0}")]
    Grammar(#[from] tree_sitter::LanguageError),
    #[error("invalid source interval or interrupted parse")]
    InvalidEdit,
    #[error("invalid block catalog version {0}")]
    Catalog(u32),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
}
/// Persist the content used for matching together with each public block.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Entry {
    pub block: Block,
    text: String,
    level: u8,
}

/// One physical file, regardless of how often TeX includes it.
pub struct Document {
    path: String,
    source: String,
    tree: Tree,
    parser: Parser,
    entries: Vec<Entry>,
}
impl Document {
    /// # Errors
    /// Returns grammar configuration or parse errors.
    pub fn open(path: &str, source: String, old: &[Entry]) -> Result<Self, Error> {
        let mut parser = Parser::new();
        parser.set_language(&codebook_tree_sitter_latex::LANGUAGE.into())?;
        let tree = parser.parse(&source, None).ok_or(Error::InvalidEdit)?;
        let entries = reconcile(old, parse::entries(path, &source, &tree), None);
        Ok(Self {
            path: path.into(),
            source,
            tree,
            parser,
            entries,
        })
    }
    /// # Errors
    /// Rejects byte intervals outside the current source or split scalars.
    pub fn replace(&mut self, range: TextRange, insert: &str) -> Result<(), Error> {
        self.replace_all(&[(range, insert)], None)
    }
    /// Apply disjoint replacements in descending original coordinate order.
    /// # Errors
    /// The old tree and identities remain usable if a range or the expected final text is invalid.
    pub fn replace_all(
        &mut self,
        replacements: &[(TextRange, &str)],
        expected: Option<&str>,
    ) -> Result<(), Error> {
        let mut text = self.source.clone();
        let mut prior = self.tree.clone();
        let mut edits = Vec::with_capacity(replacements.len());
        for &(range, insert) in replacements {
            edits.push(edit_tree(&mut prior, &mut text, range, insert)?);
        }
        if expected.is_some_and(|e| e != text) {
            return Err(Error::InvalidEdit);
        }
        let tree = self
            .parser
            .parse(&text, Some(&prior))
            .ok_or(Error::InvalidEdit)?;
        self.entries = reconcile(
            &self.entries,
            parse::entries(&self.path, &text, &tree),
            Some(&edits),
        );
        self.source = text;
        self.tree = tree;
        Ok(())
    }
    #[must_use]
    pub fn entries(&self) -> &[Entry] {
        &self.entries
    }
    #[must_use]
    pub fn source(&self) -> &str {
        &self.source
    }
}
fn edit_tree(
    prior: &mut Tree,
    text: &mut String,
    range: TextRange,
    insert: &str,
) -> Result<Edit, Error> {
    text.get(range.from..range.to).ok_or(Error::InvalidEdit)?;
    let start_position = point(text, range.from);
    let old_end_position = point(text, range.to);
    text.replace_range(range.from..range.to, insert);
    let new_end = range.from + insert.len();
    prior.edit(&InputEdit {
        start_byte: range.from,
        old_end_byte: range.to,
        new_end_byte: new_end,
        start_position,
        old_end_position,
        new_end_position: point(text, new_end),
    });
    Ok(Edit {
        old: range,
        new_len: insert.len(),
    })
}
fn point(text: &str, byte: usize) -> Point {
    let prefix = &text[..byte];
    Point::new(
        prefix.bytes().filter(|&c| c == b'\n').count(),
        prefix.rsplit('\n').next().map_or(0, str::len),
    )
}
#[cfg(test)]
mod tests;
