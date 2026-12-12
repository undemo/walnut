#![allow(clippy::unwrap_used, clippy::expect_used)]
use super::*;
use leaf_core::block::BlockKind::{Caption, Environment, Equation, Heading, Paragraph};
use std::collections::BTreeMap;
fn snapshot(before: &str, from: usize, to: usize, insert: &str, cold: bool) -> String {
    let mut d = Document::open("s.tex", before.into(), &[]).unwrap();
    let ids: BTreeMap<_, _> = d
        .entries
        .iter()
        .enumerate()
        .map(|(i, e)| (e.block.id.clone(), i + 1))
        .collect();
    let mut text = before.to_owned();
    text.replace_range(from..to, insert);
    if cold {
        d = Document::open("s.tex", text, &d.entries).unwrap();
    } else {
        d.replace(TextRange { from, to }, insert).unwrap();
    }
    d.entries
        .iter()
        .map(|e| {
            format!(
                "{}={}",
                &d.source[e.block.range.from..e.block.range.to],
                ids.get(&e.block.id)
                    .map_or("new".into(), ToString::to_string)
            )
        })
        .collect::<Vec<_>>()
        .join("; ")
}
#[test]
fn identity_snapshots() {
    insta::assert_snapshot!(snapshot("Alpha\n\nBeta",0,0,"",false),@"Alpha=1; Beta=2");
    insta::assert_snapshot!(snapshot("Alpha\n\nBeta",1,3,"xx",false),@"Axxha=1; Beta=2");
    insta::assert_snapshot!(snapshot("Alpha Beta",5,6,"\n\n",false),@"Alpha=1; Beta=new");
    insta::assert_snapshot!(snapshot("A\n\nLonger",1,3," ",false),@"A Longer=2");
    insta::assert_snapshot!(snapshot("Alpha\n\nBeta",0,11,"Beta\n\nAlpha",false),@"Beta=2; Alpha=1");
    insta::assert_snapshot!(snapshot("Alpha\n\nBeta",0,7,"",false),@"Beta=2");
    insta::assert_snapshot!(snapshot("Alpha\n\nBeta",4,5,"o",true),@"Alpho=1; Beta=2");
}
#[test]
fn tree_kinds_parent_and_catalog_roundtrip() {
    let text = "\\section{A}\nWords.\n\n\\begin{figure}\n\\caption{Chart}\n\\end{figure}\n\\begin{equation}x=1\\end{equation}";
    let d = Document::open("chap/one.tex", text.into(), &[]).unwrap();
    let kinds = d.entries.iter().map(|e| e.block.kind).collect::<Vec<_>>();
    assert_eq!(kinds, [Heading, Paragraph, Environment, Caption, Equation]);
    assert!(
        d.entries[1..]
            .iter()
            .all(|e| e.block.parent.as_ref() == Some(&d.entries[0].block.id))
    );
    let tmp = tempfile::tempdir().unwrap();
    let mut c = Catalog::load(tmp.path()).unwrap();
    c.files.insert("chap/one.tex".into(), d.entries.clone());
    c.save(tmp.path()).unwrap();
    assert_eq!(
        Catalog::load(tmp.path()).unwrap().files["chap/one.tex"][2].block,
        d.entries[2].block
    );
}

#[test]
fn cold_start_disambiguates_identical_paragraphs_by_heading() {
    let a = "\\section{Alpha}\nRepeated body.";
    let b = "\\section{Beta}\nRepeated body.";
    let original = Document::open("main.tex", format!("{a}\n{b}"), &[]).unwrap();
    let reordered = Document::open("main.tex", format!("{b}\n{a}"), original.entries()).unwrap();
    assert_eq!(
        original.entries()[1].block.id,
        reordered.entries()[3].block.id
    );
    assert_eq!(
        original.entries()[3].block.id,
        reordered.entries()[1].block.id
    );
}
