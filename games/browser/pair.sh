#!/usr/bin/env bash
# A focused control experiment. Never mix it with the full-suite history.
set -euo pipefail
work=$(cd "$1" && pwd)
compiler=$(cd "$2" && pwd)
[[ "$PROJECT" =~ ^[0-9]{1,16}$ ]]
export SPX_MANIFEST="$work/manifest.csv"
awk -F, -v id="$PROJECT" 'NR==1 || ($1==id && $2=="favorite")' corpus/manifest.csv > "$SPX_MANIFEST"
test "$(wc -l < "$SPX_MANIFEST")" -eq 2
test -f "$work/xbp/$PROJECT.xbp"
mkdir -p "$work/results"
build() (
    label=$1
    sha=$2
    [[ "$sha" =~ ^[0-9a-f]{40}$ ]]
    git -C "$compiler" merge-base --is-ancestor "$sha" HEAD
    dir="$work/$label"
    mkdir -p "$dir/build"
    git -C "$compiler" worktree add -q --detach "$dir/sdk" "$sha"
    mkdir "$dir/web"
    cp -R "$work/web/." "$dir/web/"
    cd games
    cp go.mod "$dir/go.mod"
    cp go.sum "$dir/go.sum"
    export GOFLAGS="-modfile=$dir/go.mod"
    go mod edit -replace="github.com/go-wyvern/go2wasm=$dir/sdk"
    sh runner/build.sh "$dir/build" --native
    go run -tags go2wasm_wide . -manifest "$SPX_MANIFEST" -host "$dir/build/ispx-lite.wasm" \
        -xbp "$work/xbp" -out "$dir/build" > "$work/results/$label-build.json"
    test -s "$dir/build/$PROJECT.wasm"
    cp "$dir/build/ispx-lite.wasm" "$dir/web/ispx.wasm"
    cp "$dir/build/"{native,javascript}.js "$dir/web/"
)
build A "$BASELINE"
build B "$CANDIDATE"

# Rotate each player through first, second and last position.
round=0
for order in 'A ixgo B' 'B A ixgo' 'ixgo B A'; do
    round=$((round+1))
    for player in $order; do
        args=(--auto --hz 60)
        web="$work/web"
        if [[ "$player" != ixgo ]]; then
            web="$work/$player/web"
            args+=(--native --guest-dir "$work/$player/build")
        fi
        node games/browser/measure.cjs "$web" "$work/xbp" "$work/results/$player-$round.json" \
            "$PROJECT" "${args[@]}"
    done
done
python3 - "$work/results" <<'PY' | tee "$work/results/summary.md"
import json, os, sys
from pathlib import Path

root = Path(sys.argv[1])
report = {name: os.environ[name] for name in ('BASELINE','CANDIDATE','PROJECT')}
print(f"### {report['PROJECT']} · 60 Hz · 480 × 360\n")
print(f"A `{report['BASELINE']}` → B `{report['CANDIDATE']}`\n")
print("| Player | Three runs (FPS) | Median FPS | UPS | P90 frame ms | Update ms/frame | Objects/frame | B/frame | GC cycles | GC ms |")
print("|---|---|---:|---:|---:|---:|---:|---:|---:|---:|")
for label in ['A','B','ixgo']:
    samples = []
    for i in range(1,4):
        result = json.loads((root/f'{label}-{i}.json').read_text())
        row, = result['games']
        if row['id']!=report['PROJECT'] or row['status']!='ok' or row['buffer']!=[480,360] or row['maxFPS']!=90:
            raise ValueError(f"{label}-{i} failed verification: {row['status']}")
        for key, value in [('input',row['input']), ('chrome', result['chrome']), ('engine',result['engineSHA256'])]:
            if report.setdefault(key,value)!=value:
                raise ValueError(f"Mismatched {key}")
        samples.append(row)
    selected = sorted(samples, key=lambda r:r['fps'])[1]
    rates = [r['fps'] for r in samples]
    values = [selected[k] for k in ('fps','logicHz','frameTimeP90Ms')]
    values.append(sum(selected['updatesMs'])/selected['frames'])
    values.extend(selected.get(k) for k in ('allocsPerFrame','allocBytesPerFrame','gcCycles','gcMs'))
    print('|',label,'|',', '.join(f'{v:.2f}' for v in rates),'|',' | '.join('—' if v is None else f'{v:.2f}' for v in values),'|')
    report[label] = dict(fpsSamples=rates, selected=selected)
(root/'comparison.json').write_text(json.dumps(report,indent=2,allow_nan=False)+'\n')
PY
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then cat "$work/results/summary.md" >> "$GITHUB_STEP_SUMMARY"; fi
