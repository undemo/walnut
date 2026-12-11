use crate::driver::Page;
use anyhow::{Context, Result};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
};

fn read_live(path: &str) -> io::Result<Option<String>> {
    match fs::read_to_string(path) {
        Ok(data) => Ok(Some(data)),
        Err(error) if matches!(error.raw_os_error(), Some(2 | 3)) => Ok(None),
        Err(error) => Err(error),
    }
}

fn members(root: u32) -> Result<BTreeSet<u32>> {
    let mut procs = BTreeMap::new();
    for entry in fs::read_dir("/proc")? {
        let name = entry?.file_name();
        let Some(pid) = name.to_str().and_then(|s| s.parse::<u32>().ok()) else {
            continue;
        };
        let Some(stat) = read_live(&format!("/proc/{pid}/stat"))? else {
            continue;
        };
        let mut fields = stat
            .rsplit_once(") ")
            .context("invalid process stat")?
            .1
            .split_whitespace();
        if fields.next() == Some("Z") {
            continue;
        }
        let parent = fields.next().context("parent")?.parse::<u32>()?;
        let group = fields.next().context("process group")?.parse::<u32>()?;
        procs.insert(pid, (parent, group));
    }
    let mut members = BTreeSet::from([root]);
    let mut groups = BTreeSet::new();
    loop {
        let before = members.len();
        for (&pid, &(parent, group)) in &procs {
            if members.contains(&parent) || groups.contains(&group) {
                members.insert(pid);
                if pid == group {
                    groups.insert(group);
                }
            }
        }
        if members.len() == before {
            break;
        }
    }
    Ok(members)
}

fn field(text: &str, name: &str) -> u64 {
    text.lines()
        .find_map(|line| line.strip_prefix(name))
        .and_then(|v| v.split_whitespace().next()?.parse().ok())
        .unwrap_or_default()
}

fn totals(root: u32) -> Result<(u64, usize)> {
    let members = members(root)?;
    let mut pss = 0_u64;
    let mut live = 0;
    for pid in members {
        let Some(rollup) = read_live(&format!("/proc/{pid}/smaps_rollup"))? else {
            continue;
        };
        let kib: u64 = rollup
            .lines()
            .find_map(|s| s.strip_prefix("Pss:"))
            .and_then(|s| s.split_whitespace().next())
            .context("Pss missing")?
            .parse()?;
        pss += kib;
        live += 1;
    }
    Ok((pss, live))
}

pub(crate) fn sample(root: u32, pages: &[Page]) -> Result<()> {
    let (pss, live) = totals(root)?;
    let mut shared_bytes = 0;
    let shared: BTreeSet<_> = pages.iter().filter_map(|p| p.image.as_ref()).collect();
    for image in shared {
        if std::path::Path::new(image).starts_with("/dev/shm") {
            shared_bytes += fs::metadata(image)?.len();
        }
    }
    println!("resident_processes={live} pss_kib={pss} published_shm_bytes={shared_bytes}");
    Ok(())
}

fn region(name: &str, engine: bool) -> &'static str {
    if name.contains("/fonts/") {
        "font_data"
    } else if name == "[heap]" || name.is_empty() || name.starts_with("[anon:") {
        if engine {
            "xetex_other_heap"
        } else {
            "other_heap"
        }
    } else {
        "other_mappings"
    }
}

fn detailed(root: u32, phase: &str) -> Result<()> {
    use serde_json::json;
    let mut regions = BTreeMap::<&str, u64>::new();
    let mut roles = BTreeMap::<&str, (usize, u64, u64)>::new();
    let mut snapshots = Vec::new();
    for pid in members(root)? {
        let Some(comm) = read_live(&format!("/proc/{pid}/comm"))? else {
            continue;
        };
        let Some(rollup) = read_live(&format!("/proc/{pid}/smaps_rollup"))? else {
            continue;
        };
        let engine = comm.trim() == "texpresso-xetex";
        let role = if engine {
            "xetex"
        } else if comm.trim() == "texpresso" {
            "frontend"
        } else {
            "driver_helpers"
        };
        let private = field(&rollup, "Private_Clean:") + field(&rollup, "Private_Dirty:");
        let pss = field(&rollup, "Pss:");
        let row = roles.entry(role).or_default();
        row.0 += 1;
        row.1 += private;
        row.2 += pss.saturating_sub(private);
        if engine {
            snapshots.push(private);
        }
        let Some(smaps) = read_live(&format!("/proc/{pid}/smaps"))? else {
            continue;
        };
        let mut current = "other_mappings";
        let mut mapping_pss = 0;
        for line in smaps.lines() {
            if let Some(value) = line.strip_prefix("Pss:") {
                mapping_pss = value
                    .split_whitespace()
                    .next()
                    .context("mapping PSS")?
                    .parse::<u64>()?;
            } else if let Some(flags) = line.strip_prefix("VmFlags:") {
                let has = |flag| flags.split_whitespace().any(|f| f == flag);
                if has("dd") && matches!(current, "other_heap" | "xetex_other_heap") {
                    current = if has("sr") {
                        "font_data"
                    } else if has("rr") && engine {
                        "tex_arrays"
                    } else if has("rr") {
                        "page_pixels"
                    } else {
                        "image_data"
                    };
                }
                *regions.entry(current).or_default() += mapping_pss;
            } else if line
                .split_whitespace()
                .next()
                .is_some_and(|s| s.contains('-'))
            {
                current = region(line.split_whitespace().nth(5).unwrap_or_default(), engine);
            }
        }
    }
    snapshots.sort_unstable();
    println!(
        "memory_detail={}",
        json!({"phase":phase,"roles_count_private_shared_kib":roles,
            "regions_pss_kib":regions,"xetex_private_kib":snapshots})
    );
    Ok(())
}

pub(crate) fn measure<T>(root: u32, phase: &str, action: impl FnOnce() -> Result<T>) -> Result<T> {
    use std::{sync::mpsc, thread, time::Duration};
    let (tx, rx) = mpsc::channel::<()>();
    let monitor = thread::spawn(move || -> Result<(u64, u64)> {
        let mut peak = 0;
        let mut samples = 0;
        loop {
            peak = peak.max(totals(root)?.0);
            samples += 1;
            if rx.recv_timeout(Duration::from_millis(40)) != Err(mpsc::RecvTimeoutError::Timeout) {
                break;
            }
        }
        Ok((peak, samples))
    });
    let result = action();
    drop(tx);
    let (peak, samples) = monitor
        .join()
        .map_err(|_| anyhow::anyhow!("PSS sampler stopped"))??;
    let (steady, processes) = totals(root)?;
    println!(
        "memory_phase={phase} sampled_peak_kib={} steady_kib={steady} processes={processes} samples={samples}",
        peak.max(steady)
    );
    detailed(root, phase)?;
    result
}
