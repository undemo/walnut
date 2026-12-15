//! Tectonic's dependency-driven reruns produce one set of auxiliary files for Live2.
use crate::{
    CancelToken, TexError, diagnostics,
    engine::{FullBuild, PreviewFrame},
};
use leaf_core::Diagnostic;
use std::{fs, path::Path};

pub type Auxiliary = Vec<(String, Vec<u8>)>;

pub struct Convergence {
    #[cfg(unix)]
    pdf: Option<fs::File>,
    #[cfg(windows)]
    pdf: Option<Vec<u8>>,
    pub synctex: Vec<u8>,
    pub frame: PreviewFrame,
    pub auxiliary: Auxiliary,
    pub passes: usize,
    pub location: Option<tempfile::TempDir>,
    pub bibliography: Option<String>,
    pub inputs: Option<Vec<String>>,
}

impl Convergence {
    /// Read the original PDF independently of the lifetime of the build directory.
    /// # Errors
    /// Returns an error for failed builds or an unreadable file.
    #[cfg(unix)]
    pub fn read_pdf(&self) -> Result<Vec<u8>, TexError> {
        use std::os::unix::fs::FileExt;

        let pdf = self.pdf.as_ref().ok_or(TexError::PageUnavailable)?;
        let len = usize::try_from(pdf.metadata()?.len()).map_err(|_| TexError::PageUnavailable)?;
        let mut bytes = vec![0; len];
        pdf.read_exact_at(&mut bytes, 0)?;
        Ok(bytes)
    }

    /// Return the captured PDF after the temporary files have been removed.
    /// # Errors
    /// A failed compilation has no PDF.
    #[cfg(windows)]
    pub fn read_pdf(&self) -> Result<Vec<u8>, TexError> {
        self.pdf.clone().ok_or(TexError::PageUnavailable)
    }
}

fn collect(root: &Path, dir: &Path, auxiliary: &mut Auxiliary) -> Result<(), TexError> {
    for item in fs::read_dir(dir)? {
        let item = item?;
        let path = item.path();
        if item.file_type()?.is_dir() {
            collect(root, &path, auxiliary)?;
        } else if matches!(
            path.extension().and_then(|s| s.to_str()),
            Some("aux" | "bbl" | "out" | "toc" | "lof" | "lot")
        ) {
            let relative = path
                .strip_prefix(root)
                .map_err(|e| TexError::Live(e.to_string()))?;
            auxiliary.push((relative.to_string_lossy().into_owned(), fs::read(path)?));
        }
    }
    Ok(())
}

fn build_diagnostics(log: &str, root: &Path, success: bool) -> Vec<Diagnostic> {
    let last_pass = if success {
        log.rsplit_once("note: Rerunning TeX")
            .map_or(log, |(_, s)| s)
    } else {
        log
    };
    let mut diagnostics = diagnostics::parse(
        &last_pass.replace(": \nMissing character:", ": Missing character:"),
        root,
    );
    // XeTeX sometimes prints replacement characters before the intact Unicode value.
    for note in &mut diagnostics {
        if note.message.starts_with("Missing character:")
            && note.message.contains(char::REPLACEMENT_CHARACTER)
            && let Some((_, suffix)) = note.message.split_once("(U+")
            && let Some((hex, _)) = suffix.split_once(')')
            && let Some(glyph) = u32::from_str_radix(hex, 16).ok().and_then(char::from_u32)
        {
            note.message = format!("Missing character: There is no {glyph} (U+{suffix}");
        }
    }
    if !success && let Some(first) = diagnostics.iter_mut().find(|d| d.severity == "error") {
        // The terminal error can omit the missing filename printed earlier by XeTeX.
        log.clone_into(&mut first.raw);
    }
    let limit = log.contains("TeX rerun seems needed, but stopping at");
    if limit || (!success && !diagnostics.iter().any(|d| d.severity == "error")) {
        diagnostics.push(Diagnostic {
            severity: "error",
            path: "main.tex".into(),
            line: 1,
            message: if limit {
                "引用未在编译轮数上限内收敛".into()
            } else {
                log.trim().into()
            },
            raw: log.to_owned(),
        });
    }
    diagnostics
}

fn bibliography(log: &str) -> Option<String> {
    if log
        .lines()
        .any(|s| s.contains("biber was run") || s.contains("Running external tool biber"))
    {
        Some("biber".into())
    } else if log.contains("Running BibTeX") {
        Some("bibtex".into())
    } else {
        None
    }
}

