#!/usr/bin/env bash
# Build into a staging directory and sync the results back into this checkout.
#
#   bash build-local.sh GUEST_GO_SOURCE
#
# app/ is the project opened in WeChat Developer Tools: it only holds the
# native shell (catalog, covers, game page) and no wasm. Everything the runner
# needs goes to cdn/runner/, which is what gets uploaded to <runnerBase>/.
set -euo pipefail

here=$(cd -- "$(dirname -- "$0")" && pwd)
source=${1:?usage: build-local.sh GUEST_GO_SOURCE}
out=${GO2WASM_MINIPROGRAM_BUILD_DIR:-$here/.build}

"$here/build-app.sh" "$out" "$source"

# The shell is pure JS/WXML/JSON plus cover images; nothing generated lives in
# app/ any more, so the build output replaces it wholesale.
rm -rf "$here/app"
mkdir -p "$here/app"
cp -R "$out/app/." "$here/app/"

if [[ -d "$out/runner" ]]; then
  rm -rf "$here/cdn/runner"
  mkdir -p "$here/cdn"
  cp -R "$out/runner" "$here/cdn/runner"
fi

printf 'Mini-program project updated in %s/app\n' "$here"
printf 'Runner for the CDN is in %s/cdn/runner\n' "$here"
