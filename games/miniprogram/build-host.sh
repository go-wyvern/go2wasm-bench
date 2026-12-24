#!/usr/bin/env bash
set -euo pipefail
here=$(cd -- "$(dirname -- "$0")" && pwd)
out=${1:?usage: build-host.sh OUT}
spx=${GO2WASM_SPX_DIR:?set GO2WASM_SPX_DIR to a pinned go-wyvern/spx checkout}
compiler=${GO2WASM_COMPILER_DIR:?set GO2WASM_COMPILER_DIR to the go2wasm checkout}
mkdir -p "$out"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/cmd" "$stage/pkg"
cp -R "$spx/cmd/ispx" "$stage/cmd/"
cp -R "$spx/pkg/ispx" "$stage/pkg/"
python3 - "$stage" <<'PY'
from pathlib import Path
import sys
root = Path(sys.argv[1])
context = root / 'pkg/ispx/context.go'
text = context.read_text()
text = text.replace('//go:build js && wasm\n', '//go:build js && wasm && !ispx_precompiled\n', 1)
context.write_text(text)
(root / 'pkg/ispx/context_precompiled.go').write_text('''//go:build js && wasm && ispx_precompiled

package ispx

import (
\t"errors"
\t"io/fs"

\t"github.com/go-wyvern/go2wasm/exec"
)

// defaultContext binds this host to itself without carrying the XGo compiler.
// BuildFS still accepts game.wasm, while source builds fail explicitly.
func defaultContext() (*Context, error) {
\treturn exec.NewContext(nil)
}

func transpile(*Context, fs.FS) ([]byte, error) {
\treturn nil, errors.New("ispx: source builds are disabled in the precompiled host")
}
''')
(root / 'cmd/ispx/main.go').write_text('''//go:build js && wasm

package main

import (
\t"github.com/go-wyvern/go2wasm/exec"
\t"github.com/goplus/spx/v4/pkg/ispx"
)

func main() {
\tctx, err := exec.NewContext(nil)
\tif err != nil {
\t\tpanic(err)
\t}
\tif err := ispx.Init(ctx); err != nil {
\t\tpanic(err)
\t}
}
''')
PY
SPX_WEB_VERSION=${SPX_WEB_VERSION:-v4.0.4} \
  GO2WASM_COMPILER_DIR="$compiler" \
  node "$here/build-host.cjs" "$stage/cmd/ispx/build.sh" "$out"
