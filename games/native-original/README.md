# Original SPX Host and Guest builds

The [pinned SPX checkout](../spx-revision) builds the original [pkg/ispx](https://github.com/go-wyvern/spx/tree/dev/pkg/ispx) through `cmd/ispx/build.sh --go2wasm`. This directory builds the XGo-generated games against that exact Host. The Guest compiler takes only `xgo_autogen.go` and exports the Go function handle for `main` as `__go2wasm_main`. The original `ispx.Run` calls it on the Web bridge goroutine.

SPX writes only `ispx.wasm`. The [bench build](build-host.cjs) uses Node.js to time the SPX build, inspect the resulting `go2wasm.link` section and record the host SHA-256, size, Web version, build tags and shared packages in `ispx.wasm.build.json`. It stages the compiler's `web/javascript.js` and [bench's Web loader](../player/native.js). The host timer excludes inspection and packaging.

The go2wasm player, browser benchmark and local server use the [same filter](../session.py) in the v4.0.4 release's `game.js`. It forwards `.spx`, `.json` and the exact root path `game.wasm` to `ispx_build`. SPX gives the binary priority. The benchmark verifies the original release on disk, prepares the go2wasm copy in memory before Chrome starts, and checks the JavaScript hashes for both players. The ixgo runner keeps the release filter.

The go2wasm timing callbacks live in [instrumentation/timing.go](instrumentation/timing.go). The benchmark build stages a temporary copy of the pinned SPX command and package with that file. The stock SPX build has no timing callbacks. The player and the FPS runner use the same benchmark Host. The runner observes SPX replay ticks, engine updates, game activity and WebGL submissions through the existing Web APIs.

The [ixgo build](build-ixgo.sh) reads the [pinned goplus/spx revision](../ixgo-spx-revision) with `git archive`. It runs the upstream `cmd/ispx/build.sh --base` with Go 1.26.5 and checks the resulting SHA-256 against the official Web 4.0.4 binary. The [timing patch](instrumentation/ixgo.patch) then brackets the original context setup in `main` and the `LoadFile` through `NewInterp` section in `BuildFS`. The timing build accepts a shared `xgo_autogen.go` through `ispx_build` so both Workers compile identical bytes. Normal SPX script input still uses `BuildFSDir`. Upstream module versions, compiler flags and GC settings stay unchanged.

For routine ispx changes, use Favorite 30746682 only. Run from the bench root with clean compiler and SPX checkouts. Set `work` to a directory containing `manifest.csv` and `xbp/30746682.xbp`. Use a fresh output directory for each build.

```sh
export GO2WASM_COMPILER_DIR=/absolute/path/to/go2wasm
export GO2WASM_SPX_DIR=/absolute/path/to/go-wyvern/spx
export IXGO_SPX_DIR=/absolute/path/to/goplus/spx
git -C "$GO2WASM_SPX_DIR" checkout --detach "$(cat games/spx-revision)"
out="$(mktemp -d)"
bash games/native-original/build-project.sh "$GO2WASM_COMPILER_DIR" "$work" "$out" 30746682 "$out/compile.json"
```

For the first browser compilation, use the same output and the official Web directory at `$web`. The upstream checkout must contain the pinned commit. The script leaves both checkouts untouched.

```sh
bash games/native-original/build-ixgo.sh "$out"
cp games/player/{compare.js,compare.worker.js,compiler.worker.js,original-host.js} "$out/"
SPX_MANIFEST="$work/manifest.csv" node games/browser/compile.cjs "$web" "$work/xbp" "$out" \
  "$out/browser.json" "$(git -C "$GO2WASM_COMPILER_DIR" rev-parse HEAD)" 30746682
node games/native-original/compile.cjs "$out" "$out/ixgo" "$out" "$out/go-only.json" 30746682
```

The first command measuring Chrome compiles scripts with the shared XGo front end. The second reads the generated Go file directly in fresh processes. Keep their samples separate. The report identifies the two compilation Hosts with `compilerSHA256` and `ixgoHostSHA256`.

To check a staged player, run `node games/webcompiler/verify.cjs "$play" 30746682`. This exercises four builds in the same Worker, followed by source and precompiled loading. To measure input FPS, copy `ispx.wasm`, `native.js` and `javascript.js` into a separate copy of the v4.0.4 Web release at `$web`, then run

```sh
SPX_MANIFEST="$work/manifest.csv" node games/browser/measure.cjs "$web" "$work/xbp" "$out/replay.json" 30746682 --auto --hz 60 --native --guest-dir "$out"
```

For full acceptance, restore all Favorite projects with `games/ci-inputs.sh` and run

```sh
bash games/ci-build.sh "$GO2WASM_COMPILER_DIR" "$work" "$(git -C "$GO2WASM_COMPILER_DIR" rev-parse HEAD)"
```

For a standalone build with a directory of generated Go files, use

```sh
mkdir -p "$work/standalone"
SPX_WEB_VERSION=v4.0.4 sh games/native-original/build.sh "$work/standalone" "$work/go" 30746682
```

Use the official Web renderer matching the Host's `spxVersion`. The ixgo FPS comparison uses the original Web release unchanged. The custom Host and both JS loaders are installed only in the go2wasm copy. The CI path never uses the old scene adapter.
