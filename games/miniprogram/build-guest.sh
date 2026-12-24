#!/usr/bin/env bash
set -euo pipefail
host=${1:?usage: build-guest.sh HOST_WASM GO_SOURCE OUT_WASM}
source=${2:?usage: build-guest.sh HOST_WASM GO_SOURCE OUT_WASM}
out=${3:?usage: build-guest.sh HOST_WASM GO_SOURCE OUT_WASM}
compiler=${GO2WASM_COMPILER_DIR:?set GO2WASM_COMPILER_DIR to the go2wasm checkout}
mkdir -p "$(dirname -- "$out")"
(
  cd "$compiler"
  CGO_ENABLED=0 go run -tags go2wasm_wide ./cmd/go2wasm build \
    -buildmode=guest -host "$host" -o "$out" "$source"
)
