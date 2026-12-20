#!/bin/sh
# Build the replacement only. Never edit the downloaded release or Go module cache.
set -eu
here=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
out=$(cd "${1:?pass directory containing host.wasm}" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp "$here"/*.go "$here"/go.mod "$here"/go.sum "$work/"
cp "$out/host.wasm" "$work/host.wasm"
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
go mod edit -replace github.com/goplus/spx/v4=./spx
go build -trimpath -ldflags='-s -w' -o "$out/ispx.wasm" .
