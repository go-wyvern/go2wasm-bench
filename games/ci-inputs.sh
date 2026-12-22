#!/usr/bin/env bash
set -euo pipefail
work=$1
shift
mkdir -p "$work/assets"
# Manual diagnostic workflows may request arbitrary unreviewed fixtures.
# Automatic CI and Pages always resolve reviews before downloading assets.
scope=()
if [[ ${1:-} == --reviewed ]]; then
    shift
    selection=$(python3 -B scripts/ci_games.py "$work/manifest.csv" "$@")
    if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
        echo "parts=$selection" >> "$GITHUB_OUTPUT"
    fi
    scope=(--manifest "$work/manifest.csv")
    set --
    while read -r part; do
        set -- "$@" "$part"
    done < <(jq -r '.[]' <<< "$selection")
    test "$#" -gt 0
fi
filters=(-p scripts.zip)
parts=()
if (( $# )); then
    parts=(--parts "$@")
    for part in "$@"; do
        filters+=(-p "favorite-$part.zip")
    done
else
    filters+=(-p 'favorite-*.zip')
fi
gh release download spx-favorite-ad57f77 --repo go-wyvern/go2wasm-bench \
    "${filters[@]}" --dir "$work/assets"
python3 -B games/restore.py "$work/assets" "$work/xbp" "${parts[@]}" "${scope[@]}"
