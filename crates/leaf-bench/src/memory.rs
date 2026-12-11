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

pub(crate) fn sample(root: u32) -> Result<()> {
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
    println!("resident_processes={live} pss_kib={pss}");
    Ok(())
}
