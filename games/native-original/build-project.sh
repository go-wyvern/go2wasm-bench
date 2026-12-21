#!/usr/bin/env bash
# Single-game controls use the same Host, Guest entry and renderer as the suite.
set -euo pipefail
compiler=$(cd "$1" && pwd)
work=$(cd "$2" && pwd)
out=$3
id=$4
report=$5
here=$(cd "$(dirname "$0")/.." && pwd)
spx=$(cd "${GO2WASM_SPX_DIR:?set GO2WASM_SPX_DIR to the pinned SPX checkout}" && pwd)
test "$(git -C "$spx" rev-parse HEAD)" = "$(cat "$here/spx-revision")"
test -z "$(git -C "$spx" status --porcelain)"
test -z "$(git -C "$compiler" status --porcelain)"
[[ "$id" =~ ^[0-9]{1,16}$ ]]
if ! grep -q 'func (.*) CompileHostPackages(' "$compiler/compiler/compile.go"; then
    echo "The selected compiler lacks CompileHostPackages. Choose a revision supporting the original SPX Host." >&2
    exit 1
fi
mkdir -p "$out"
cd "$here"
export GOWORK=off GOTOOLCHAIN=go1.26.0 GO2WASM_COMPILER_DIR="$compiler"
export SPX_WEB_VERSION=v4.0.4 GO2WASM_RUNNER_BENCH=1
sh native-original/build.sh "$out"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp go.mod "$tmp/local.mod"
cp go.sum "$tmp/local.sum"
export GOFLAGS="-modfile=$tmp/local.mod"
go mod edit -replace="github.com/go-wyvern/go2wasm=$compiler"
go run -tags go2wasm_wide ./native-original -ci-host "$out/ispx.wasm" \
    -xbp "$work/xbp" -manifest "$work/manifest.csv" -report-dir "$out" -game "$id" > "$tmp/game.json"
test -s "$out/$id.wasm"
jq --arg sha "$(git -C "$compiler" rev-parse HEAD)" --arg spx "$(cat spx-revision)" \
   '.go2wasm=$sha | .spxSHA=$spx | .hostSHA256=.provenance.host.sha256' "$tmp/game.json" > "$report"
