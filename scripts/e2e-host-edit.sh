#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
marker=out/p1/host-save-path
if [ ! -s "$marker" ]; then
    echo "请先运行 scripts/dev just e2e，等待宿主保存提示。" >&2
    exit 1
fi
file=$(cat "$marker")
case "$file" in
    out/p1/paper-??????/sections/study4.tex)
        /usr/bin/ex -u NONE -i NONE -n -s -c '1s/^/% P1-HOST-EDITOR\r/' -c wq "$file"
        head -2 "$file" >out/p1/host-edit.txt
        ;;
    *) echo "验收副本路径无效" >&2; exit 1 ;;
esac
