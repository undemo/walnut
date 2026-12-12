//! Verify a float's graphical body independently of the sampled source line.
use leaf_core::{block::Block, geometry::Rect};
use leaf_synctex::Index;

pub(super) fn confirmed(index: &Index, page: usize, rect: Rect, file: &str, block: &Block) -> bool {
    let Some(body) = file.get(block.range.from..block.range.to) else {
        return false;
    };
    let first = file[..block.range.from]
        .bytes()
        .filter(|&b| b == b'\n')
        .count()
        + 1;
    body.lines().enumerate().any(|(offset, line)| {
        let code = line.split('%').next().unwrap_or("");
        let graphic = code.contains(r"\includegraphics")
            || code.match_indices(r"\end{").any(|(i, _)| {
                code[i + 5..].split_once('}').is_some_and(|(name, _)| {
                    matches!(
                        name,
                        "picture"
                            | "tikzpicture"
                            | "tabular"
                            | "tabular*"
                            | "tabularx"
                            | "tabulary"
                    )
                })
            });
        graphic
            && index
                .enclosures(page, &block.path, first + offset)
                .any(|bounds| {
                    let overlap = rect.overlap(bounds);
                    // Both selections cover a majority of the other, in either drag direction.
                    overlap * 2. > rect.width * rect.height
                        && overlap * 2. > bounds.width * bounds.height
                })
    })
}
