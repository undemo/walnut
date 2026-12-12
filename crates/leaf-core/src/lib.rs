//! Shared source document types. Offsets in Rust are UTF-8 byte offsets.
#![forbid(unsafe_code)]
#![no_std]
extern crate alloc;
use alloc::string::String;
pub mod anchor;
pub mod block;
pub mod geometry;
pub mod normalize;
pub mod text;
use serde::{Deserialize, Serialize};

/// Half-open source interval.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
pub struct TextRange {
    pub from: usize,
    pub to: usize,
}
/// A replacement for a source interval.
pub struct FileChange {
    pub path: String,
    pub range: TextRange,
    pub insert: String,
}
/// A compiler message located in the user's source.
#[derive(Clone, Serialize)]
pub struct Diagnostic {
    pub path: String,
    pub line: usize,
    pub severity: &'static str,
    pub message: String,
    pub raw: String,
}
