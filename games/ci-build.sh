#!/usr/bin/env bash
# Build the original-SPX Host and matching Guest corpus from one clean
# compiler checkout. Browser artifacts are written to the same build folder.
set -euo pipefail

compiler=$(cd "${1:?compiler checkout}" && pwd)
work=$(cd "${2:?work directory}" && pwd)
sha=${3:?compiler SHA}
here=$(cd "$(dirname "$0")" && pwd)
bench=$(cd "$here/.." && pwd)
out="$work/payload/build"
cd "$bench/games"
cd "$here"

export GOWORK=off GOTOOLCHAIN=go1.26.0
[[ "$sha" =~ ^[a-f0-9]{40}$ ]]
test "$(git -C "$compiler" rev-parse HEAD)" = "$sha"
test -z "$(git -C "$compiler" status --porcelain)"

moddir=$(mktemp -d)
mod="$moddir/ci.mod"
sum="$moddir/ci.sum"
trap 'rm -rf "$moddir"' EXIT
cp "$bench/games/go.mod" "$work/ci.mod"
cp "$bench/games/go.sum" "$work/ci.sum"
cp "$work/ci.mod" "$mod"
cp "$work/ci.sum" "$sum"
go mod edit -modfile="$mod" -replace="github.com/go-wyvern/go2wasm=$compiler"
export GOFLAGS="-modfile=$mod"
test "$(go list -m -f '{{.Dir}}' github.com/go-wyvern/go2wasm)" = "$compiler"

rm -rf "$out"
mkdir -p "$out"

# This is the only Host used by the original architecture. It embeds the
# original SPX and scratchcompat packages plus the shared control package.
export GO2WASM_COMPILER_DIR="$compiler" GO2WASM_RUNNER_BENCH=1
host_started=$(python3 -c 'import time; print(time.time_ns()//1000000)')
sh "$bench/games/native-original/build.sh" "$out"
host_elapsed=$(($(python3 -c 'import time; print(time.time_ns()//1000000)')-host_started))
test -s "$out/ispx.wasm"
cp "$bench/games/native-original/player.js" "$out/native.js"
cp "$compiler/web/javascript.js" "$out/javascript.js"

# Build the independent ixgo timing compiler and its wasm_exec glue.
sh "$bench/games/ixcompiler/build.sh" "$out"
cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" "$out/compiler_exec.js"
for name in compiler.worker.js compare.js compare.worker.js original-host.js; do
    cp "$bench/games/player/$name" "$out/$name"
done

# Restrict the manifest to archives restored for this run. Missing inputs are
# an error instead of silently reducing browser coverage.
python3 - "$bench/corpus/manifest.csv" "$work/xbp" "$work/manifest.csv" <<'PY'
import csv, pathlib, sys
src, xbp, dst = map(pathlib.Path, sys.argv[1:])
with src.open(newline='') as f:
    rows = list(csv.reader(f))
header, body = rows[0], rows[1:]
favorite = [r for r in body if len(r) >= 2 and r[1] == 'favorite']
selected = [r for r in favorite if (xbp / (r[0] + '.xbp')).is_file()]
if len(selected) != len(favorite):
    raise SystemExit(f'Favorite archive coverage is incomplete: {len(selected)}/{len(favorite)}')
with dst.open('w', newline='') as f:
    writer = csv.writer(f); writer.writerow(header); writer.writerows(selected)
PY

set +e
native_json="$work/native.json"
go run -tags go2wasm_wide ./native-original \
  -ci-host "$out/ispx.wasm" -xbp "$work/xbp" -manifest "$work/manifest.csv" \
  -report-dir "$out" > "$native_json"
native_status=$?
set -e
test -s "$native_json"

python3 - "$native_json" "$out" "$bench" "$compiler" "$host_elapsed" <<'PY'
import hashlib, json, pathlib, subprocess, sys
report_path, out, bench, compiler = map(pathlib.Path, sys.argv[1:5])
host_ms = sys.argv[5]
report = json.loads(report_path.read_text())
host = out / 'ispx.wasm'
def artifact(path):
    data = path.read_bytes()
    return {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
def git_sha(path):
    return subprocess.check_output(['git','-C',str(path),'rev-parse','HEAD'], text=True).strip()
def commit_time(path, sha):
    return int(subprocess.check_output(['git','-C',str(path),'show','-s','--format=%ct',sha], text=True))
required = ['native.js','javascript.js','compiler.worker.js','compare.js','compare.worker.js',
            'original-host.js','ixcompiler.wasm','compiler_exec.js']
report['go2wasm'] = git_sha(pathlib.Path(compiler))
report['compilerCommitTime'] = commit_time(pathlib.Path(compiler), report['go2wasm'])
report['provenance'] = {
    'architecture': 'original-spx-host-guest-v1',
    'benchSHA': git_sha(pathlib.Path(bench)),
    'compilerSHA': report['go2wasm'],
    'host': artifact(host),
    'hostCompileMS': float(host_ms),
    'hostBuildTags': ['go2wasm_wide', 'ispx_bench'],
    'hostPackages': ['github.com/goplus/spx/v4', 'github.com/goplus/spx/v4/pkg/scratchcompat',
                     'github.com/goplus/spx/v4/go2wasmrunneroriginal/control'],
    'buildCommand': 'games/ci-build.sh <compiler-checkout> <work> <compiler-sha>',
    'goVersion': report.get('go', ''),
    'compileTimingScope': 'XGo BuildFSDir, cold CompileGuest, PrepareGuests, prepared Guest compile, and ixgo LoadFile+NewInterp are recorded per isolated game; browser paired workers are acceptance timings.',
    'artifactFiles': {name: artifact(out / name) for name in required},
}
(out / 'compiled.json').write_text(json.dumps(report, separators=(',',':')) + '\n')
PY
test "$native_status" -eq 0
