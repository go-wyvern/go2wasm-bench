#!/bin/sh
set -eu
here=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
out=${1:?pass an existing output directory}
compiler=${GO2WASM_COMPILER_DIR:?set GO2WASM_COMPILER_DIR to the go2wasm checkout being tested}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp "$here/../go.mod" "$work/local.mod"
cp "$here/../go.sum" "$work/local.sum"
cd "$here/.."
go mod edit -modfile "$work/local.mod" -replace "github.com/go-wyvern/go2wasm=$compiler"
if [ "$#" -ge 3 ]; then
    set -- -guests "$2" -game "$3"
elif [ "$#" -ge 2 ]; then
    set -- -guests "$2"
else
    set --
fi
GO2WASM_COMPILER_DIR="$compiler" GOWORK=off GOFLAGS="-modfile=$work/local.mod" go run -tags go2wasm_wide ./native-original -runner ./runner-original -o "$out/ispx.wasm" "$@"
cp "$compiler/web/javascript.js" "$out/javascript.js"
cp "$here/player.js" "$out/native.js"
