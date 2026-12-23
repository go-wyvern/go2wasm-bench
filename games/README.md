# Favorite game benchmarks

[Compare a game across commits](https://go-wyvern.github.io/go2wasm-bench/games.html#game-history) · [Play online](https://go-wyvern.github.io/go2wasm/showcase.html) · [FPS measurement](browser/README.md)

The [manifest](../corpus/manifest.csv) defines the 54 Favorite projects. The benchmark uses the SPX 4.0.4 Web release. The go2wasm run replaces the logic module and adds two JavaScript loaders. Both runs use the same engine and canvas. Both players read a copy of each XBP with `assets/index.json` set to `"maxFPS": 90`. The original archive stays intact.

## Local Chrome

From the bench repository, use macOS or Linux with Google Chrome, Python 3.10+, Node.js 24, npm, Git, jq and the GitHub CLI. Sign in with `gh auth login` using an account that can read go2wasm Actions artifacts and, for publication, write to go2wasm-bench. Set `CHROME_PATH` for a nonstandard Chrome executable. The script installs Playwright Core in a temporary directory if unavailable.

```sh
python3 scripts/local-chrome.py --check
python3 scripts/local-chrome.py
```

The default is the newest compatible compiler in the Runner archive on `origin/main`. You can append a go2wasm commit SHA or an unambiguous prefix of at least seven characters. Check mode verifies the selection, duplicate status and build availability without starting Chrome. Use a commit whose SPX build artifact is still retained.

The script verifies the CI Host, Guests and generated sources, restores the Favorite corpus and measures each game serially. Keep the machine awake and avoid competing GPU work. Each game gets three paired browser compilations and three real-time replay trials per engine at 60 Hz. The renderer is recorded. A full run can take roughly two hours. A retry reuses completed games under `out/local-chrome/<sha>/`. The final report is checked against the original modules, inputs and game list.

By default the script creates `data/local-games/<sha>.json` on GitHub in a single commit to `main`. Pages publishes it under [Local Chrome](https://go-wyvern.github.io/go2wasm-bench/games.html?env=local#comparison). The local checkout is left unchanged. A previously recorded commit is rejected. To review before uploading, run `python3 scripts/local-chrome.py --no-push <sha>`. Publish that saved report with `python3 scripts/local-chrome.py --upload-only <sha>`. This also recovers from an interrupted upload. Saved reports are in `out/local-chrome/<sha>.json`.

## Publishing individual games

Automatic CI builds and measures the Favorites listed in the pinned [review directory](../data/game-reviews/README.md). A recorded replay mismatch stays in CI for diagnosis and cannot enter the player. First publication requires matching correctness evidence, a valid gameplay measurement, the size limit and the [CI compilation limits](../data/game-reviews/README.md#cloud-publication). FPS misses appear on the page. The full measurements remain in [runner-games](../data/runner-games). The public player and its catalog, assets, sources, Guest modules and charts all use the same selection. An empty selection publishes the eligibility criteria without bundling the player runtime.

## GitHub-hosted runs

The [SPX checkout](https://github.com/go-wyvern/spx) is fixed by [spx-revision](spx-revision). Its `cmd/ispx/build.sh --go2wasm` builds the Host with the compiler under test. The SPX and scratchcompat packages match the official Web release. The [Guest builder](native-original) uses this exact Host. The benchmark preserves the reference Web release for ixgo and places the new `ispx.wasm` and its JavaScript loaders in a separate copy for go2wasm. Reports record the compiler, bench and SPX revisions as well as the version of the Web release.

The manual single-game comparison and sand and water controls use the same pinned SPX checkout and require compiler revisions with Host and Guest support. Their results stay separate from the published suite.

Each engine runs each game three times at 60 Hz, with a fresh browser for each pass and the order reversed in the middle pass. All three runs must succeed. The published FPS is the middle draw rate, with all three values saved in execution order. UPS, percentiles, activity and heap data come from that same trial. A median near 60 FPS alone does not show whether individual frames met their deadline.

[Suite history](https://go-wyvern.github.io/go2wasm-bench/games.html?env=runner#suite-history) compares the currently published games across compatible paired Host measurements. The charts show Host size, median browser build time, replay FPS and total Guest bytes divided by generated Go bytes. Per-game charts show Guest size in place of Host size. Historical measurements from the scene adapter remain in the archive.

[Changes by game](https://go-wyvern.github.io/go2wasm-bench/games.html?env=runner#game-deltas) shares selections A and B with the charts. The top line shows B and the muted line shows A. The gap is go2wasm minus ixgo at the same commit. Change is go2wasm at B minus go2wasm at A. Groups and differences use unrounded measurements. Green means faster, so a negative build-time difference is green. Game names are short labels for the numeric project IDs.

The native player reads cumulative counters at the first and last accepted draws. It divides changes in allocations, allocated bytes and pause time by the number of draw intervals. The collection count and total pause time cover the entire measured window. The clock brackets actual collections in the shared host and guest heap, including handle sweeping. It excludes the browser's own JavaScript GC and disposable compilation Worker. The stock ixgo host does not expose comparable counters.

The [compiler workflow](https://github.com/go-wyvern/go2wasm/actions/workflows/spx.yml) calls a [pinned workflow](../.github/workflows/spx.yml) for every mainline revision in each push. A manual run measures the selected main revision again. No local build or persistent runner is needed.

1. [Restore](restore.py) the Favorite scripts and assets from the checksummed [release](https://github.com/go-wyvern/go2wasm-bench/releases/tag/spx-favorite-ad57f77). Drop the old `game.wasm` from every input. Build the exact compiler checkout, both Worker compilers, the replacement host and reference guests.
2. Run one 60 Hz Ubuntu job per release archive containing selected games. Restore only the reviewed games in that archive. [Each shard](ci-browser.sh) runs both compile paths, checks the guest digest, then runs both players sequentially in sandboxed headless Chrome. SwiftShader renders WebGL in software. Shared runners and browser updates can affect timings.
3. [Merge](ci_report.py) the results in manifest order. Check the compiler SHA, player and guest hashes, replay identity and raw frame intervals. The final `spx-<sha>` artifact contains `games.json`. Raw shards expire after one day and compact reports after 30 days.
4. [Pages](../scripts/spx_collect.py) collects completed main workflows on a schedule and on demand. It keeps each full validated report under `data/runner-games/`. The [current games](https://go-wyvern.github.io/go2wasm-bench/api/games.json) and [history](https://go-wyvern.github.io/go2wasm-bench/api/games-history.json) cover only the published selection. The Overview uses the full Go suites.

Each selected game requires a [gameplay scenario](browser/README.md#spx-replay). Three rounds on two players give six replays per selected game per compiler commit. The chart uses matching input hashes, sample windows and browser prompt timing. The frame breakdown separates synchronous SPX updates from the remainder of the frame. The latter includes rendering, scheduling and waiting for the next refresh. The [control experiment](browser/README.md#sand-and-water-controls) compares normal input with fixed playback independently.

## Browser compilation benchmark

[Compare ixgo and go2wasm](https://go-wyvern.github.io/go2wasm-bench/games.html#game-history) for one game across compiler commits. The archived measurements come from [headless Chrome](browser/compile.cjs). To measure your own browser, open the [player](https://go-wyvern.github.io/go2wasm-bench/play/?lang=en) and select **Compare in this browser** below the game. This runs both backends on the selected game. Results stay in the browser and do not update the public archive.

Both routes use the same [comparison code](player/compare.js) and run three paired rounds per game. The archive collector (`paired-ispx-v1`) launches a fresh Chrome process per pair so that each round measures the first compilation. The on-device comparison uses fresh Workers inside the current browser and can reuse compiled Wasm modules. Historical `paired-workers` reports used a different ixgo entry point. Compare results within the same protocol.

1. A fresh go2wasm Worker measures `ispx.Init(nil)` before accessing the project. In that Worker the XGo front end then reads the scripts and emits one Go source file. Its time appears separately under **XGo → Go**.
2. The prepared go2wasm Worker and a fresh ixgo Worker take turns compiling exactly those Go bytes. One creates an ixgo interpreter and the other emits a linked Wasm guest. The order reverses each round. The batch runner also alternates which backend goes first across games.
3. The harness validates the generated Wasm and checks that the Go and Wasm digests stay the same across rounds. The archive collector also checks the Wasm against the reference module for that compiler revision.

The two Workers load `ispx.wasm` (go2wasm) and `ixgo/ispx.wasm` (upstream ixgo). Bench adds timing hooks to temporary copies of the two SPX source trees. It verifies an unmodified upstream build against Web 4.0.4 before adding the hooks. The original Web release remains the reference for replay and FPS. See the [single-game build commands](native-original/README.md).

### Timing scopes

The default **Compile only** comparison starts with prepared contexts on both sides. **Setup** shows one-time initialization separately, even when it finishes before the user clicks. Each Worker uses `performance.now()`. The collector adds durations within each round, then takes the median of each column separately.

| Backend | Setup | Compile only |
| --- | --- | --- |
| [ixgo](native-original/build-ixgo.sh) | `ispx.NewContext` and `ispx.Init` create the context and preload packages. | `ctx.LoadFile` and `ctx.NewInterp` produce the interpreter. |
| [go2wasm](player/original-host.js) | The Host entry point calls `ispx.Init(nil)`, which creates the context and calls `ctx.Prepare` once. The whole call counts as setup, including any source-independent compiler warm-up. The browser compiler may compile and discard an import-free program to warm its lazy Wasm functions. It never sees the project during setup. | `ctx.CompileFile` handles the game's imports, type checking, SSA, code generation and linking through the returned Wasm bytes. |

Both scopes exclude Worker startup, Host download and instantiation, XGo → Go, source and output transfers, validation, Guest instantiation and gameplay. The [report](https://go-wyvern.github.io/go2wasm-bench/api/games.json) stores per-round samples and medians under `browserCompile.games`. The `ixgo` and `wasm` fields use suffixes `PrepareMs`, `Ms` and `TotalMs` for setup, compilation and their sum. `xgoMs` records the shared front end separately.

Judge each game by `median(wasmMs) < median(ixgoMs)` across three fresh browser processes. Aim for at most half of ixgo’s pure compilation time. Report preparation independently as the one-time cost of initializing the editor’s compiler. Neither preparation nor the sum of preparation and compilation affects acceptance. Only project-independent work may run before the compile timer.

## Hosted player

[Choose a Favorite](https://go-wyvern.github.io/go2wasm/showcase.html). Both modes share the SPX 4.0.4 renderer and assets. The player preloads the selected project and runtime on page open. A SHA-256 revision on each runtime URL lets the browser reuse unchanged binaries across visits through Cache Storage. If storage is unavailable, playback still works over HTTP.

- [Precompiled](https://go-wyvern.github.io/go2wasm-bench/play/?lang=en) loads `games/<id>.wasm` and `ispx.wasm`. Both modes use the same measured Host and compiler revision.
- [Compile live](https://go-wyvern.github.io/go2wasm-bench/play/?mode=source&lang=en) loads `games/<id>.json` and `ispx.wasm`. The player compiles the host module once and instantiates it independently in the SPX player and a compiler Worker. The Worker prepares its context and shared declarations once on page open. **Compile & play** waits for any unfinished setup and tracks this wait separately. It then runs XGo → Go and Go → Wasm while SPX initializes. The player links the guest once both are ready. go2wasm compiles the SPX driver, scene, XGo frontend and the go2wasm compiler into this one host. Only the separate ixgo comparison needs the Go toolchain’s JS bridge.

Switching games reuses the engine and the compiled WebAssembly module. Both modes create a new playback instance for each game to reset memory, JS handles and scene state. Live mode keeps its compiler Worker across games. Changing modes or recovering from an engine failure may require a new session.

The two download bars count decoded bytes against the sizes in `catalog.json`. The project includes assets and either scripts or a precompiled guest. The runtime includes `engine.wasm`, `engine.zip` and the selected host. The remaining indicators follow host instantiation, engine callbacks, compilation and the first draw.

### Live playback timings

**Compile live** measures one go2wasm build on the current device. Use **Compare in this browser** for the three-round comparison. The comparison uses fresh Workers, runs each stage serially and excludes player initialization. Asset downloads and the first draw are outside the compilation intervals.

| Stage | Work |
| --- | --- |
| Host loading | Load and instantiate `ispx.wasm` in the Worker and initialize its packages. |
| Compiler setup | Create the context, prepare the shared package declarations and warm the compiler on page open. |
| Wait for compiler | Time blocked on compiler readiness once project inputs are available. This can be zero when setup has finished. |
| XGo → Go | Parse the actual SPX scripts, resolve exported types and write the Go package. |
| Go → Wasm | Compile the generated Go source with the prepared context. |

The full host also accepts source files directly through `ispx_build`. A synchronous call shares its heap with playback, so a large compiler graph can increase collection time. For a raw SPX project the [browser adapter](native/player.js) passes scripts and indexes to a short-lived Worker, then calls `ispx_build` with the result. This uses the same compiled host module as the player. The hosted editor keeps its dedicated Worker between builds. See the [local Chrome and replay checks](browser/README.md#check-a-live-build-in-local-chrome). When the project includes `game.wasm`, both builds use it first. The [deployment check](webcompiler/verify.cjs) exercises both paths, verifies guest bytes against the reference build and checks reuse after a failed build.

### Historical player builds

To prepare authorized demos from the artifacts in [Reproduce](#reproduce), list the approved game IDs explicitly. The example packages two projects. A full Pages build needs all 54 IDs.

```sh
python3 games/static.py "$work/web" "$work/run/xbp90" "$work/run/build" \
  "$work/play" 30746682 766263554 --release "$work/release" > "$work/favorite.sha256"
```

The packager accepts only Favorite IDs. It writes a shared player and one archive per ID, with a 90 FPS cap, allowlisted asset formats and a compiled guest. Release archives contain the player in `favorite-00.zip` and game bundles in the other numbered ZIPs. Pages checks every archive against [the recorded digests](favorite.sha256) before extraction. The release tag identifies the input archives. Pages restores the scripts and assets, rebuilds the shared host, replacement player and guests together with the pinned SDK, and verifies the guest hashes before serving the catalog.

The [separate script archive](https://github.com/go-wyvern/go2wasm-bench/releases/download/spx-favorite-ad57f77/scripts.zip) contains the approved SPX sources for the full manifest. Rebuild it with `python3 games/sources.py pack "$work/run/xbp90" "$work/scripts.zip"`. Pages checks [its digest](scripts.sha256) before use.

Place the numbered bundles and `scripts.zip` in `$work` and extract the numbered bundles into a fresh `$work/play` directory. Use Go 1.26.0 and Node 22+ for the remaining steps.

```sh
python3 -B games/restore.py "$work" "$work/projects"
(
  cd games
  mkdir -p "$work/build"
  sh webcompiler/build.sh "$work/build"
  CGO_ENABLED=1 go run -tags go2wasm_wide . -host "$work/build/ispx-lite.wasm" -xbp "$work/projects" -out "$work/build" > "$work/reference.json"
)
compiler=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["go2wasm"])' "$work/reference.json")
python3 -B games/static.py --install-player "$work/play" "$compiler" "$work/build"

IXGO_SPX_DIR=/path/to/goplus/spx bash games/native-original/build-ixgo.sh "$work/play"
python3 -B games/sources.py install "$work/scripts.zip" "$work/play"
node games/webcompiler/verify.cjs "$work/play"
```

The installer keeps the SPX debugging controls at `lab.html` and installs the [player UI](player) at `index.html`. The generated `catalog.json` reports uncompressed module sizes from this build. The comparison loads `ispx.wasm` and `ixgo/ispx.wasm` on demand. The installer separates assets from compiled modules so live builds never download a precompiled guest. The precompiled and debug players use the same extracted guest.

Interactive play follows SPX scheduling without an extra script rate cap. The renderer keeps its 90 FPS limit. Input and timed waits still see every engine update. Fixed-delta playback advances a loop once per replay tick. Edge tests use the SPX sprite at its current pose, so transparent costume margins do not end a loop early.

The live meter counts at most one draw to the default WebGL framebuffer per SPX update, and only when the Guest has advanced. It samples once per second and tracks completed SPX updates separately as UPS. The graph retains 30 samples and the dashed line marks 60 FPS. The session average excludes pauses and time spent on a hidden tab. Startup runs from the play request to the first measured draw. Time spent preloading before the request is excluded. These numbers vary with input, the device and browser caching. The separate benchmark page uses the controlled workloads described below.

Run `node --test games/browser/fps.test.mjs` with Node.js 22.7+ to check frame counting, and `python3 -m unittest discover -s scripts` to check release metadata.

## Reproduce the historical adapter measurements

Use Go 1.26.0, a C toolchain for the SPX reference build, Python 3.10+, Node.js 22+, Chrome and WebGL. [Convert the Scratch corpus](../corpus/README.md) into `$work/xbp`, then use the same shell at the repository root. The download is the official [SPX Web runtime](https://github.com/goplus/spx/releases/tag/v4.0.4).

```sh
curl -fL https://github.com/goplus/spx/releases/download/v4.0.4/spx_web.zip -o "$work/spx_web.zip"
echo "335d3112ec3257294f194e06489f9a3c10bfae336d44129ca9ac2e3d58285a17  $work/spx_web.zip" | shasum -a 256 -c -
unzip -q "$work/spx_web.zip" -d "$work/web"
npm install --prefix "$work/tools" --no-save playwright-core@1.66.1
export NODE_PATH="$work/tools/node_modules"
export CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
export SPX_REPLAY_DIR=/path/to/spxbench/e2e/testdata
export IXGO_SPX_DIR=/path/to/goplus/spx
sh games/benchmark.sh "$work/xbp" "$work/web" "$work/run"
```

The native Go command generates and validates reference artifacts. The script runs the paired compilation benchmark in Chrome and writes the three samples per game to `$work/run/browser-compile.json`. It measures gameplay with [SPX Replay](browser/README.md#spx-replay) in separate playback runs. Set `SPX_REPLAY_DIR` to a directory of `<ID>/input-replay.json` recordings. Omit it to run only the built-in sand and water replay for 30746682. Other games without an input file receive `no_replay`.

Pass an optional fourth argument with a full go2wasm commit SHA to measure a new revision without editing the pinned dependency. Use a fresh work directory on every run. The builder refuses to mix new Guests with existing game binaries. The command updates `data/games.json` locally and archives the preceding report by compiler SHA in `data/games-history/`. Rerunning a revision replaces its current sample. The script never pushes or publishes. Review the JSON before committing. The games require local files and are measured separately from public compiler CI.

### Local player

To play a single project, follow the [browser setup](browser/README.md#reproduce) to unpack SPX 4.0.4 and prepare the XBP directory. Run these steps from the repository root with a fresh output directory. Omit `-manifest "$work/one.csv"` to build all 54 projects.

```sh
mkdir "$work/lite"
printf 'id,suite\n30746682,favorite\n' > "$work/one.csv"
sh games/runner/build.sh "$work/lite" --native
(cd games && CGO_ENABLED=1 GOTOOLCHAIN=go1.26.0 go run -tags go2wasm_wide . \
  -manifest "$work/one.csv" -xbp "$work/xbp90" -host "$work/lite/ispx-lite.wasm" -out "$work/lite")
python3 games/serve.py --web "$work/web" --xbp "$work/xbp90" --build "$work/lite"
```

Open [go2wasm](http://127.0.0.1:18747/30746682/) or [ixgo](http://127.0.0.1:18747/30746682/ixgo/) and press Start. The server binds only to loopback. It can also prepare a 90 FPS copy in memory when pointed at original archives. Use only trusted game files. Code that shares a host's Wasm memory can modify its state.

## What is measured

* **Host bytes** compare the official ixgo release with the measured go2wasm Host, including its source compiler.
* **Compile milliseconds** use the [paired Web Worker measurements](#browser-compilation-benchmark) for the selected scope. The overview reports P50 across measured games and the paired P50 for games with valid samples on both backends.
* **Game bytes** count the full validated Guest, including the lifecycle entry point. Assets, the common host and the transport envelope are excluded. ixgo builds an in-memory interpreter and produces no per-game Wasm.
* **Median FPS** measures real WebGL frame intervals during SPX replay in headless Chrome at 480 × 360. Both engines consume the same input. The overview takes the median of the paired games’ three-trial medians. The **No input** filter selects startup measurements separately.
* **Logic UPS** counts completed `OnEngineUpdate` intervals per wall second. The simulation multiplier is UPS times the SPX timestep. A script can suspend during an update, so this rate alone cannot tell how often a script finished a loop.
* **Activity** for #257 counts updates where a visible number moved down by five pixels. For #30746682 it counts completed board redraws. Both probes read existing SPX commands. They run only in the benchmark.
* **Time per logic update** uses the same replay ticks for both players. Multiply the mean SPX callback time per draw interval by the interval count and divide by completed updates. Take the median of the three per-update costs for each engine. Historical archives retain only the FPS-median trial. Compare like samples using `100 × (1 − go2wasm / ixgo)`. Positive values indicate less time spent on updates. Host calls and scheduler waits are included. A high FPS can hide these differences when both engines reach the refresh rate.
* **P90 FPS** uses the 90th percentile of instantaneous FPS between consecutive valid draws. The separate `frameTimeP90Ms` measures the slower end of the frame-time distribution. The report builder recalculates both from local intervals. A high FPS percentile does not establish a 60 FPS minimum. The replacement also requires guest dispatch to keep advancing. Replay completion checks input consumption. Visual equivalence still requires separate checks.

## Historical scene adapter and limitations

The [adapter](adapter) compiles a shared Wasm scene and Scratch value library. Each guest retains the XGo-generated game and event handlers. It uses typed registration, packed data for large literal lists, and a portable subset of SPX calls. The [runner](runner) uses SPX v4.0.4 and its normal `ispx_build`, `ispx_start` and `ispx_stop` browser entry points. The build adds sprite, monitor and pen hooks to a temporary source copy. Neither the upstream checkout nor the Go module cache is edited.

The lite build uses `ispx_lite` and `ispx_native` to select the precompiled-game entry point. The SDK compiles the application with `CompileHostPackage`, exposing the scene package to the guest. The local server appends `native.js` to the release loader in memory. It imports `javascript.js` for `syscall/js`, runs the application and links the guest to the same memory and function table. The server adds the binary `game.wasm` to an in-memory `game.zip`. The release and original XBP stay unchanged.

The host rejects distant pixel collisions using a radius around each costume pivot. Rotated or scaled costumes that might touch still use SPX pixel tests. Shape triggers bypass this shortcut. The SPX adapter packs long constant lists into Wasm data and specializes numeric comparisons only when the generated field types are unambiguous.

The adapter uses the host’s Go implementations for common XGo math selectors, string formatting and number parsing. Other math and formatting imports still go through the SDK. List access optimizations preserve index evaluation, Scratch coercion and out-of-range behavior. The browser dispatches hit tests against the current sprite pose and binds supported monitors to typed guest fields. Nonblocking broadcasts let the sender reach a yield point before listeners run. A repeated message restarts the receiver. Polling loops can continue on the next frame when they use three quarters of the engine's configured frame interval. An uncapped engine uses the default SPX script cadence.

The SPX adapter restricts optional source transformations to generated receiver shapes. A user-defined method, a shadowed selector or an unknown embedding can change call semantics. In those cases it keeps the ordinary call. These transformations and the following engine operations live in this repository. The go2wasm backend only sees Go types, SSA and the module ABI.

* **Audio.** SPX 4.0.4 Web loads MP3 files synchronously on first playback. The runner resolves the project's sound configs and primes each unique MP3 on a separate muted channel before the first update. It stops each request immediately and releases the channel. This moves decoding into startup and can increase time to first frame, including for unused sounds. WAVs still load on demand.
* **Stamps.** Consecutive stamps of the same sprite reuse a pen barrier and JS arguments. The runner submits each texture in order, including repetitions. The fast path requires pixel-aligned, unrotated PNGs at native scale. Effects, atlas regions, moving pens and other unsupported transforms use the ordinary SPX sprite path. Erases and other commands break a batch.
* **Timing.** The raw replay measures complete game draws. Long atomic script operations can still miss the frame budget. The runner preserves their order and does not skip work to meet a frame target.

The adapter is experimental. Random events, script timing, clone order, sound and unsupported monitor shapes can produce different outcomes. Use the [paired screenshot diagnostic](browser/README.md#check-gameplay) to review an interaction. A successful run indicates that a guest advanced and the browser drew frames. It cannot establish that the game can be played to completion.

## History

[History API](https://go-wyvern.github.io/go2wasm-bench/api/games-history.json) orders reports by the compiler commit timestamp. Select a game and any two measured commits to compare compilation, average FPS, P90 FPS, player bytes and Guest bytes. Only `browserCompile` supplies compilation times. A missing measurement leaves a gap in that series. Existing FPS and size measurements remain available.

Size history compares `game.wasm` bytes with Go source bytes generated by XGo. The suite ratio divides total Wasm bytes by total Go bytes across the same games. Incomplete commits leave gaps in the chart.

The first two archives (10c1d44 and 361e125) preserve only the Favorite entries from the original standalone attempt. Those builds stopped at an unavailable runtime symbol and have no paired browser timings. The linked comparison replays 136b50e with its original 255 slots and 28990f5 with the optional 4,095-slot layout. Both use identical adapter code and the same SPX 4.0.4 ixgo FPS sample. Each compiler has its own build and replacement-player run. Browser measurements include the sampled Chrome version and collection time.

The ad57f77 sample retains the same compiler backend as 28990f5. It changes the benchmark adapter's sprite startup order, custom procedure cancellation, list comparisons and restart handling. The ixgo FPS sample is shared across these measurements. On 30746682 the early adapter stopped the particle loop while rendering continued. Use the later run for comparisons involving this game. The three-second test includes startup and does not simulate player input.

SPX-derived code is distributed under the [Apache 2.0 license](adapter/LICENSE.spx). The player publishes approved Favorite scripts, assets and guest modules. The public archive omits original XBP archives and raw frame traces.
