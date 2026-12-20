#!/bin/sh
# Run Go's upstream fixtures with go2wasm. No upstream files go in this repo.
set -eu
bench=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
compiler=$(cd "${1:?usage: test-go.sh COMPILER [all|run|examples|examples-extra|audit]}" && pwd)
out=${GO2WASM_REPORT_DIR:-$bench/out}
mkdir -p "$out"
GO2WASM_REPORT_DIR=$(cd "$out" && pwd)
export GO2WASM_REPORT_DIR GOTOOLCHAIN=go1.26.0 CGO_ENABLED=0 GOWORK=off
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# Compile against this exact SDK and its internal importer without editing the checkout.
cp -R "$compiler"/go.mod "$compiler"/go.sum "$compiler"/internal "$compiler"/event "$tmp/"
# Older revisions predate the separate compile-only SDK.
if [ -d "$compiler/compiler" ]; then
    cp -R "$compiler/compiler" "$tmp/"
fi
for f in "$compiler"/*.go; do
    case "$f" in *_test.go) continue;; esac
    cp "$f" "$tmp/"
done
cp -R "$bench"/suite "$tmp/"
cd "$tmp"
export GO2WASM_EXAMPLES=1
case "${2:-all}" in
    all) pattern='^TestUpstream(Recipe|Run|Examples)$' ;;
    run) pattern='^TestUpstream(Recipe|Run)$' ;;
    examples) pattern='^TestUpstreamExamples$' ;;
    examples-extra) pattern='^TestUpstreamExamples$'; GO2WASM_EXAMPLES=extra ;;
    audit) go run ./suite/audit.go; exit 0 ;;
    *) echo "unknown suite: $2" >&2; exit 2 ;;
esac
# The go command's downloaded toolchain can omit the top-level test directory.
# Use an explicit local copy if supplied, otherwise verify the release first.
if [ "$pattern" != '^TestUpstreamExamples$' ] && [ -z "${GO2WASM_GO_TEST:-}" ]; then
    archive=$tmp/go1.26.0.src.tar.gz
    curl -fsSL --retry 3 https://go.dev/dl/go1.26.0.src.tar.gz -o "$archive"
    digest=c9132a8a1f6bd2aa4aad1d74b8231d95274950483a4950657ee6c56e6e817790
    if command -v sha256sum >/dev/null 2>&1; then
        printf '%s  %s\n' "$digest" "$archive" | sha256sum -c -
    else
        printf '%s  %s\n' "$digest" "$archive" | shasum -a 256 -c -
    fi
    tar -xzf "$archive" -C "$tmp" go/VERSION go/test
    export GO2WASM_GO_TEST="$tmp/go/test"
fi

go test -count=1 -v -timeout=60m -run "$pattern" ./suite
