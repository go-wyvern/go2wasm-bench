#!/usr/bin/env bash
set -euo pipefail
work=$(cd "$1" && pwd)
web="$work/payload/web"
build="$work/payload/build"
out="$work/results"
mkdir "$out"
export SPX_MANIFEST="$work/manifest.csv"
test -s "$SPX_MANIFEST"
node games/browser/compile.cjs "$web" "$work/xbp" "$build" "$out/browser.json" "$2"
cp -R "$web" "$work/replacement"
cp "$build/ispx.wasm" "$work/replacement/ispx.wasm"
cp "$build/native.js" "$build/javascript.js" "$work/replacement/"
# Start a fresh Chrome process for each engine and round. Keep paired
# replays on this runner and reverse the order in round two.
measure() {
    local player=$1 suffix=$2 runtime=$web
    local options=(--auto --hz 60)
    if [[ "$player" == go2wasm ]]; then
        runtime="$work/replacement"
        options+=(--native --guest-dir "$build")
    fi
    node games/browser/measure.cjs "$runtime" "$work/xbp" "$out/$player$suffix.json" "${options[@]}"
}

measure ixgo ""
measure go2wasm ""
measure go2wasm -2
measure ixgo -2
measure ixgo -3
measure go2wasm -3