impl FullBuild {
    /// Compile to stable references. Inspect PDF pixels only when providing fallback pages.
    /// # Errors
    /// Returns cancellation, I/O and rendering failures. LaTeX errors are frame diagnostics.
    pub fn converge(
        &mut self,
        revision: u32,
        fallback: bool,
        cancel: &CancelToken,
    ) -> Result<Convergence, TexError> {
        let mut aux = Vec::new();
        let mut location = None;
        let mut pdf = None;
        let mut synctex = Vec::new();
        let mut inputs = None;
        let (log, success) = match self.compile_pdf(true, cancel) {
            Ok((build, log, files)) => {
                inputs = Some(files);
                collect(build.path(), build.path(), &mut aux)?;
                #[cfg(unix)]
                let document = fs::File::open(build.path().join("main.pdf"))?;
                #[cfg(windows)]
                let document = fs::read(build.path().join("main.pdf"))?;
                pdf = Some(document);
                synctex = fs::read(build.path().join("main.synctex.gz")).unwrap_or_default();
                if fallback {
                    self.inspect_pdf(build.path(), cancel)?;
                    location = Some(build);
                }
                (log, true)
            }
            Err(TexError::Compiler(log)) => (log, false),
            Err(e) => return Err(e),
        };
        let passes = log
            .lines()
            .filter(|l| l.contains("Running TeX") || l.contains("Rerunning TeX"))
            .count();
        self.frame.revision = revision;
        self.frame.diagnostics = build_diagnostics(&log, &self.root, success);
        let mut frame = self.frame.clone();
        if !fallback {
            frame.pages.clear();
        }
        Ok(Convergence {
            pdf,
            synctex,
            frame,
            auxiliary: aux,
            passes,
            location,
            bibliography: bibliography(&log),
            inputs,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removes_transient_warnings_after_a_successful_rerun() {
        let log = "warning: main.tex:1: Undefined reference\nnote: Rerunning TeX because main.aux changed\nwarning: main.tex:3: Overfull box";
        let d = build_diagnostics(log, Path::new("."), true);
        assert_eq!(d.len(), 1);
        assert_eq!(d[0].message, "Overfull box");
    }
    #[test]
    fn reports_exhausted_reruns() {
        let d = build_diagnostics(
            "warning: TeX rerun seems needed, but stopping at 6 passes",
            Path::new("."),
            true,
        );
        assert!(d.iter().any(|v| v.severity == "error"));
    }

    fn references(body: &str, tool: &str, token: &str) -> Result<(), TexError> {
        let project = tempfile::tempdir()?;
        fs::create_dir(project.path().join("sources"))?;
        fs::write(
            project.path().join("sources/refs.bib"),
            "@book{a,title={Leaf Book},author={Jones, Joe},year={2000},publisher={Leaf}}",
        )?;
        fs::write(
            project.path().join("main.tex"),
            format!("\\documentclass{{article}}\n{body}\n"),
        )?;
        let result = FullBuild::new(project.path())?.converge(7, false, &CancelToken::default())?;
        assert_eq!(result.frame.revision, 7);
        assert!(result.frame.pages.is_empty());
        assert!(result.read_pdf()?.starts_with(b"%PDF-"));
        assert!(
            !result
                .frame
                .diagnostics
                .iter()
                .any(|d| d.severity == "error"),
            "{}",
            result
                .frame
                .diagnostics
                .iter()
                .map(|d| d.raw.as_str())
                .collect::<Vec<_>>()
                .join("\n")
        );
        assert_eq!(result.bibliography.as_deref(), Some(tool));
        assert!(result.passes >= 2);
        let bbl = result
            .auxiliary
            .iter()
            .find(|(p, _)| p == "main.bbl")
            .ok_or(TexError::PageUnavailable)?;
        assert!(String::from_utf8_lossy(&bbl.1).contains(token));
        Ok(())
    }

    #[test]
    fn keeps_auxiliary_files_of_included_chapters() -> Result<(), TexError> {
        let root = tempfile::tempdir()?;
        fs::create_dir(root.path().join("chap"))?;
        fs::write(
            root.path().join("main.tex"),
            r"\documentclass{article}\begin{document}\include{chap/sec}See section \ref{leaf}.\end{document}",
        )?;
        fs::write(
            root.path().join("chap/sec.tex"),
            r"\section{Leaf}\label{leaf}",
        )?;
        let result = FullBuild::new(root.path())?.converge(9, false, &CancelToken::default())?;
        assert!(
            result.auxiliary.iter().any(|(p, bytes)| p == "chap/sec.aux"
                && String::from_utf8_lossy(bytes).contains(r"\newlabel{leaf}")),
            "nested label missing"
        );
        Ok(())
    }

    #[test]
    fn runs_requested_bibliography_backend() -> Result<(), TexError> {
        references(
            r"\begin{document}\cite{a}\bibliographystyle{plain}\bibliography{sources/refs}\end{document}",
            "bibtex",
            "Leaf Book",
        )?;
        references(
            r"\usepackage[backend=biber]{biblatex}\addbibresource{sources/refs.bib}\begin{document}\cite{a}\printbibliography\end{document}",
            "biber",
            "Leaf Book",
        )
    }
}
