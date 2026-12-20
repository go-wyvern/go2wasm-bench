#!/usr/bin/env bash
set -euo pipefail
work=$(cd "$1" && pwd)
web="$work/payload/web"
build="$work/payload/build"
out="$work/results"
mkdir "$out"
export SPX_MANIFEST="$work/manifest.csv"
python3 - "$work" <<'PY'
import csv, sys
from pathlib import Path
work = Path(sys.argv[1])
with open("corpus/manifest.csv", newline="") as src, (work / "manifest.csv").open("w", newline="") as dst:
    rows = csv.reader(src)
    writer = csv.writer(dst)
    writer.writerow(next(rows))
    writer.writerows(r for r in rows if r[1] == "favorite" and (work / "xbp" / (r[0] + ".xbp")).is_file())
PY
node games/browser/compile.cjs "$web" "$work/xbp" "$build" "$out/browser.json" "$2"
cp -R "$web" "$work/replacement"
cp "$build/ispx.wasm" "$work/replacement/"
node games/browser/measure.cjs "$web" "$work/xbp" "$out/ixgo.json" --auto
node games/browser/measure.cjs "$work/replacement" "$work/xbp" "$out/go2wasm.json" --auto --guest-dir "$build"
