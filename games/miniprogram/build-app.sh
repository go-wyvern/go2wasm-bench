#!/usr/bin/env bash
# Build the go2wasm mini-program shell and its CDN payload.
#
#   bash build-app.sh OUT GUEST_GO_SOURCE
#
# The mini-program is a native shell (catalog + game page) whose game page is a
# <web-view> pointing at the SPX web runner. The Godot engine and the SPX Host
# cannot run in a native page, so they are served from a CDN together with the
# runner and one project archive per game.
#
# The output directory has the shape a static origin can serve:
#
#   OUT/runner/            -> upload to <runnerBase>/
#     index.html, engine.js, game.js, fflate.js, ...   (from web/)
#     engine.wasm.br, ispx.wasm.br, engine.zip         (SPX release assets)
#     games/<gameId>.zip                               (assets + root game.wasm.br)
#   OUT/app/               -> open in WeChat Developer Tools
#
# Set SPX_RELEASE_DIR to a directory holding the SPX v4.1.0 release assets
# (engine.wasm, ispx.wasm, engine.zip). Without it the runner is built without
# those files and must be completed by hand.
set -euo pipefail

here=$(cd -- "$(dirname -- "$0")" && pwd)
out=${1:?usage: build-app.sh OUT GUEST_GO_SOURCE}
source=${2:?usage: build-app.sh OUT GUEST_GO_SOURCE}
artifacts="$out/artifacts"
app="$out/app"
runner="$out/runner"
bench_repo=$(cd -- "$here/../.." && pwd)
runner_version=${GO2WASM_RUNNER_VERSION:-$(git -C "$bench_repo" rev-parse HEAD 2>/dev/null || printf 'local')}

rm -rf "$out"
mkdir -p "$artifacts" "$app" "$runner"

# The release assets are large. engine.wasm and engine.zip must come from the
# release (they are the renderer and its Godot pack); ispx.wasm is only copied
# as a fallback, because the go2wasm Host built below replaces it.
if [[ -n "${SPX_RELEASE_DIR:-}" && -f "$SPX_RELEASE_DIR/engine.wasm" ]]; then
  cp "$SPX_RELEASE_DIR/engine.wasm" "$SPX_RELEASE_DIR/engine.zip" "$runner/"
  if [[ -f "$SPX_RELEASE_DIR/ispx.wasm" ]]; then
    cp "$SPX_RELEASE_DIR/ispx.wasm" "$runner/ispx.wasm"
  fi
else
  echo "SPX_RELEASE_DIR is not set: runner will not contain engine.wasm/ispx.wasm/engine.zip" >&2
fi

# Optional: build a Host from a pinned go-wyvern/spx checkout. The precompiled
# Host variant keeps ispx.BuildFS accepting game.wasm while removing the XGo
# compiler, so a source-only project fails instead of compiling.
#
# This replaces the release ispx.wasm. The release one is the stock goplus/spx
# Host: it compiles XGo sources and has no go2wasm runtime, so it can neither
# run a Guest compiled against our Host nor accept a game.wasm produced by
# build-guest.sh.
if [[ -n "${GO2WASM_SPX_DIR:-}" ]]; then
  bash "$here/build-host.sh" "$artifacts"
  cp "$artifacts/ispx.wasm" "$runner/ispx.wasm"
  cp "$artifacts/ispx.wasm.link.json" "$artifacts/ispx.wasm.miniprogram.json" "$runner/"
  bash "$here/build-guest.sh" "$artifacts/ispx.wasm" "$source" "$artifacts/game.wasm"
fi

# The runner page: everything under web/ except the generated game archives.
cp -R "$here/web/." "$runner/"
if [[ -n "${GO2WASM_COMPILER_DIR:-}" && -f "$GO2WASM_COMPILER_DIR/web/javascript.js" ]]; then
  cp "$GO2WASM_COMPILER_DIR/web/javascript.js" "$runner/javascript.js"
fi
rm -rf "$runner/games"
mkdir -p "$runner/games"

# One project archive per game. Each archive holds the project assets plus a
# root-level game.wasm.br, expanded by the runner before ispx.buildWasm reads it.
if [[ -n "${GO2WASM_MINIPROGRAM_ASSETS_DIR:-}" ]]; then
  shopt -s nullglob
  assets=("$GO2WASM_MINIPROGRAM_ASSETS_DIR"/*.zip)
  if ((${#assets[@]} == 0)); then
    echo "no game asset archives found in $GO2WASM_MINIPROGRAM_ASSETS_DIR" >&2
    exit 1
  fi
  for asset in "${assets[@]}"; do
    game_id=$(basename -- "$asset" .zip)
    guest="$artifacts/game.wasm"
    if [[ -n "${GO2WASM_MINIPROGRAM_GAMES_DIR:-}" && -f "$GO2WASM_MINIPROGRAM_GAMES_DIR/$game_id.wasm" ]]; then
      guest="$GO2WASM_MINIPROGRAM_GAMES_DIR/$game_id.wasm"
    elif [[ -n "${GO2WASM_MINIPROGRAM_GAMES_DIR:-}" && -f "$GO2WASM_MINIPROGRAM_GAMES_DIR/$game_id.wasm.br" ]]; then
      guest="$GO2WASM_MINIPROGRAM_GAMES_DIR/$game_id.wasm.br"
    fi
    if [[ ! -f "$guest" ]]; then
      echo "skipping $game_id: no compiled Guest wasm" >&2
      continue
    fi
    python3 "$here/build-project-archive.py" \
      --guest "$guest" --assets "$asset" --out "$runner/games/$game_id.zip"
  done
  shopt -u nullglob
fi

# WebAssembly responses are served with Content-Encoding: br. Keep raw wasm
# files out of the runner bundle so every wasm download uses Brotli.
if ! command -v brotli >/dev/null 2>&1; then
  echo "brotli is required to create .wasm.br runner assets" >&2
  exit 1
fi
for wasm in engine.wasm ispx.wasm; do
  if [[ -f "$runner/$wasm" ]]; then
    brotli -q 11 -f "$runner/$wasm" -o "$runner/$wasm.br"
    rm -f "$runner/$wasm"
  fi
done

# The native shell itself: catalog, covers and the game page.
cp -R "$here/app/." "$app/"

# Use the source commit as the cache-busting version for every runner asset.
# A caller can override this for an unpublished build with
# GO2WASM_RUNNER_VERSION.
for versioned_file in "$runner/index.html" "$app/config.js"; do
  python3 - "$versioned_file" "$runner_version" <<'PY'
from pathlib import Path
import re
import sys

path = Path(sys.argv[1])
version = sys.argv[2]
text = path.read_text()
if path.name == 'index.html':
    text = re.sub(r"(GO2WASM_RUNNER_VERSION\s*=\s*')[^']+('")", rf"\g<1>{version}\g<2>", text)
    text = re.sub(r"(\?v=)[^\"']+", rf"\g<1>{version}", text)
else:
    text = re.sub(r"(runnerVersion\s*:\s*')[^']+('")", rf"\g<1>{version}\g<2>", text)
path.write_text(text)
PY
done

printf 'Mini-program project written to %s\n' "$app"
printf 'Upload %s/ to the CDN configured by runnerBase in app/config.js\n' "$runner"
