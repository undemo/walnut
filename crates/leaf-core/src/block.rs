//! Stable identities and literal source quotes, independent of storage.
use crate::TextRange;
use alloc::string::String;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum BlockKind {
    Heading,
    Paragraph,
    Caption,
    Equation,
    ListItem,
    Environment,
}

/// Float and standalone table environments can carry a page crop.
#[must_use]
pub fn illustrated(name: &str) -> bool {
    matches!(
        name.trim(),
        "figure" | "figure*" | "table" | "table*" | "tabular" | "tabular*"
    )
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct Block {
    pub id: String,
    pub path: String,
    pub kind: BlockKind,
    pub range: TextRange,
    pub hash: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Anchor {
    pub path: String,
    pub block_id: String,
    pub quote: String,
    pub prefix: String,
    pub suffix: String,
}
