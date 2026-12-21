#!/bin/sh
set -eu
here=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
out=${1:?pass an existing output directory}
spx=${GO2WASM_SPX_DIR:?set GO2WASM_SPX_DIR to the pinned go-wyvern/spx checkout}
compiler=${GO2WASM_COMPILER_DIR:?set GO2WASM_COMPILER_DIR to the go2wasm checkout being tested}
if [ "${GO2WASM_RUNNER_BENCH:-}" = 1 ]; then
    # Only the benchmark build adds the compiler timing callbacks. Keep the
    # pinned SPX tree and the release bindings in the module cache untouched.
    (
        stage=$(mktemp -d)
        trap 'rm -rf "$stage"' EXIT
        mkdir -p "$stage/cmd" "$stage/pkg"
        cp -R "$spx/cmd/ispx" "$stage/cmd/"
        cp -R "$spx/pkg/ispx" "$stage/pkg/"
        cp "$here/instrumentation/timing.go" "$stage/pkg/ispx/"
        SPX_ISPX_TAGS=ispx_bench SPX_ISPX_OUT="$out" bash "$stage/cmd/ispx/build.sh" --go2wasm
    )
else
    SPX_ISPX_OUT="$out" bash "$spx/cmd/ispx/build.sh" --go2wasm
fi
if [ "$#" -ge 2 ]; then
    work=$(mktemp -d)
    trap 'rm -rf "$work"' EXIT
    cd "$here/.."
    cp go.mod "$work/local.mod"
    cp go.sum "$work/local.sum"
    go mod edit -modfile "$work/local.mod" -replace "github.com/go-wyvern/go2wasm=$compiler"
    GOWORK=off GOFLAGS="-modfile=$work/local.mod" go run -tags go2wasm_wide ./native-original \
        -host "$out/ispx.wasm" -guests "$2" -game "${3:-}"
fi
