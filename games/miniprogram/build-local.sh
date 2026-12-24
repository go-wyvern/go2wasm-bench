#!/usr/bin/env bash
set -euo pipefail

here=$(cd -- "$(dirname -- "$0")" && pwd)
source=${1:?usage: build-local.sh GUEST_GO_SOURCE}
out=${GO2WASM_MINIPROGRAM_BUILD_DIR:-$here/.build}

"$here/build-app.sh" "$out" "$source"
mkdir -p "$here/app/wasm" "$here/app/assets/games"
cp -R "$out/app/wasm/." "$here/app/wasm/"
if [[ -d "$out/app/assets/games" ]]; then
  cp -R "$out/app/assets/games/." "$here/app/assets/games/"
fi
printf 'Mini-program project updated in %s/app\n' "$here"
