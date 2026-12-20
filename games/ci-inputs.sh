#!/usr/bin/env bash
set -euo pipefail
work=$1
shift
mkdir -p "$work/assets"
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
python3 -B games/restore.py "$work/assets" "$work/xbp" "${parts[@]}"
