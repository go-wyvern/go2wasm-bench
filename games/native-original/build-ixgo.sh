#!/usr/bin/env bash
# Build the pinned upstream Web host in isolation. Only the second build
# includes timing hooks. The release used for replay is never modified.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
out=$(cd "${1:?pass the existing build directory}" && pwd)/ixgo
repo=${IXGO_SPX_DIR:?set IXGO_SPX_DIR to the goplus/spx checkout}
sha=$(cat "$here/../ixgo-spx-revision")
[[ "$sha" =~ ^[a-f0-9]{40}$ ]]
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
git -C "$repo" archive "$sha" | tar -x -C "$stage"
cd "$stage"

# Match SPX Web 4.0.4, including cmd/ispx's own go.mod and stock GC settings.
unset GOFLAGS
export GOWORK=off GOTOOLCHAIN=go1.26.5
bash cmd/ispx/build.sh --base
python3 - <<'PY'
import hashlib
from pathlib import Path
digest = hashlib.sha256(Path('cmd/ispx/ispx.wasm').read_bytes()).hexdigest()
if digest != 'f754641d26c249e465500d67d48cf6b9f66e6bc810fc8b1af2d96d7e9e0a976f':
    raise SystemExit('Uninstrumented ixgo Host differs from SPX Web v4.0.4: ' + digest)
PY

# The pinned, verified source fixes the line positions of both timers.
git apply --unidiff-zero "$here/instrumentation/ixgo.patch"
bash cmd/ispx/build.sh --base
mkdir -p "$out"
cp cmd/ispx/ispx.wasm "$out/"
cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" "$out/"
echo "Built ixgo ispx.wasm from goplus/spx@$sha with $(go env GOVERSION) --base"
