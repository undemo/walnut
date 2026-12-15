#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
profile=${1:-normal}
case "$profile" in
    normal|lowend) ;;
    *) echo "Use normal or lowend" >&2; exit 2 ;;
esac
export COMPOSE_PROJECT_NAME=${COMPOSE_PROJECT_NAME:-leaf-p3}
base=${COMPOSE_FILE:-"$PWD/docker/compose.yaml"}
export COMPOSE_FILE="$base"
dir="out/p3/p2/latency/$profile"
mkdir -p "$dir"
docker ps --format '{{.Names}} {{.Status}}' >"$dir/preflight"
if grep -qi '^leaf' "$dir/preflight"; then
    echo "Another Leaf container is running" >&2
    exit 1
fi
scripts/dev sh -ec '
    if [ -x /texpresso/live2/build/texpresso ]; then
        sh crates/leaf-tex/texpresso/build
    else
        just setup
    fi
    just tex-fixtures
    just app
    sha256sum /build/leaf.node /texpresso/live2/build/texpresso /texpresso/live2/build/texpresso-xetex packages/server/src/services/preview.ts packages/server/src/services/rebuild.ts packages/server/src/services/inputs.ts
' >"$dir/build.log" 2>&1
scripts/dev node scripts/latency/cpus.mjs "$profile" >"$dir/cpus.log" 2>&1
grep -E "^[0-9]+(,[0-9]+)*$" "$dir/cpus.log" >"$dir/cpus"
LEAF_PREVIEW_CPUS=$(sed -n '1p' "$dir/cpus")
LEAF_BROWSER_CPUS=$(sed -n '2p' "$dir/cpus")
export LEAF_PREVIEW_CPUS LEAF_BROWSER_CPUS
rm -f "$dir/port"
COMPOSE_FILE="$base:$PWD/scripts/latency/chrome.yaml" scripts/dev sh -ec '
    cat /sys/fs/cgroup/cpuset.cpus.effective /sys/fs/cgroup/cpu.max /proc/loadavg
    exec node scripts/latency/browser-host.mjs "$1/port"
' sh "$dir" >"$dir/chrome.log" 2>&1 &
browser=$!
LEAF_CHROME_ID=
cleanup() {
    if [ -n "$LEAF_CHROME_ID" ]; then
        docker stop "$LEAF_CHROME_ID" >/dev/null || :
    else
        kill "$browser" 2>/dev/null || :
    fi
    wait "$browser" || :
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
while [ ! -s "$dir/port" ]; do
    kill -0 "$browser" || exit 1
    sleep 1
done
LEAF_CHROME_ID=$(docker ps -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME" --filter label=com.docker.compose.service=dev)
export LEAF_CHROME_ID
if [ "$profile" = lowend ]; then
    COMPOSE_FILE="$base:$PWD/docker/compose.lowend.yaml"
fi
export COMPOSE_FILE="$COMPOSE_FILE:$PWD/scripts/latency/service.yaml"
scripts/dev sh -ec '
    dir=$1
    export BROWSER_HOST=http://127.0.0.1:$(cat "$dir/port")
    cat /sys/fs/cgroup/cpuset.cpus.effective /sys/fs/cgroup/cpu.max /sys/fs/cgroup/memory.max /proc/loadavg
    for round in 1 2 3 4 5; do
        for scale in 1 2; do
            node scripts/latency/round.mjs "$2" "$scale" "$round" >"$dir/$scale-$round.log" 2>&1
        done
    done
    node scripts/latency/summary.mjs "$2"
    node scripts/e2e/p3/timings.mjs "$2"
    cat /proc/loadavg /sys/fs/cgroup/memory.events
' sh "$dir" "$profile" >"$dir/service.log" 2>&1
