use leaf_core::Diagnostic;
use std::fmt::Write as _;
use std::{
    fs,
    path::{Path, PathBuf},
};

pub fn parse(log: &str, root: &Path) -> Vec<Diagnostic> {
    log.lines()
        .filter_map(|raw| {
            let (severity, body) = raw
                .strip_prefix("error: ")
                .map(|s| ("error", s))
                .or_else(|| raw.strip_prefix("warning: ").map(|s| ("warning", s)))?;
            #[cfg(windows)]
            let body = body.strip_prefix(r"\\?\").unwrap_or(body);
            // The drive separator is part of the filename.
            let start = if cfg!(windows) && matches!(body.as_bytes(), [_, b':', b'/' | b'\\', ..]) {
                2
            } else {
                0
            };
            let separator = start + body[start..].find(':')?;
            let file = Path::new(&body[..separator]);
            let (number, message) = body[separator + 1..].split_once(':')?;
            let line = number.parse().ok()?;
            #[cfg(windows)]
            let root_path = root.to_str()?.strip_prefix(r"\\?\").map_or(root, Path::new);
            #[cfg(unix)]
            let root_path = root;
            let relative = file.strip_prefix(root_path).unwrap_or(file);
            let path = if relative.is_relative()
                && !relative.starts_with("..")
                && root.join(relative).is_file()
            {
                relative.to_string_lossy().into_owned()
            } else {
                "main.tex".into()
            };
            let message = message.trim();
            let (path, line) = if message.starts_with("File ended while scanning") {
                runaway_location(log, root, &path, line).unwrap_or((path, line))
            } else {
                (path, line)
            };
            #[cfg(windows)]
            let path = path.replace('\\', "/");
            Some(Diagnostic {
                path,
                line,
                severity,
                message: message.into(),
                raw: raw.into(),
            })
        })
        .collect()
}

fn runaway_location(log: &str, root: &Path, path: &str, line: usize) -> Option<(String, usize)> {
    // TeX reports the caller after EOF in an included file. Its argument excerpt can
    // recover the source line when there is exactly one matching line in that file.
    let (_, tail) = log.rsplit_once("Runaway argument?")?;
    let excerpt = tail
        .trim_start()
        .lines()
        .next()?
        .split(r"\ETC.")
        .next()?
        .trim();
    if excerpt.chars().count() < 5 {
        return None;
    }
    let caller = fs::read_to_string(root.join(path)).ok()?;
    let invocation = caller.lines().nth(line.checked_sub(1)?)?.trim();
    let include = invocation
        .strip_prefix(r"\input{")
        .or_else(|| invocation.strip_prefix(r"\include{"))?
        .split_once('}')?
        .0;
    let mut file = PathBuf::from(include);
    if file.extension().is_none() {
        file.set_extension("tex");
    }
    let absolute = root.join(file).canonicalize().ok()?;
    let relative = absolute.strip_prefix(root).ok()?;
    let input = fs::read_to_string(&absolute).ok()?;
    let mut hits = input
        .lines()
        .enumerate()
        .filter(|(_, text)| text.contains(excerpt));
    let (index, _) = hits.next()?;
    hits.next()
        .is_none()
        .then(|| (relative.to_string_lossy().into_owned(), index + 1))
}

/// Normalize `XeTeX`'s error and source-line records for the shared diagnostic parser.
pub(crate) fn live(lines: &[String], root: &Path, fallback: &str) -> Vec<Diagnostic> {
    let log = lines.join("\n");
    let mut messages = String::new();
    let mut path = fallback;
    for (i, line) in lines.iter().enumerate() {
        if let Some((_, tail)) = line.rsplit_once("(./")
            && let Some((name, _)) = tail.split_once(".tex")
        {
            let candidate = &tail[..name.len() + 4];
            if root.join(candidate).is_file() {
                path = candidate;
            }
        }
        if let Some(body) = line.trim_start().strip_prefix('!') {
            let line_number = lines
                .iter()
                .skip(i + 1)
                .take_while(|s| !s.starts_with('!'))
                .find_map(|s| {
                    let digits = s
                        .trim_start()
                        .strip_prefix("l.")?
                        .split_whitespace()
                        .next()?;
                    digits.parse::<usize>().ok()
                })
                .unwrap_or(1);
            let _ = writeln!(messages, "error: {path}:{line_number}: {}", body.trim());
        }
    }
    if messages.is_empty() {
        messages = format!("error: {fallback}:1: No valid TeX page was produced.\n");
    }
    let mut diagnostics = parse(&(messages + &log), root);
    if let Some(first) = diagnostics.first_mut()
        && let Some(index) = lines
            .iter()
            .position(|line| line.trim_start().starts_with('!'))
    {
        // fontspec wraps the family name onto subsequent output lines.
        first.raw = lines[index.saturating_sub(2)..(index + 5).min(lines.len())].join("\n");
    }
    diagnostics
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn classifies_layout_messages_by_severity() {
        let log = "warning: sections/study8:27: Underfull \\hbox (badness 2302) in paragraph at lines 26--27\nwarning: main.tex:3: Overfull \\hbox\nerror: main.tex:4: Undefined control sequence";
        let items = parse(log, Path::new("."));
        assert_eq!(items.len(), 3);
        assert_eq!(items[0].severity, "warning");
        assert_eq!(items[0].line, 27);
        assert_eq!(items[1].severity, "warning");
        assert_eq!(items[2].severity, "error");
    }

    #[test]
    fn locates_unique_runaway_excerpt_in_an_include() -> Result<(), std::io::Error> {
        let root = tempfile::tempdir()?;
        fs::write(root.path().join("main.tex"), "\\input{chapter}")?;
        fs::write(
            root.path().join("chapter.tex"),
            "% heading\n\\texttt{H22cA 这里缺少括号",
        )?;
        let items = parse(
            "error: main.tex:1: File ended while scanning use of \\texttt\nRunaway argument?\n{H22cA 这里缺少括号\\ETC.",
            root.path(),
        );
        assert_eq!(items[0].path, "chapter.tex");
        assert_eq!(items[0].line, 2);
        Ok(())
    }
}
