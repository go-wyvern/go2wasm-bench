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
node games/browser/measure.cjs "$web" "$work/xbp" "$out/ixgo.json" --auto --hz "$hz"
node games/browser/measure.cjs "$work/replacement" "$work/xbp" "$out/go2wasm.json" --auto --hz "$hz" --native --guest-dir "$build"
