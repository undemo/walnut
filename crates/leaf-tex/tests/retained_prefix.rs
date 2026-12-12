//! A revision can use the pre-edit pages kept by the interactive checkpoint.
use leaf_core::{FileChange, TextRange};
use leaf_tex::{CancelToken, live::Live};
use std::{
    collections::BTreeSet,
    error::Error,
    fs,
    path::Path,
    time::{Duration, Instant},
};

#[test]
fn edit_on_ten_keeps_page_three_queryable() -> Result<(), Box<dyn Error>> {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/zh-thesis");
    let source_file = "sections/study4.tex";
    let source = fs::read_to_string(fixture.join(source_file))?;
    let start = source.find("H22cA").ok_or("missing marker")?;
    let insert = start + source[start..].find("值得").ok_or("missing edit")?;
    let mut session = Live::new(&fixture, 72)?;
    session.set_source(1, source_file, &source, 10, Some(start))?;
    let token = CancelToken::default();
    let frame = session.finish(&token, &mut |_| {})?;
    let hash = &frame.pages[2].hash;
    let edit = FileChange {
        path: source_file.into(),
        range: TextRange {
            from: insert,
            to: insert,
        },
        insert: "仍然".into(),
    };
    session.submit_edit(2, &edit, 10, Some(insert))?;
    let files = BTreeSet::from(["sections/study1.tex".to_string(), source_file.into()]);
    query(&mut session, hash, &files, &token)
}
fn query(
    session: &mut Live,
    hash: &str,
    files: &BTreeSet<String>,
    token: &CancelToken,
) -> Result<(), Box<dyn Error>> {
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(4) {
        session.poll(Duration::from_millis(1))?;
        if let Some(request) = session.location_map(2, Some((3, hash)), true)?
            && let Some((map, _)) =
                request.verified_index(files, token, start + Duration::from_secs(4), None)?
        {
            let hits = map.forward("sections/study1.tex", 36);
            let h = hits
                .iter()
                .find(|h| h.page == 3 && h.rect.width > 100.)
                .ok_or("missing paragraph")?;
            let point = map
                .backward(3, 245., h.rect.y + h.rect.height / 2.)
                .ok_or("missing reverse hit")?;
            assert_eq!(
                (point.path.as_str(), point.line),
                ("sections/study1.tex", 36)
            );
            return Ok(());
        }
    }
    Err("page three never acquired a current map".into())
}
