#!/bin/sh
# Build the replacement only. Never edit the downloaded release or Go module cache.
set -eu
here=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
out=$(cd "${1:?pass a build directory}" && pwd)
# Native lite builds read Go sources and the public scene package directly.
# They never require a scene module, an embedded file or the Go wasm linker.
mode=${2:---native}
case "$mode" in
    --native|--full)
        (
            cd "$here/.."
            export GOTOOLCHAIN=go1.26.0 GOWORK=off
            go run -tags go2wasm_wide ./native -o "$out/ispx-lite.wasm"
            sdk=$(go list -m -f '{{.Dir}}' github.com/go-wyvern/go2wasm)
            install -m 644 "$sdk/web/javascript.js" "$out/javascript.js"
            cp native/player.js "$out/native.js"
        )
        if [ "$mode" = --native ]; then exit 0; fi
        ;;
esac
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp "$here"/*.go "$here"/go.mod "$here"/go.sum "$here"/spx_bridge.go.txt "$work/"
case "$mode" in
    --legacy) cp "$out/host.wasm" "$work/host.wasm" ;;
    --full)
        # benchmark.sh selects a compiler revision via GOFLAGS=-modfile.
        # Apply it only to the compiler module, never to the SPX runner.
        mod=$(cd "$here/.." && GOTOOLCHAIN=go1.26.0 GOWORK=off go list -m -f '{{.GoMod}}')
        case "${GOFLAGS:-}" in *-modfile=*) unset GOFLAGS ;; esac
        ;;
    *) echo "usage: $0 BUILD_DIR [--native|--full|--legacy]" >&2; exit 2 ;;
esac
cd "$work"
export GOTOOLCHAIN=go1.26.0 GOOS=js GOARCH=wasm CGO_ENABLED=0 GOWORK=off
go mod download
spx=$(go list -m -f '{{.Dir}}' github.com/goplus/spx/v4)
test -n "$spx" && test -f "$spx/go.mod" || exit 1
mkdir spx
cp -R "$spx/." spx/
chmod -R u+w spx
cp "$here/spx_bridge.go.txt" spx/go2wasm_bridge.go
# The release binds monitors via reflection. Resolve guest-owned fields
# first, only in this temporary copy of the pinned module.
sed '/^func bindMonitor(g reflect.Value, /a\
    if b, ok := guestBinding(g, targetName, val, appearance); ok { return b, nil }
' "$spx/monitor.go" > spx/monitor.go
grep -q 'if b, ok := guestBinding(' spx/monitor.go
if [ "${CHECK_RUNNER:-}" = 1 ]; then
    cp "$here/spx_bridge_test.go.txt" spx/go2wasm_bridge_test.go
    (cd spx && go test -c -o ../bridge.test.wasm .)
    # wasm_exec has a small fixed buffer for arguments and environment.
    env -i PATH="$PATH" "$(go env GOROOT)/lib/wasm/go_js_wasm_exec" ./bridge.test.wasm -test.run '^TestGuest(CanBatch|BatchOrder|EdgeAt)$' -test.v
fi
go mod edit -replace github.com/goplus/spx/v4=./spx
# Historical compiler revisions lack application host support.
if [ "$mode" != --full ]; then
    go build -tags ispx_lite -trimpath -ldflags='-s -w' -o "$out/ispx.wasm" .
    exit 0
fi

# The direct host has no separate scene executable. Supply the compiler
# with type exports and a checked public interface from the lite build.
mkdir -p bench/webcompiler
cp "$mod" bench/go.mod
cp "${mod%.mod}.sum" bench/go.sum
cp -R "$here/../adapter" "$here/../native" bench/
cp "$here/../webcompiler/"*.go bench/webcompiler/
unset GOOS GOARCH
(cd bench/webcompiler && go run gen.go "$spx")
(cd bench && go run -tags go2wasm_wide ./native -runner .. -lite "$out/ispx-lite.wasm" -o "$out/ispx.wasm")
# Only the ixgo comparison worker uses the Go toolchain's JavaScript glue.
cp -f "$(go env GOROOT)/lib/wasm/wasm_exec.js" "$out/compiler_exec.js"
cp "$here"/../player/loader.js "$here"/../player/compiler.worker.js "$here"/../player/compare.js "$here"/../player/compare.worker.js "$out/"
