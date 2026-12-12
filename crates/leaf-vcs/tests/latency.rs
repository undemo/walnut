//! Run with cargo test --release -p leaf-vcs --test latency -- --ignored --nocapture.
use leaf_blocks::library::Library;
use leaf_vcs::{History, Overlay, Revision::Commit, Source, ignore_update};
use std::{error::Error, fs, path::Path, time::Instant};
type Result<T> = std::result::Result<T, Box<dyn Error>>;
const FILE: &str = "sections/study4.tex";

fn prepare(root: &Path) -> Result<Library> {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/zh-thesis");
    let mut index = Library::open(root)?;
    let mut paths = vec![];
    for dir in ["", "sections", "figures"] {
        fs::create_dir_all(root.join(dir))?;
        for item in fs::read_dir(fixture.join(dir))? {
            let item = item?;
            if !item.file_type()?.is_file() {
                continue;
            }
            let path = Path::new(dir).join(item.file_name());
            fs::copy(item.path(), root.join(&path))?;
            if path.extension().is_some_and(|e| e == "tex") {
                let name = path.to_str().ok_or("invalid path")?;
                index.update(name, &fs::read_to_string(item.path())?)?;
                paths.push(name.to_owned());
            }
        }
    }
    index.save(&paths)?;
    fs::write(
        root.join(".gitignore"),
        ignore_update("").ok_or("no ignore rules")?,
    )?;
    Ok(index)
}

fn sample(h: &History, previous: gix::ObjectId) -> Result<(gix::ObjectId, [u128; 3])> {
    let start = Instant::now();
    let view = h.capture(h.scan()?, Overlay::default())?;
    let snapshot = h.snapshot(&view, Source::Idle)?;
    let write = start.elapsed();
    assert!(snapshot.created);
    let id = snapshot.entry.id;
    let start = Instant::now();
    let list = h.list(None, None, 30)?;
    let read = start.elapsed();
    assert_eq!(list.entries[0].id, id);
    let start = Instant::now();
    let diff = h.diff(Commit(previous), Commit(id), None)?;
    let compare = start.elapsed();
    assert_eq!(diff.iter().map(|d| d.blocks.len()).sum::<usize>(), 1);
    Ok((
        id,
        [write.as_micros(), read.as_micros(), compare.as_micros()],
    ))
}

#[test]
#[ignore = "requires an exclusive timing window"]
fn latency() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    let mut index = prepare(root)?;
    let h = History::init(root)?;
    let initial = h.capture(h.scan()?, Overlay::default())?;
    let baseline = h.milestone(&initial, "初稿")?;
    let mut previous = baseline.id;
    let original = fs::read_to_string(root.join(FILE))?;
    println!(
        "catalogBytes={}",
        root.join(".leaf/blocks.json").metadata()?.len()
    );
    let mut samples = [vec![], vec![], vec![]];
    for i in 1..=50 {
        let edit = original.replace("保留方向未决的标记", &format!("保留第{i}次方向未决的标记"));
        fs::write(root.join(FILE), &edit)?;
        index.update(FILE, &edit)?;
        index.save(&[FILE.to_owned()])?;
        let (id, times) = sample(&h, previous)?;
        previous = id;
        if i > 30 {
            println!("round={},us={times:?}", i - 30);
            for (values, time) in samples.iter_mut().zip(times) {
                values.push(time);
            }
        }
    }
    for (operation, mut values) in ["snapshot", "list", "diff"].into_iter().zip(samples) {
        values.sort_unstable();
        println!("{operation} p50={}us p95={}us", values[9], values[18]);
    }
    Ok(())
}

#[test]
#[ignore = "requires an exclusive timing window"]
fn long_timeline() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let h = History::init(dir.path())?;
    let mut ids = vec![];
    for i in 0..2000 {
        fs::write(dir.path().join("main.tex"), format!("revision {i}"))?;
        let view = h.capture(h.scan()?, Overlay::default())?;
        ids.push(h.snapshot(&view, Source::Idle)?.entry.id);
    }
    let mut cursor = None;
    for _ in 0..66 {
        cursor = h.list(None, cursor.as_deref(), 30)?.next;
    }
    let cursor = cursor.ok_or("missing page")?;
    let mut samples = [vec![], vec![], vec![]];
    for _ in 0..20 {
        let start = Instant::now();
        assert_eq!(h.list(None, None, 30)?.entries.len(), 30);
        samples[0].push(start.elapsed().as_micros());
        let start = Instant::now();
        assert_eq!(h.list(None, Some(&cursor), 30)?.entries.len(), 20);
        samples[1].push(start.elapsed().as_micros());
        let start = Instant::now();
        assert_eq!(h.diff(Commit(ids[0]), Commit(ids[1999]), None)?.len(), 1);
        samples[2].push(start.elapsed().as_micros());
    }
    for (label, mut row) in ["first", "last", "diff"].into_iter().zip(samples) {
        println!("{label} us={row:?}");
        row.sort_unstable();
        println!("{label} p50={}us p95={}us", row[9], row[18]);
    }
    Ok(())
}

#[test]
#[ignore = "requires an exclusive timing window"]
fn images() -> Result<()> {
    use std::io::{Read, Write};
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    let _index = prepare(root)?;
    for i in 0..2 {
        let mut image = fs::File::create(root.join(format!("figures/{i}.ppm")))?;
        image.write_all(b"P6\n4096 3413\n255\n")?;
        std::io::copy(
            &mut fs::File::open("/dev/urandom")?.take(4096 * 3413 * 3),
            &mut image,
        )?;
    }
    let h = History::init(root)?;
    for i in 0..5 {
        fs::write(root.join("extra.txt"), i.to_string())?;
        let start = Instant::now();
        let view = h.capture(h.scan()?, Overlay::default())?;
        assert!(h.snapshot(&view, Source::Idle)?.created);
        println!("images snapshot {i}: {}us", start.elapsed().as_micros());
    }
    Ok(())
}
