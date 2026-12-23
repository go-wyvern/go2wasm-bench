#!/usr/bin/env bash
# Assemble the exact downloaded build for either preview or replay validation.
set -euo pipefail
work=$1
compiler=$2
player=$3
build="$work/payload/build"
export SPX_CI_MANIFEST="$work/published.csv"
python3 -B scripts/ci_games.py "$SPX_CI_MANIFEST" --published public/api/games.json
ids=()
while read -r id; do ids+=("$id"); done < <(jq -r '.games[].id' public/api/games.json)
python3 -B games/static.py "$work/payload/web" "$work/xbp" "$build" "$player" "${ids[@]}"
python3 -B games/static.py --install-player "$player" "$compiler" "$build"
cmp "$build/ixgo/ispx.wasm" "$player/ixgo/ispx.wasm"
cmp "$build/ixgo/wasm_exec.js" "$player/ixgo/wasm_exec.js"
python3 -B games/sources.py install "$work/assets/scripts.zip" "$player"
