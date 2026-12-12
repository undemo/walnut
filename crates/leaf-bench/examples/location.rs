//! Measure in-process queries against the frozen fixture maps and text PDFs.
use anyhow::{Context, Result, ensure};
use leaf_blocks::Document;
use leaf_core::{block::Block, geometry::Rect};
use leaf_synctex::Index;
use leaf_tex::{
    CancelToken,
    location::{PageText, SourceFile, select},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    env, fs,
    hint::black_box,
    path::Path,
    time::Instant,
};

#[derive(Deserialize)]
struct Manifest {
    regions: Vec<Region>,
}
#[derive(Deserialize)]
struct Region {
    id: String,
    sample: String,
    page: usize,
    rect: Rect,
}
struct File {
    path: String,
    text: String,
    blocks: Vec<Block>,
}

fn sources(root: &Path) -> Result<Vec<File>> {
    let mut paths = vec!["main.tex".to_string()];
    for child in fs::read_dir(root.join("sections"))? {
        let name = child?.file_name();
        if name.to_string_lossy().ends_with(".tex") {
            paths.push(format!("sections/{}", name.to_string_lossy()));
        }
    }
    paths
        .into_iter()
        .map(|path| {
            let text = fs::read_to_string(root.join(&path))?;
            let doc = Document::open(&path, text.clone(), &[])?;
            let blocks = doc.entries().iter().map(|e| e.block.clone()).collect();
            Ok(File { path, text, blocks })
        })
        .collect()
}

fn samples<T>(count: usize, mut query: impl FnMut() -> Result<T>) -> Result<Value> {
    for _ in 0..3 {
        black_box(query()?);
    }
    let mut ns = Vec::new();
    for _ in 0..count {
        let start = Instant::now();
        black_box(query()?);
        ns.push(start.elapsed().as_nanos());
    }
    ns.sort_unstable();
    Ok(json!({"n":count,"p50_ns":ns[count.div_ceil(2)-1],"p95_ns":ns[(count*95).div_ceil(100)-1]}))
}

fn main() -> Result<()> {
    let args: Vec<_> = env::args().collect();
    let [_, fixture, capture] = args.as_slice() else {
        anyhow::bail!("usage: location FIXTURE CAPTURE_DIRECTORY")
    };
    let root = Path::new(fixture);
    let sample = root.file_name().context("fixture")?.to_string_lossy();
    let files = sources(root)?;
    let refs: Vec<_> = files
        .iter()
        .map(|f| SourceFile {
            path: &f.path,
            text: &f.text,
            blocks: &f.blocks,
        })
        .collect();
    let paths: BTreeSet<_> = files.iter().map(|f| f.path.clone()).collect();
    let capture = Path::new(capture);
    let index = Index::read(
        &fs::read(capture.join("from-live.synctex"))?,
        capture,
        &paths,
    )?;
    report(&sample, &index, capture, &refs)
}
fn report(sample: &str, index: &Index, capture: &Path, refs: &[SourceFile]) -> Result<()> {
    let manifest: Manifest =
        serde_json::from_str(include_str!("../../../scripts/e2e/p3/regions.json"))?;
    let regions: Vec<_> = manifest
        .regions
        .iter()
        .filter(|r| r.sample == sample)
        .collect();
    let pdf = capture.join("from-live.pdf");
    let token = CancelToken::default();
    let mut pages = BTreeMap::new();
    for r in &regions {
        if let std::collections::btree_map::Entry::Vacant(e) = pages.entry(r.page) {
            e.insert(PageText::load(&pdf, r.page, &token)?);
        }
    }
    let mut output = Vec::new();
    for r in &regions {
        let selected = select(index, r.page, &pages[&r.page], r.rect, refs);
        let values:Vec<_>=selected.iter().map(|s|json!({"anchor":s.anchor,"range":s.range,"kind":s.kind,"confidence":s.confidence})).collect();
        output.push(json!({"id":r.id,"selected":values}));
    }
    let timings = timings(
        index,
        &pdf,
        &pages,
        &regions,
        refs,
        &token,
        sample == "zh-thesis",
    )?;
    println!(
        "{}",
        serde_json::to_string_pretty(
            &json!({"fixture":sample,"metrics":timings,"regions":output})
        )?
    );
    Ok(())
}

fn timings(
    index: &Index,
    pdf: &Path,
    pages: &BTreeMap<usize, PageText>,
    regions: &[&Region],
    files: &[SourceFile],
    token: &CancelToken,
    chinese: bool,
) -> Result<Value> {
    let (path, line, page, x, y) = if chinese {
        ("sections/study4.tex", 28, 10, 245., 660.)
    } else {
        ("sections/study1.tex", 19, 1, 80., 690.)
    };
    ensure!(
        index
            .backward(page, x, y)
            .is_some_and(|s| s.line == line && s.path == path)
    );
    let forward = samples(2000, || Ok(index.forward(black_box(path), black_box(line))))?;
    let backward = samples(2000, || {
        Ok(index.backward(page, black_box(x), black_box(y)))
    })?;
    let mut i = 0;
    let rectangles = samples(regions.len() * 10, || {
        let r = regions[i % regions.len()];
        i += 1;
        Ok(select(index, r.page, &pages[&r.page], r.rect, files))
    })?;
    let cold = samples(regions.len() * 2, || {
        let r = regions[i % regions.len()];
        i += 1;
        let page = PageText::load(pdf, r.page, token)?;
        Ok(select(index, r.page, &page, r.rect, files))
    })?;
    Ok(
        json!({"forward":forward,"backward":backward,"selection_warm":rectangles,"selection_with_page_read":cold}),
    )
}
