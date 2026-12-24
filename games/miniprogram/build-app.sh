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
cp "$artifacts/ispx.wasm.link.json" "$app/wasm/"
for required in "$app/wasm/ispx.wasm" "$app/wasm/ispx.wasm.link.json"; do
  if [[ ! -s "$required" ]]; then
    echo "missing required mini-program artifact: $required" >&2
    exit 1
  fi
done
if [[ -n "${GO2WASM_MINIPROGRAM_ASSETS_DIR:-}" ]]; then
  mkdir -p "$app/assets/games"
  shopt -s nullglob
  assets=("$GO2WASM_MINIPROGRAM_ASSETS_DIR"/*.zip)
  if ((${#assets[@]} == 0)); then
    echo "no game asset archives found in $GO2WASM_MINIPROGRAM_ASSETS_DIR" >&2
    exit 1
  fi
  for asset in "${assets[@]}"; do
    game_id=$(basename -- "$asset" .zip)
    destination="$app/assets/games/$game_id"
    mkdir -p "$destination"
    python3 "$here/extract-assets.py" "$asset" "$destination"
  done
  shopt -u nullglob
fi
mkdir -p "$app/wasm/games"
if [[ -n "${GO2WASM_MINIPROGRAM_GAMES_DIR:-}" ]]; then
  # A catalog entry points at /wasm/games/<id>.wasm. This lets a local
  # prototype package several already-compiled Guests with one shared Host.
  shopt -s nullglob
  guests=("$GO2WASM_MINIPROGRAM_GAMES_DIR"/*.wasm)
  if ((${#guests[@]} == 0)); then
    echo "no Guest wasm files found in $GO2WASM_MINIPROGRAM_GAMES_DIR" >&2
    exit 1
  fi
  for guest in "${guests[@]}"; do cp "$guest" "$app/wasm/games/$(basename -- "$guest")"; done
  shopt -u nullglob
else
  cp "$artifacts/game.wasm" "$app/wasm/game.wasm"
  guest_id=${GO2WASM_MINIPROGRAM_GAME_ID:-}
  if [[ -n "$guest_id" ]]; then cp "$artifacts/game.wasm" "$app/wasm/games/$guest_id.wasm"; fi
fi
shopt -s nullglob
guest_outputs=("$app/wasm/games/"*.wasm)
shopt -u nullglob
if [[ ! -s "$app/wasm/game.wasm" && ${#guest_outputs[@]} -eq 0 ]]; then
  echo "missing Guest wasm files in $app/wasm" >&2
  exit 1
fi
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
