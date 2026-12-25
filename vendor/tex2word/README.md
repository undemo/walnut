# tex2word

Rust libraries from the walnut fork of [rstex2word 2.4.0](https://github.com/yfyang86/rstex2word/tree/a99e34b), MIT. See LICENSE.

The fork derives styles from LaTeX class and preamble, preserves table rules and subfigures, and uses upright digits in OMML. Walnut supplies project file access and picture rendering. The CLI, Python tools and golden comparisons are excluded.

Run the library tests with `cargo test --locked --workspace --manifest-path vendor/tex2word/Cargo.toml`.
