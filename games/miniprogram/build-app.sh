#!/usr/bin/env bash
set -euo pipefail
here=$(cd -- "$(dirname -- "$0")" && pwd)
out=${1:?usage: build-app.sh OUT GUEST_GO_SOURCE}
source=${2:?usage: build-app.sh OUT GUEST_GO_SOURCE}
artifacts="$out/artifacts"
app="$out/app"
rm -rf "$out"
mkdir -p "$artifacts" "$app"
bash "$here/build-host.sh" "$artifacts"
bash "$here/build-guest.sh" "$artifacts/ispx.wasm" "$source" "$artifacts/game.wasm"
cp -R "$here/app/." "$app/"
mkdir -p "$app/wasm"
cp "$artifacts/ispx.wasm" "$app/wasm/"
cp "$artifacts/game.wasm" "$app/wasm/"
cp "$artifacts/ispx.wasm.link.json" "$app/wasm/"
node - "$GO2WASM_COMPILER_DIR/web/javascript.js" "$app/lib/go2wasm-javascript.js" <<'NODE'
const fs = require('node:fs')
const [source, target] = process.argv.slice(2)
let text = fs.readFileSync(source, 'utf8')
text = text.replace(/^export (async )?function /gm, '$1function ')
text += '\nmodule.exports = { javascriptImports, randomImports, clockImports }\n'
fs.writeFileSync(target, text)
NODE
cp "$artifacts/ispx.wasm.miniprogram.json" "$app/wasm/"
printf 'Mini-program prototype written to %s\n' "$app"
