#!/usr/bin/env bash
# The dependency replacement is scoped to these builds. The SPX runner
# module has its own go.mod and remains at the pinned release.
set -euo pipefail
compiler=$(cd "$1" && pwd)
work=$(cd "$2" && pwd)
sha=$3
cd "$(dirname "$0")"
export GOWORK=off GOTOOLCHAIN=go1.26.0
check_checkout() {
    [[ "$sha" =~ ^[a-f0-9]{40}$ ]]
    test "$(git -C "$compiler" rev-parse HEAD)" = "$sha"
    test -z "$(git -C "$compiler" status --porcelain)"
}
check_checkout
cp go.mod "$work/ci.mod"
cp go.sum "$work/ci.sum"
trap 'cp "$work/ci.mod" go.mod; cp "$work/ci.sum" go.sum' EXIT
go mod edit -replace="github.com/go-wyvern/go2wasm=$compiler"
test "$(go list -m -f '{{.Dir}}' github.com/go-wyvern/go2wasm)" = "$compiler"
go test -tags go2wasm_wide ./adapter
(cd runner && go test ./...)
mkdir "$work/payload"
out="$work/payload/build"
mkdir -p "$out"
CHECK_RUNNER=1 sh webcompiler/build.sh "$out"
CGO_ENABLED=1 go run -tags go2wasm_wide . -host "$out/ispx-lite.wasm" -xbp "$work/xbp" -out "$out" > "$work/local.json"
sh ixcompiler/build.sh "$out"
check_checkout
# Local replacements deliberately have no revision until both builds have
# been checked against the exact clean checkout supplied by Actions.
python3 - "$work" "$sha" "$(git -C "$compiler" show -s --format=%ct HEAD)" <<'PY'
import json, sys
from pathlib import Path
work = Path(sys.argv[1])
report = json.loads((work / "local.json").read_text())
if report["go2wasm"] != "local" or any(g["wasmStatus"] != "ok" for g in report["games"]):
    raise ValueError("expected a clean checkout and successful reference builds")
report.update(go2wasm=sys.argv[2], compilerCommitTime=int(sys.argv[3]))
(work / "payload/compiled.json").write_text(json.dumps(report) + "\n")
PY
