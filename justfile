setup:
    sh spikes/live/build
    sh spikes/live2/build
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

lint:
    cargo fmt --check
    cargo clippy --locked --workspace --all-targets -- -D warnings
    pnpm install --frozen-lockfile
    pnpm exec biome ci --error-on-warnings .
    pnpm exec tsc
    node scripts/boundaries.mjs

tex-bundle:
    node scripts/tex-bundle.mjs

app: tex-bundle
    pnpm install --frozen-lockfile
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
