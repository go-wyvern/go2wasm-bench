#!/bin/sh
# Build the static compiler with the same type exports and scene host as the player.
set -eu
out=$(cd "${1:?pass the installed play directory}" && pwd)
cd "$(dirname "$0")"
export GOTOOLCHAIN=go1.26.0 GOWORK=off CGO_ENABLED=0
go mod download github.com/goplus/spx/v4
spx=$(go list -m -f '{{.Dir}}' github.com/goplus/spx/v4)
go run -tags go2wasm_wide gen.go "$spx" "$out/ispx.wasm"
GOOS=js GOARCH=wasm go build -tags go2wasm_wide -trimpath -ldflags='-s -w' -o "$out/compiler.wasm" .
cp -f "$(go env GOROOT)/lib/wasm/wasm_exec.js" "$out/compiler_exec.js"
cp ../player/compiler.worker.js ../player/compare.js ../player/compare.worker.js "$out/"
