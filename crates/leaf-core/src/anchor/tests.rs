#![allow(clippy::unwrap_used, clippy::expect_used)]
use super::*;
use crate::block::BlockKind;
fn block(text: &str) -> Block {
    Block {
        id: "b".into(),
        path: "s.tex".into(),
        kind: BlockKind::Paragraph,
        range: TextRange {
            from: 0,
            to: text.len(),
        },
        hash: String::new(),
        parent: None,
    }
}
#[test]
fn commands_math_and_pdf_characters_recover_source_bytes() {
    let t = r"看 \textbf{river}，其值 $x_1+\alpha$。";
    for (p, want) in [("river", "river"), ("x1+α", r"x_1+\alpha"), ("看", "看")] {
        let (r, _) = match_pdf(t, p).expect("unique quote");
        assert_eq!(&t[r.from..r.to], want);
    }
    assert!(match_pdf("相同；相同", "相同").is_none());
    assert!(match_pdf("calibration", "calibratlon").is_some());
}
#[test]
fn repeated_quote_split_and_deletion() {
    let t = "第一处河岸。\n\n第二处河岸。";
    let start = t.rfind("河岸").unwrap();
    let a = capture(
        t,
        &block(t),
        Some(TextRange {
            from: start,
            to: start + "河岸".len(),
        }),
    )
    .unwrap();
    let edited = "新增\n\n第一处河岸。\n\n第二处河岸。";
    let r = resolve(edited, &[], &a).unwrap();
    assert_eq!(r.from, edited.rfind("河岸").unwrap());
    let a = capture(
        "前后文",
        &block("前后文"),
        Some(TextRange { from: 0, to: 9 }),
    )
    .unwrap();
    let r = resolve("前\n\n后文", &[], &a).unwrap();
    assert_eq!(r.to, 11);
    assert!(resolve("已删除", &[], &a).is_none());
    let mut ambiguous = a;
    ambiguous.quote = "甲".into();
    ambiguous.prefix.clear();
    ambiguous.suffix.clear();
    assert!(resolve("甲甲", &[], &ambiguous).is_none());
}

#[test]
fn normalized_resolution_handles_commands_and_reformatted_equations() {
    let before = r"岸边的 $\alpha+x_1$。";
    let start = before.find('$').unwrap();
    let a = capture(
        before,
        &block(before),
        Some(TextRange {
            from: start,
            to: before.len() - 3,
        }),
    )
    .unwrap();
    let after = "岸边的 $\\alpha +\nx_{1}$。";
    let r = resolve(after, &[block(after)], &a).unwrap();
    assert_eq!(&after[r.from..r.to], "$\\alpha +\nx_{1}$");
}

#[test]
fn new_paragraphs_change_context_beyond_the_surviving_quote() {
    let before = "original previous paragraph\n\ncode-A repeated quote continues";
    let at = before.find("quote").unwrap();
    let a = capture(
        before,
        &block(before),
        Some(TextRange {
            from: at,
            to: at + 5,
        }),
    )
    .unwrap();
    let after =
        "new paragraphs.\n\ncode-A repeated quote continues\n\ncode-B repeated quote continues";
    let mut first = block(after);
    first.range.to = after.find('\n').unwrap();
    let mut candidates = vec![first];
    for (id, prefix) in [("a", "code-A"), ("b", "code-B")] {
        let mut b = block(after);
        b.id = id.into();
        b.range.from = after.find(prefix).unwrap();
        b.range.to = b.range.from + "code-A repeated quote continues".len();
        candidates.push(b);
    }
    assert_eq!(
        resolve(after, &candidates, &a).unwrap().from,
        after.find("quote").unwrap()
    );
    let deleted = after.replacen("quote", "other", 1);
    assert!(resolve(&deleted, &candidates, &a).is_none());
}

#[test]
fn split_next_to_a_repeated_phrase_uses_its_original_left_context() {
    let old = "site-A same sentence.\n\nsite-B same sentence.";
    let from = old.rfind("same").unwrap();
    let a = capture(old, &block(old), Some(TextRange { from, to: from + 4 })).unwrap();
    let revised = old.replacen("site-B ", "site-B\n\n", 1);
    let found = resolve(&revised, &[], &a).unwrap();
    assert_eq!(found.from, revised.rfind("same").unwrap());
}

#[test]
fn deleting_a_whole_block_does_not_select_a_duplicate_in_another() {
    let source = "site-A reports rain.\n\nsite-B reports rain.";
    let from = source.rfind("rain").unwrap();
    let a = capture(
        source,
        &block(source),
        Some(TextRange { from, to: from + 4 }),
    )
    .unwrap();
    let remaining = "site-A reports rain.";
    let mut other = block(remaining);
    other.id = "other".into();
    assert!(resolve(remaining, &[other], &a).is_none());
}
