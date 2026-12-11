use leaf_core::Diagnostic;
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
            let mut fields = body.splitn(3, ':');
            let file = Path::new(fields.next()?);
            let line: usize = fields.next()?.parse().ok()?;
            let relative = file.strip_prefix(root).unwrap_or(file);
            let path = if relative.is_relative()
                && !relative.starts_with("..")
                && root.join(relative).is_file()
            {
                relative.to_string_lossy().into_owned()
            } else {
                "main.tex".into()
            };
            let message = fields.next()?.trim();
            let (path, line) = if message.starts_with("File ended while scanning") {
                runaway_location(log, root, &path, line).unwrap_or((path, line))
            } else {
                (path, line)
            };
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

#[cfg(test)]
mod tests {
    use super::*;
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
