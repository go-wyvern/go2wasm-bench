#!/usr/bin/env bash
# Separate control experiment. These files never enter the commit history API.
set -euo pipefail
work=$1
report="${GITHUB_STEP_SUMMARY:-/dev/stdout}"
printf '### 30746682 · Chrome\n\n|Round|Mode|Player|FPS|Update ms/frame|Remaining ms/frame|P90 frame ms|Sand px|Water px|\n|---|---|---|---:|---:|---:|---:|---:|---:|\n' >> "$report"
for round in 1 2 3; do
    players=(ixgo go2wasm)
    if ((round % 2 == 0)); then players=(go2wasm ixgo); fi
    for mode in replay pointer; do
        for player in "${players[@]}"; do
            args=()
            web="$work/web"
            if [[ $player == go2wasm ]]; then
                web="$work/guest"
                args+=(--guest-dir "$work/build")
                if [[ -f "$web/native.js" ]]; then args+=(--native); fi
            fi
            if [[ $mode != replay ]]; then args+=("--$mode"); fi
            file="$work/results/$round-$mode-$player.json"
            node games/browser/measure.cjs "$web" "$work/xbp" "$file" 30746682 "${args[@]}"
            python3 - "$file" "$round" "$mode" "$player" <<'PY' | tee -a "$report"
import json, sys
filename, n, mode, name = sys.argv[1:]
with open(filename) as f:
    row, = json.load(f)["games"]
if row["status"] != "ok":
    print(f'|{n}|{mode}|{name}|{row["status"]}|—|—|—|—|—|')
else:
    work = sum(row["updatesMs"]) / row["frames"]
    rest = row["elapsedMs"] / row["frames"] - work
    px = row["materialPixels"]
    print(f'|{n}|{mode}|{name}|{row["fps"]:.2f}|{work:.2f}|{rest:.2f}|{row["frameTimeP90Ms"]:.2f}|{px["sand"]}|{px["water"]}|')
PY
        done
    done
done
