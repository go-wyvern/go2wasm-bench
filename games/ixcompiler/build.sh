#!/bin/sh
set -eu
out=$(cd "${1:?pass the output directory}" && pwd)
cd "$(dirname "$0")"
export GOTOOLCHAIN=go1.26.0 GOWORK=off CGO_ENABLED=0 GOOS=js GOARCH=wasm
go build -trimpath -ldflags='-s -w' -o "$out/ixcompiler.wasm" .
