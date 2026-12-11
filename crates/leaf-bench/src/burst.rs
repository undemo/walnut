use crate::{
    Check, Edit, change, compare_pages,
    driver::{Driver, Event, Frame, Page, check_preview},
    percentile,
};
use anyhow::{Context, Result, ensure};
use serde_json::json;
use std::{
    collections::BTreeMap,
    io::{BufRead, Write},
    thread,
    time::{Duration, Instant},
};

const TYPED: &str = "连续观测河岸水位记录每次变化同时核对测量仪器以便比较潮位偏差";
const INTERVAL: Duration = Duration::from_millis(80);

fn collect(
    output: &mut impl BufRead,
    first: usize,
    last: usize,
    page: usize,
) -> Result<(Frame, BTreeMap<usize, Instant>, usize)> {
    let mut delivered = BTreeMap::new();
    let mut previews: BTreeMap<usize, Vec<Page>> = BTreeMap::new();
    let mut cancelled = 0;
    for line in output.lines() {
        let line = line?;
        let received = Instant::now();
        let event: Event = serde_json::from_str(&line)?;
        match event {
            Event::Visible {
                revision,
                page: index,
                hash,
                ..
            } => {
                ensure!(
                    index == page && (first..=last).contains(&revision),
                    "unexpected burst preview"
                );
                delivered.entry(revision).or_insert(received);
                previews
                    .entry(revision)
                    .or_default()
                    .push(Page::preview(index, hash));
            }
            Event::Page {
                revision,
                page: index,
                hash,
            } => {
                previews
                    .entry(revision)
                    .or_default()
                    .push(Page::preview(index, hash));
            }
            Event::Cancelled { revision } => {
                ensure!((first..last).contains(&revision), "unexpected cancellation");
                previews.remove(&revision);
                cancelled += 1;
            }
            Event::Frame(frame) => {
                ensure!(frame.diagnostics.is_empty(), "burst diagnostics");
                for p in previews.remove(&frame.revision).unwrap_or_default() {
                    check_preview(Some(&p), &frame.pages)?;
                }
                delivered.entry(frame.revision).or_insert(received);
                if frame.revision == last {
                    return Ok((frame, delivered, cancelled));
                }
            }
        }
    }
    anyhow::bail!("driver exited during burst")
}

pub(super) fn replay(
    driver: &mut Driver,
    edit: &Edit,
    offset: usize,
    check: &Check<'_>,
) -> Result<()> {
    let page = edit.page.context("burst requires a page")?;
    let offset = offset + edit.before.len();
    let mut cursor = offset;
    let mut requests = Vec::new();
    for ch in TYPED.chars() {
        let mut msg = change(&edit.path, cursor, "", &ch.to_string());
        msg["visible"] = json!(page);
        msg["dpi"] = json!(driver.dpi);
        requests.push(msg);
        cursor += ch.len_utf8();
    }
    ensure!(requests.len() == 30, "burst must have 30 keystrokes");
    let first = driver.revision + 1;
    let last = driver.revision + requests.len();
    let (sent, (frame, delivered, cancelled)) = thread::scope(|scope| -> Result<_> {
        let input = &mut driver.input;
        let sender = scope.spawn(move || -> Result<Vec<Instant>> {
            let start = Instant::now();
            let mut sent = Vec::new();
            for (i, request) in requests.iter().enumerate() {
                let due = start + INTERVAL * u32::try_from(i)?;
                thread::sleep(due.saturating_duration_since(Instant::now()));
                sent.push(Instant::now());
                writeln!(input, "{request}")?;
                input.flush()?;
            }
            Ok(sent)
        });
        let result = collect(&mut driver.output, first, last, page)?;
        Ok((
            sender
                .join()
                .map_err(|_| anyhow::anyhow!("burst sender failed"))??,
            result,
        ))
    })?;
    driver.revision = last;
    crate::memory::sample(driver.pid(), &frame.pages)?;
    let mut latency = Vec::new();
    for (i, start) in sent.iter().enumerate() {
        let (_, published) = delivered
            .range(first + i..)
            .next()
            .context("unpublished edit")?;
        latency.push(published.duration_since(*start));
    }
    let keystroke_ms: Vec<_> = latency.iter().map(|t| t.as_secs_f64() * 1000.).collect();
    latency.sort_unstable();
    let mut text = check.original.clone();
    text.insert_str(offset, TYPED);
    let (fresh, pixels) = check.fresh(edit, &text, None)?;
    ensure!(fresh.diagnostics.is_empty(), "fresh burst compile failed");
    compare_pages(&frame.pages, &fresh.pages)?;
    ensure!(
        crate::pixel_hashes(&frame.pages)? == pixels,
        "typed pixels differ"
    );
    let restored = driver.frame(&change(&edit.path, offset, TYPED, ""), Some(page))?;
    check.verify(edit, &restored, false)?;
    println!("verify state=typed pages={} ok", frame.pages.len());
    println!("keystroke_ms={}", json!(keystroke_ms));
    println!(
        "burst_keys={} delivered={} cancelled={cancelled} send_span_ms={:.3} visible_p50_ms={:.3} visible_p95_ms={:.3}",
        sent.len(),
        delivered.len(),
        (sent[29] - sent[0]).as_secs_f64() * 1000.,
        percentile(&latency, 50).as_secs_f64() * 1000.,
        percentile(&latency, 95).as_secs_f64() * 1000.
    );
    Ok(())
}
