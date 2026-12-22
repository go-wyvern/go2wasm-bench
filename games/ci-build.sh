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
cd "$here"

export GOWORK=off GOTOOLCHAIN=go1.26.0
[[ "$sha" =~ ^[a-f0-9]{40}$ ]]
test "$(git -C "$compiler" rev-parse HEAD)" = "$sha"
test -z "$(git -C "$compiler" status --porcelain)"

spx=$(cd "${GO2WASM_SPX_DIR:?set GO2WASM_SPX_DIR to the go-wyvern/spx checkout}" && pwd)
spx_sha=$(cat "$here/spx-revision")
[[ "$spx_sha" =~ ^[a-f0-9]{40}$ ]]
test "$(git -C "$spx" rev-parse HEAD)" = "$spx_sha"
test -z "$(git -C "$spx" status --porcelain)"
export GO2WASM_SPX_DIR="$spx" SPX_WEB_VERSION=v4.0.4
echo "SPX go-wyvern/spx@$spx_sha pkg/ispx (go2wasm), Web $SPX_WEB_VERSION"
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
# original SPX and scratchcompat packages plus the original pkg/ispx lifecycle.
export GO2WASM_COMPILER_DIR="$compiler" GO2WASM_RUNNER_BENCH=1
go test -tags go2wasm_wide ./native-original
sh "$bench/games/native-original/build.sh" "$out"
test -s "$out/ispx.wasm"
test -s "$out/native.js" && test -s "$out/javascript.js"

# Only compilation uses the instrumented upstream Host. Replay uses the release.
bash "$here/native-original/build-ixgo.sh" "$out"
for name in compiler.worker.js compare.js compare.worker.js original-host.js; do
    cp "$bench/games/player/$name" "$out/$name"
done

# The pinned bench checkout defines the exact reviewed set, independently of
# which archives were restored. Missing or extra projects are a build error.
python3 -B "$bench/scripts/ci_games.py" "$work/manifest.csv"
python3 - "$work" <<'PY'
import csv, pathlib, sys
work = pathlib.Path(sys.argv[1])
with (work / 'manifest.csv').open(newline='') as stream:
    expected = {r['id'] for r in csv.DictReader(stream)}
if {p.stem for p in (work / 'xbp').glob('*.xbp')} != expected:
    raise SystemExit('Favorite archive coverage differs from the reviewed games')
PY

set +e
native_json="$work/native.json"
go run -tags go2wasm_wide ./native-original \
  -ci-host "$out/ispx.wasm" -xbp "$work/xbp" -manifest "$work/manifest.csv" \
  -report-dir "$out" > "$native_json"
native_status=$?
set -e
test -s "$native_json"

python3 - "$native_json" "$out" "$bench" "$compiler" <<'PY'
import csv, hashlib, json, os, pathlib, subprocess, sys
report_path, out, bench, compiler = map(pathlib.Path, sys.argv[1:5])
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
            'original-host.js','ixgo/ispx.wasm','ixgo/wasm_exec.js']
metadata = json.loads((out / 'ispx.wasm.build.json').read_text())
if metadata['host'] != artifact(host) or metadata['host'] != report['provenance']['host']:
    raise ValueError('SPX Host differs between build, Guest compilation and packaging')
if metadata['spxVersion'] != os.environ['SPX_WEB_VERSION'] or metadata['spxVersion'] != report['spx']:
    raise ValueError('SPX Host bindings and Web release must match')
report['go2wasm'] = git_sha(compiler)
report['compilerCommitTime'] = commit_time(pathlib.Path(compiler), report['go2wasm'])
with (report_path.parent / 'manifest.csv').open(newline='') as stream:
    ids = [r['id'] for r in csv.DictReader(stream)]
if [g['id'] for g in report['games']] != ids:
    raise ValueError('Guest set differs from the reviewed games')
report['provenance'] = {
    'ciGames': ids,
    'architecture': 'original-spx-host-guest-v1',
    'benchSHA': git_sha(pathlib.Path(bench)),
    'compilerSHA': report['go2wasm'],
    'spxRepository': 'go-wyvern/spx',
    'spxSHA': git_sha(os.environ['GO2WASM_SPX_DIR']),
    'ixgoSpxRepository': 'goplus/spx',
    'ixgoSpxSHA': (bench / 'games/ixgo-spx-revision').read_text().strip(),
    'ixgoBuildPath': 'cmd/ispx/build.sh --base',
    'ixgoGoVersion': 'go1.26.5',
    'spxVersion': metadata['spxVersion'],
    'hostBuildPath': 'cmd/ispx/build.sh --go2wasm',
    'host': metadata['host'],
    'hostCompileMS': metadata['hostCompileMS'],
    'hostBuildTags': metadata['hostBuildTags'],
    'hostPackages': metadata['hostPackages'],
    'buildCommand': 'IXGO_SPX_DIR=<goplus-spx> GO2WASM_SPX_DIR=<spx-checkout> bash games/ci-build.sh <compiler-checkout> <work> <compiler-sha>',
    'goVersion': report.get('go', ''),
    'compileTimingScope': 'XGo BuildFSDir, cold CompileGuest, PrepareGuests, prepared Guest compile, and ixgo LoadFile+NewInterp are recorded per isolated game; browser paired workers are acceptance timings.',
    'artifactFiles': {name: artifact(out / name) for name in required},
}
(out / 'compiled.json').write_text(json.dumps(report, separators=(',',':')) + '\n')
PY
test "$native_status" -eq 0
