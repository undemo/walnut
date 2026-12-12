#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
marker=out/p5/p2/host-save-path
if [ ! -s "$marker" ]; then
    echo "请先运行 scripts/dev just e2e，等待宿主保存提示。" >&2
    exit 1
fi
file=$(cat "$marker")
case "$file" in
    /tmp/leaf-p5-host-??????/paper-??????/sections/study4.tex)
        /usr/bin/ex -u NONE -i NONE -n -s -c '/H22cA/s/值得调整仪器/务必调整仪器/' -c wq "$file"
        sed -n '/H22cA/p' "$file" >out/p5/p2/host-edit.txt
        ;;
    *) echo "验收副本路径无效" >&2; exit 1 ;;
esac
