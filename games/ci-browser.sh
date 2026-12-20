#!/usr/bin/env bash
set -euo pipefail
work=$(cd "$1" && pwd)
web="$work/payload/web"
build="$work/payload/build"
out="$work/results"
hz=${3:?missing replay rate}
mkdir "$out"
export SPX_MANIFEST="$work/manifest.csv"
python3 - "$work" <<'PY'
import csv, os, sys
from pathlib import Path
work = Path(sys.argv[1])
with open("corpus/manifest.csv", newline="") as src, (work / "manifest.csv").open("w", newline="") as dst:
    rows = csv.reader(src)
    writer = csv.writer(dst)
    writer.writerow(next(rows))
    games = [r for r in rows if r[1] == "favorite" and (work / "xbp" / (r[0] + ".xbp")).is_file()]
    if "SLICE" in os.environ:
        games = games[int(os.environ["SLICE"])::2]
    writer.writerows(games)
PY
if [[ "$hz" == 60 ]]; then
    node games/browser/compile.cjs "$web" "$work/xbp" "$build" "$out/browser.json" "$2"
fi
cp -R "$web" "$work/replacement"
cp "$build/ispx-lite.wasm" "$work/replacement/ispx.wasm"
cp "$build/native.js" "$build/javascript.js" "$work/replacement/"
# Start a fresh Chrome process for each engine and round. Keep paired
# replays on this runner and reverse the order in round two.
measure() {
    local player=$1 suffix=$2 runtime=$web
    local options=(--auto --hz "$hz")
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
