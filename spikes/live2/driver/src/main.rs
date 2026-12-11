mod engine;
mod pages;
mod source;

use anyhow::{Context, Result, ensure};
use engine::{Engine, now};
use serde_json::Value;
use source::Sources;
use std::{
    env,
    io::{self, BufRead},
    path::Path,
    process::Command,
    sync::mpsc,
    thread,
};

pub(crate) enum Message {
    Request(i64, Value),
    Engine(Vec<Value>),
    Quit,
}

fn read_requests(tx: &mpsc::Sender<Result<Message>>) -> Result<()> {
    for line in io::stdin().lock().lines() {
        let line = line?;
        let stamp = now();
        let request: Value = serde_json::from_str(&line)?;
        if request["op"] == "quit" {
            break;
        }
        tx.send(Ok(Message::Request(stamp, request)))?;
    }
    tx.send(Ok(Message::Quit))?;
    Ok(())
}

fn serve(root: &Path, tmp: &Path) -> Result<()> {
    let (tx, rx) = mpsc::channel();
    let input = tx.clone();
    thread::spawn(move || {
        if let Err(e) = read_requests(&input) {
            let _ = input.send(Err(e));
        }
    });
    let mut sources = Sources::default();
    let mut engine: Option<Engine> = None;
    for msg in rx {
        match msg? {
            Message::Quit => break,
            Message::Request(stamp, mut request) => {
                let source = sources.apply(root, &mut request, engine.is_none())?;
                let dpi = request.get("dpi").map_or_else(
                    || Ok(engine.as_ref().map_or(72, |e| e.dpi)),
                    |v| v.as_u64().context("invalid dpi"),
                )?;
                ensure!(matches!(dpi, 72 | 144), "unsupported dpi");
                let visible = request.get("visible").map_or(Ok(0), |v| {
                    v.as_u64()
                        .filter(|p| *p > 0 && i32::try_from(*p).is_ok())
                        .context("invalid visible page")
                })?;
                if let Some(engine) = engine.as_mut() {
                    ensure!(engine.dpi == dpi, "dpi must be constant within a session");
                    engine.change(&request, source, visible, stamp)?;
                } else {
                    engine = Some(Engine::start(root, tmp, visible, dpi, stamp, tx.clone())?);
                }
            }
            Message::Engine(event) => engine
                .as_mut()
                .context("engine event before open")?
                .event(&event)?,
        }
    }
    Ok(())
}

fn main() -> Result<()> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    let [project, _output] = args.as_slice() else {
        anyhow::bail!("usage: leaf-live PROJECT OUTPUT");
    };
    let tmp = tempfile::tempdir()?;
    let root = tmp.path().join("paper");
    ensure!(
        Command::new("cp")
            .arg("-RL")
            .arg("--")
            .arg(project)
            .arg(&root)
            .status()?
            .success(),
        "copy project"
    );
    serve(&root, tmp.path())
}
