# Favorite game benchmarks

[Compare a game across commits](https://go-wyvern.github.io/go2wasm-bench/games.html?game=30746682#game-history) · [Play online](https://go-wyvern.github.io/go2wasm/showcase.html?game=30746682) · [Browser measurement](browser/README.md)

The [manifest](../corpus/manifest.csv) defines the 54 Favorite projects. The benchmark uses the SPX 4.0.4 Web release. Only `ispx.wasm` changes between players. Both players read a copy of each XBP with `assets/index.json` set to `"maxFPS": 90`. The original archive stays intact.

## Hosted player

[Choose a Favorite](https://go-wyvern.github.io/go2wasm/showcase.html?game=30746682), open the online player and press **Start**. Each project uses the same SPX 4.0.4 renderer and replacement `ispx.wasm`. The selected ZIP contains its own `game.wasm` and assets. The player uses project-relative URLs and forwards the precompiled guest directly to `ispx_build`.

To prepare authorized demos from the artifacts in the next section, list the approved game IDs explicitly.

```sh
python3 games/static.py "$work/web" "$work/run/xbp90" "$work/run/build" \
  "$work/play" 30746682 766263554 --release "$work/release" > "$work/favorite.sha256"
```

The packager accepts only Favorite IDs. It writes a shared player and one archive per ID, with a 90 FPS cap, allowlisted asset formats and a compiled guest. Release archives contain the player in `favorite-00.zip` and game bundles in the other numbered ZIPs. Pages checks every archive against [the recorded digests](favorite.sha256) before extraction. When publishing a new set, update the pinned compiler commit in the Pages workflow and the digests together. The release tag uses the first seven digits of the compiler commit.

After unpacking the complete release, run the same installation step locally.

```sh
python3 -B games/static.py --install-player "$work/play" ad57f778aabd0ee2754c98e3c329ce93054c5cfa
```

The installer keeps the SPX debugging controls at `lab.html` and installs the [player UI](player) at `index.html`. The generated `catalog.json` reports uncompressed module sizes from the released files. Go → Wasm build time is the median recorded for the pinned compiler revision, including archived reports. The value is null when the revision, SHA-256 digests or module sizes do not match. Online playback loads precompiled modules, so browser startup and frame measurements are separate from the compiler benchmark.

The live meter counts at most one draw to the default WebGL framebuffer per SPX update, and only when the Guest has advanced. It samples once per second. The graph retains 30 samples and the dashed line marks 60 FPS. The session average excludes pauses and time spent on a hidden tab. Startup runs from the play request to the first measured draw. It includes loading the renderer, host and guest. These numbers vary with input, the device and browser caching. The separate benchmark page uses the controlled idle workload described below.

Run `node --test games/browser/fps.test.mjs` with Node.js 22.7+ to check frame counting, and `python3 -m unittest discover -s scripts` to check release metadata.

## Reproduce

Use Go 1.26.0, a C toolchain for the desktop SPX dependencies, Python 3.10+, Node.js 22+, Chrome and WebGL. [Convert the private corpus](../corpus/README.md) into `$work/xbp`, then use the same shell at the repository root. The download is the official [SPX Web runtime](https://github.com/goplus/spx/releases/tag/v4.0.4).

```sh
curl -fL https://github.com/goplus/spx/releases/download/v4.0.4/spx_web.zip -o "$work/spx_web.zip"
echo "335d3112ec3257294f194e06489f9a3c10bfae336d44129ca9ac2e3d58285a17  $work/spx_web.zip" | shasum -a 256 -c -
unzip -q "$work/spx_web.zip" -d "$work/web"
npm install --prefix "$work/tools" --no-save playwright-core@1.66.1
export NODE_PATH="$work/tools/node_modules"
export CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
sh games/benchmark.sh "$work/xbp" "$work/web" "$work/run"
```

Pass an optional fourth argument with a full go2wasm commit SHA to measure a new revision without editing the pinned dependency. Use a fresh work directory on every run. The builder refuses to mix new Guests with existing game binaries. The command updates `data/games.json` locally and archives the preceding report by compiler SHA in `data/games-history/`. Rerunning a revision replaces its current sample. The script never pushes or publishes. Review the JSON before committing. The games require local files and are measured separately from public compiler CI.

### Local player

To run without the benchmark, build the local artifacts once. Skip the first four lines if the benchmark already populated `$work/run`.

```sh
python3 games/prepare.py "$work/xbp" "$work/run/xbp90"
(cd games && CGO_ENABLED=1 GOTOOLCHAIN=go1.26.0 go run -tags go2wasm_wide . \
  -xbp "$work/run/xbp90" -out "$work/run/build" -runs 1 > "$work/run/compiled.json")
sh games/runner/build.sh "$work/run/build"
python3 games/serve.py --web "$work/web" --xbp "$work/run/xbp90" --build "$work/run/build"
```

Open the [demo catalog](https://go-wyvern.github.io/go2wasm/showcase.html?game=30746682), choose an ID and select a player. Alternatively open [go2wasm](http://127.0.0.1:18747/30746682/) or [ixgo](http://127.0.0.1:18747/30746682/ixgo/) and press Start. The server binds only to loopback. It can also prepare a 90 FPS copy in memory when pointed at original archives. Use only trusted game files. Code that shares a host's Wasm memory can modify its state.

## What is measured

* **Host bytes** compare raw `ispx.wasm` files. The ixgo file is the distributed player (Go 1.26.5). The replacement is built locally with Go 1.26.0, `-trimpath -ldflags='-s -w'` and includes the go2wasm host. Do not add `hostBytes` a second time. Both players load the same separate `engine.wasm`. The replacement loads precompiled scripts and omits the in-browser XGo and ixgo compiler. Its size includes that difference in capabilities.
* **Compile milliseconds** use a fresh process per XBP. Duplicate script paths use their final entry. `xgobuild.BuildFSDir` runs once. Both measurements start with the same generated Go source. The ixgo path calls `LoadFile` and `NewInterp`. The go2wasm path compiles the scripts and SPX bindings into a Guest against an existing Host. Each backend discards a warm-up and reports the median of three runs. Loading the archive, extracting costume names, compiling the common Host, validating with wazero and writing results are outside those intervals. Failures stay out of the timing charts. These are desktop build times.
* **Game bytes** count the full validated Guest, including the adapter and sprite metadata. Assets, the common host and the transport envelope are excluded. ixgo builds an in-memory interpreter and produces no per-game Wasm.
* **Average FPS** counts WebGL submissions after distinct SPX updates, after one second of warm-up over a three-second idle sample in headless Chrome at 480 × 360. The denominator is actual elapsed time. Scores at or above 60 meet the average target. The summary weights each game equally. A menu or intro can be the sampled scene.
* **P90 FPS** uses the 90th percentile of instantaneous FPS between consecutive valid draws. The separate `frameTimeP90Ms` measures the slower end of the frame-time distribution. The report builder recalculates both from local intervals. A high FPS percentile does not establish a 60 FPS minimum. The replacement also requires guest dispatch to keep advancing. This is a startup and frame-delivery test. Gameplay, interaction and visual equivalence require separate checks.

## Execution path and limitations

The [adapter](adapter) compiles a shared Wasm scene and Scratch value library. Each guest retains the XGo-generated game and event handlers. It uses typed registration, list initializers split to fit browser limits, and a portable subset of SPX calls. The [runner](runner) uses SPX v4.0.4 and its normal `ispx_build`, `ispx_start` and `ispx_stop` browser entry points. The build adds sprite and pen hooks to a temporary source copy. Neither the upstream checkout nor the Go module cache is edited.

The replacement embeds `host.wasm` and instantiates the guest through the browser WebAssembly API. It verifies that the linked modules share a memory and function table. The Go SPX driver remains separate and exchanges snapshots, input, queued operations and display events with them. The stock loader forwards JSON files, so the server carries the guest as base64 in `go2wasm.json` inside a local `game.zip`. The original loader and game files are preserved on disk.

The adapter is experimental. Collision bounds, suspended events, clone timing, input and sound can differ from native SPX. Reflection-based variable monitors can be missing. Compiler success and a nonblank canvas alone do not prove that every script behaves identically.

## History

[History API](https://go-wyvern.github.io/go2wasm-bench/api/games-history.json) orders reports by the compiler commit timestamp. Select a game and any two measured commits to compare compilation, average FPS, P90 FPS, player bytes and Guest bytes. Missing values leave gaps. Commits without a local run have no data point.

The first two archives (10c1d44 and 361e125) preserve only the Favorite entries from the original standalone attempt. Those builds stopped at an unavailable runtime symbol, so they contribute ixgo compilation results only. The linked comparison replays 136b50e with its original 255 slots and 28990f5 with the optional 4,095-slot layout. Both use identical adapter code and the same original SPX 4.0.4 browser sample as the ixgo control. Each compiler has its own build and replacement-player run. Browser measurements include the sampled Chrome version and collection time.

The ad57f77 sample retains the same compiler backend as 28990f5. It changes the benchmark adapter's sprite startup order, custom procedure cancellation, list comparisons and restart handling. The ixgo browser sample is shared across these measurements. On 30746682 the early adapter stopped the particle loop while rendering continued. Use the later run for comparisons involving this game. The three-second test includes startup and does not simulate player input.

SPX-derived code is distributed under the [Apache 2.0 license](adapter/LICENSE.spx). Source files, original XBP archives and raw browser traces stay local. Only compiled game modules and assets approved for distribution are used by the online player.
