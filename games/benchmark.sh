#!/bin/sh
# Run from the benchmark repository. Keep the work directory outside the checkout.
set -eu
if [ "$#" -lt 3 ] || [ "$#" -gt 4 ]; then
    echo 'Usage: sh games/benchmark.sh XBP_DIR RELEASE_WEB_DIR NEW_WORK_DIR [COMPILER_SHA]' >&2
    exit 2
fi
xbp=$(cd "$1" && pwd)
web=$(cd "$2" && pwd)
mkdir "$3"
work=$(cd "$3" && pwd)
cd "$(dirname "$0")"
export GOWORK=off GOTOOLCHAIN=go1.26.0
python3 prepare.py "$xbp" "$work/xbp90"
cp go.mod "$work/bench.mod"
cp go.sum "$work/bench.sum"
if [ "$#" = 4 ]; then
    echo "$4" | grep -Eq '^[a-f0-9]{40}$' || { echo 'Use a full compiler SHA' >&2; exit 2; }
    go get -modfile="$work/bench.mod" "github.com/go-wyvern/go2wasm@$4"
fi
mkdir -p "$work/build"
GOFLAGS="-modfile=$work/bench.mod" sh webcompiler/build.sh "$work/build"
CGO_ENABLED=1 go run -modfile="$work/bench.mod" -tags go2wasm_wide . -host "$work/build/ispx-lite.wasm" \
    -xbp "$work/xbp90" -out "$work/build" > "$work/compiled.json"
if [ "$#" = 4 ]; then
    python3 -c 'import json, sys
if json.load(open(sys.argv[1]))["go2wasm"] != sys.argv[2]:
    raise SystemExit("compiler revision mismatch")' "$work/compiled.json" "$4"
fi
revision=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["go2wasm"])' "$work/compiled.json")
GOFLAGS="-modfile=$work/bench.mod" sh ixcompiler/build.sh "$work/build"
node browser/compile.cjs "$web" "$work/xbp90" "$work/build" "$work/browser-compile.json" "$revision"
cp -R "$web" "$work/replacement"
cp "$work/build/ispx-lite.wasm" "$work/replacement/ispx.wasm"
cp "$work/build/native.js" "$work/build/javascript.js" "$work/replacement/"
# Both engines must receive the same recording. Missing inputs stay unmeasured.
set --
if [ -n "${SPX_REPLAY_DIR:-}" ]; then
    set -- --replay-dir "$SPX_REPLAY_DIR"
fi
node browser/measure.cjs "$web" "$work/xbp90" "$work/ixgo.json" "$@"
node browser/measure.cjs "$work/replacement" "$work/xbp90" "$work/go2wasm.json" --native --guest-dir "$work/build" "$@"
python3 report.py --compile "$work/compiled.json" --browser-compile "$work/browser-compile.json" --ixgo "$work/ixgo.json" \
    --go2wasm "$work/go2wasm.json" --web "$web" --build "$work/build" --publish ../data
cd ..
python3 -B scripts/site.py
