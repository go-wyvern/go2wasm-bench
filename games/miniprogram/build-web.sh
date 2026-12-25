#!/usr/bin/env bash
# Build the project archives that the SPX web runner loads from the CDN.
#
# The runner expects one archive per game. Each archive holds the project
# assets plus a root-level Brotli-compressed game.wasm.br, which is expanded
# by the runner before ispx.buildWasm looks
# for. Because the guest is precompiled, the Host never invokes the XGo
# compiler.
#
#   bash games/miniprogram/build-web.sh
#
# Environment:
#   GO2WASM_MINIPROGRAM_GAMES_DIR  directory of compiled Guest wasm files
#   GO2WASM_MINIPROGRAM_ASSETS_DIR directory of game asset archives
#   GO2WASM_MINIPROGRAM_WEB_DIR    output directory for the project archives
#                                  (default: <repo>/games/miniprogram/cdn/games)
set -euo pipefail

here=$(cd -- "$(dirname -- "$0")" && pwd)
repo=$(cd -- "$here/../.." && pwd)
games=${GO2WASM_MINIPROGRAM_GAMES_DIR:-$repo/.build/games}
assets=${GO2WASM_MINIPROGRAM_ASSETS_DIR:-/tmp/go2wasm-game-assets}
out=${GO2WASM_MINIPROGRAM_WEB_DIR:-$here/cdn/games}

shopt -s nullglob
guests=("$games"/*.wasm "$games"/*.wasm.br)
archives=("$assets"/*.zip)
shopt -u nullglob
if ((${#guests[@]} == 0)); then
  echo "no Guest wasm files found in $games" >&2
  exit 1
fi
if ((${#archives[@]} == 0)); then
  echo "no game asset archives found in $assets" >&2
  exit 1
fi

mkdir -p "$out"
for archive in "${archives[@]}"; do
  game_id=$(basename -- "$archive" .zip)
  guest="$games/$game_id.wasm"
  if [[ ! -f "$guest" && -f "$games/$game_id.wasm.br" ]]; then
    guest="$games/$game_id.wasm.br"
  fi
  if [[ ! -f "$guest" ]]; then
    echo "skipping $game_id: no compiled Guest at $guest" >&2
    continue
  fi
  python3 "$here/build-project-archive.py" \
    --guest "$guest" --assets "$archive" --out "$out/$game_id.zip"
done
printf 'Project archives written to %s\n' "$out"
