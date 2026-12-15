set windows-shell := ["cmd.exe", "/d", "/c"]

setup:
    sh spikes/live/build
    sh crates/leaf-tex/texpresso/build
    cargo build --locked --release --workspace
    sh spikes/fullbuild/setup
    pnpm install --frozen-lockfile

bench engine fixture script *options:
    /usr/bin/python3 spikes/bench.py "{{engine}}" "{{fixture}}" "{{script}}" {{options}}

spike-watch engine fixture:
    /usr/bin/python3 spikes/watch.py "{{engine}}" "{{fixture}}"

layout:
    /usr/bin/python3 spikes/layout.py

test: tex-bundle
    cargo test --locked --workspace
    just app
    pnpm exec vitest run

js-deps:
    pnpm install --frozen-lockfile --offline || pnpm install --frozen-lockfile

lint: js-deps
    cargo fmt --check
    cargo clippy --locked --workspace --all-targets -- -D warnings
    pnpm exec biome ci --error-on-warnings .
    pnpm exec tsc
    node scripts/boundaries.mjs

tex-bundle:
    node scripts/tex-bundle.mjs

app: tex-bundle js-deps
    cargo build --locked --release -p leaf-node
    tmp=$(mktemp /build/leaf.XXXXXX) && cp /build/release/libleaf_node.so "$tmp" && mv -Tf "$tmp" /build/leaf.node
    node scripts/build-web.mjs

dev $project: app
    node packages/server/src/main.ts "$project"

native-types:
    pnpm --filter @leaf/native exec napi build ../../../build/p1-napi --cargo-cwd ../../crates/leaf-node --release --cargo-flags="--locked" --dts binding.d.ts --no-dts-header
    cp /build/p1-napi/binding.d.ts packages/native/src/binding.d.ts
    pnpm exec biome format --write packages/native/src/binding.d.ts

e2e: app
    node scripts/e2e.mjs

bench-ci profile="normal":
    cargo build --locked --release -p leaf-bench -p leaf-live
    node scripts/bench-ci.mjs "{{profile}}"

resources profile="normal" rounds="3": app
    #!/bin/sh
    set -eu
    status=0
    for i in $(seq 1 "{{rounds}}"); do
        node scripts/resources/run.mjs "{{profile}}/typing-$i" typing || status=1
    done
    project=$(mktemp -d)
    trap 'rm -rf "$project"' EXIT
    /usr/bin/python3 -c 'from pathlib import Path; from spikes.bench import long_survey; import sys; long_survey(Path(sys.argv[1]))' "$project/zh-long"
    node scripts/resources/run.mjs "{{profile}}" density "$project/zh-long" || status=1
    exit "$status"

e2e-latency profile="normal":
    sh scripts/latency/run.sh "{{profile}}"

[windows]
app-windows:
    node scripts/build-windows.mjs
