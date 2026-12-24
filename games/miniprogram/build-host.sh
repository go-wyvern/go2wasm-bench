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
# The SPX build script resolves the original SPX packages from the checkout
# root. Stage the complete checkout so internal packages and scratchcompat
# remain available, then replace only the Host command and ispx package below.
cp -R "$spx/." "$stage/"
rm -rf "$stage/cmd/ispx" "$stage/pkg/ispx"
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
(root / 'pkg/ispx/bridge_precompiled.go').write_text('''//go:build js && wasm && ispx_precompiled

package ispx

import (
    "errors"
    "fmt"
    "syscall/js"

    "github.com/go-wyvern/go2wasm/exec"
    spxfs "github.com/goplus/spx/v4/fs"
    "github.com/goplus/spx/v4/pkg/ispx/internal/memfs"
)

func init() {
    registerJSFunc("ispx_attach_guest", ispxAttachGuest)
}

// ispxAttachGuest installs a Guest that was instantiated by an asynchronous
// WebAssembly API such as WXWebAssembly. The Host and Guest exports are passed
// separately because the mini-program runtime does not expose syscall/js
// values to its JavaScript caller.
func ispxAttachGuest(args []js.Value) any {
    if len(args) < 2 || args[0].Type() != js.TypeObject || args[1].Type() != js.TypeObject {
        return errors.New("expected host and guest exports")
    }
    guest, err := exec.NewWebInstance(args[0], args[1])
    if err != nil {
        return fmt.Errorf("attach guest: %w", err)
    }
    var files map[string][]byte
    if len(args) > 2 && !args[2].IsUndefined() && !args[2].IsNull() {
        files, err = filesFromJS(args[2])
        if err != nil {
            _ = guest.Close()
            return fmt.Errorf("attach guest files: %w", err)
        }
    }
    stopRunAndLock()
    defer mu.Unlock()
    if builtProgram != nil {
        if err := builtProgram.Close(); err != nil {
            _ = guest.Close()
            return err
        }
    }
    if files != nil {
        fsys := memfs.FS(files)
        spxfs.RegisterSchema("", func(path string) (spxfs.Dir, error) {
            return newResourceDir(fsys, path), nil
        })
    }
    builtProgram = guest
    return nil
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
