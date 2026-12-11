//! Translate the historical benchmark's JSON lines to the product Live2 session.
use anyhow::{Context, Result, ensure};
use leaf_core::{FileChange, TextRange};
use leaf_tex::live::{Live, LiveEvent, LivePage};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    env,
    io::{self, BufRead},
    path::Path,
    sync::mpsc,
    thread,
    time::Duration,
};

#[derive(Deserialize)]
struct Request {
    op: String,
    #[serde(default)]
    path: String,
    #[serde(default)]
    text: String,
    #[serde(default)]
    from: usize,
    #[serde(default)]
    to: usize,
    #[serde(default)]
    visible: usize,
    dpi: Option<u16>,
    cursor: Option<usize>,
}
fn page(p: &LivePage) -> Value {
    let path = p.image();
    let fmt = path.extension().and_then(|s| s.to_str()).unwrap_or("qoi");
    json!({"index":p.page.index,"hash":p.page.hash,"image":path,"format":fmt,fmt:path})
}
fn emit(e: LiveEvent) {
    match e {
        LiveEvent::Cancelled(r) => println!("{}", json!({"event":"cancelled","revision":r})),
        LiveEvent::Fault { message, .. } => eprintln!("{message}"),
        LiveEvent::Page {
            revision,
            page: p,
            visible,
            changed,
        } => {
            let mut v = page(&p);
            v["page"] = json!(p.page.index);
            v["revision"] = json!(revision);
            for (send, event) in [(visible, "visible"), (changed, "page")] {
                if send {
                    v["event"] = json!(event);
                    println!("{v}");
                }
            }
        }
        LiveEvent::Frame {
            frame,
            pages,
            changed,
            trace,
            rasterized,
        } => {
            println!(
                "{}",
                json!({"event":"frame","revision":frame.revision,"diagnostics":frame.diagnostics,
                "pages":pages.iter().map(page).collect::<Vec<_>>(),"changed":changed,"timings":{"trace":trace,"rasterized":rasterized}})
            );
        }
    }
}
fn apply(live: &mut Live, rev: u32, r: &Request) -> Result<()> {
    match r.op.as_str() {
        "open" => live.set_source(rev, &r.path, &r.text, r.visible, r.cursor)?,
        "change" => live.submit_edit(
            rev,
            &FileChange {
                path: r.path.clone(),
                range: TextRange {
                    from: r.from,
                    to: r.to,
                },
                insert: r.text.clone(),
            },
            r.visible,
            r.cursor,
        )?,
        _ => anyhow::bail!("unknown request"),
    }
    Ok(())
}
fn serve(root: &Path, rx: &mpsc::Receiver<io::Result<String>>) -> Result<()> {
    let first: Request = serde_json::from_str(&rx.recv()??)?;
    if first.op == "quit" {
        return Ok(());
    }
    let dpi = first.dpi.unwrap_or(72);
    let mut live = Live::new(root, dpi)?;
    apply(&mut live, 1, &first)?;
    stream(&mut live, dpi, rx)
}
fn stream(live: &mut Live, dpi: u16, rx: &mpsc::Receiver<io::Result<String>>) -> Result<()> {
    let mut revision = 1;
    let mut idle = false;
    loop {
        let wait = if idle {
            Duration::from_millis(5)
        } else {
            Duration::ZERO
        };
        match rx.recv_timeout(wait) {
            Ok(message) => {
                let req: Request = serde_json::from_str(&message?)?;
                if req.op == "quit" {
                    break;
                }
                ensure!(
                    req.dpi.unwrap_or(dpi) == dpi,
                    "density changed in one session"
                );
                idle = false;
                revision += 1;
                apply(live, revision, &req)?;
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        let wait = if idle {
            Duration::ZERO
        } else {
            Duration::from_micros(500)
        };
        if let Some(event) = live.poll(wait)? {
            idle = matches!(event, LiveEvent::Frame { .. });
            emit(event);
        }
    }
    Ok(())
}
fn main() -> Result<()> {
    let root = env::args_os()
        .nth(1)
        .context("usage: leaf-live PROJECT OUTPUT")?;
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        for line in io::stdin().lock().lines() {
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    serve(Path::new(&root), &rx)
}
