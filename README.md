# go2wasm-bench

[中文](README_ZH.md) · [Benchmarks](https://go-wyvern.github.io/go2wasm-bench/) · [SPX comparison](https://go-wyvern.github.io/go2wasm-bench/games.html) · [go2wasm](https://github.com/go-wyvern/go2wasm)

This repository runs Go 1.26.0 compatibility tests, measures saved WebAssembly modules and compares ixgo and go2wasm in browser Web Workers. Each archived report identifies its compiler commit and platform.

## Reproduce

Keep the two repositories next to one another. Run these commands here with Go 1.26.0, Python 3.10+ and a POSIX shell.

```sh
sh scripts/test-go.sh ../go2wasm
python3 scripts/packages.py ../go2wasm out/packages.json
sh scripts/test-go.sh ../go2wasm audit
python3 scripts/summary.py out "$(git -C ../go2wasm rev-parse HEAD)"
```

- The runner copies the compiler into a temporary directory to exercise the exact internal package resolver. It verifies the checksum of the Go release and extracts only the fixtures. Set `GO2WASM_GO_TEST` to a trusted Go 1.26.0 source tree's `test` directory to skip the download. Use a full toolchain with `src/all.bat`.
- The [suite](suite/upstream_test.go) preserves the original test selection, build constraints, timeouts and comparison rules. It records failures even when the regression check fails. A passing `// run` program matched expected output. Three programs take early returns or limited error paths. See [scope and limitations](https://go-wyvern.github.io/go2wasm/compatibility.html).
- The [standard library audit](suite/audit.go) compiles a blank import of each of 176 public `js/wasm` packages, then calls `Engine.Run` with an empty `main`. It records passes, unavailable packages and failures in `stdlib.csv`. Only successful probes contribute to median Wasm size and run time. The example suite checks output separately.
- The [seven open-source wrappers](packages/) run a native self-check and then the same check in saved Wasm. Package versions and checksums are pinned. Byte counts include the wrapper and linked runtime. gzip uses level 9.
- [Prepare the local corpus](corpus/README.md) and [run the game benchmarks](games/README.md). The report JSON contains only measurements, identifiers, input digests and diagnostic labels. The 54 Favorite games use SPX 4.0.4 with maxFPS set to 90. The Go builder generates reference modules and validates the output. Chrome measures compilation and replay FPS. Each archived run records its compiler revision and browser version.

## Trends by commit

The [charts](https://go-wyvern.github.io/go2wasm-bench/?lang=en#trends) track go2wasm commits. Choose single-file runs, compile-only cases, standard library examples or [package initialization](https://go-wyvern.github.io/go2wasm-bench/?lang=en&workload=stdlib#trends). Select a commit or use the arrow buttons to inspect the measurements. Compile-only cases have a size trend only. The short SHA links to the source change.

- Size is the raw Wasm byte count. One KiB is 1024 bytes.
- The timer surrounds `Engine.Call`. It includes Wasm loading, engine compilation, instantiation, initialization and execution. It excludes Go source compilation, CLI startup, reading the module file and checking the result.
- Each official fixture runs once. The CSV column `run_ns` is populated only for passing executions. Each point shows the median of those samples. Compile-only and failed rows carry no time. Package probes warm up once and take the median of three `Check` calls on the same Wasm bytes. JSON fields `medianRunMs` and `runMs` use milliseconds.
- Gaps indicate missing measurements. Remeasured points link to a separate run. They include only cases passing both times with equal Wasm byte counts and matching package versions. `timed` counts matched samples. Runner load and changes in the passing set can affect comparisons. SPX measurements have a separate [methodology](games/README.md).

To measure an existing Linux archive, dispatch the Benchmark workflow in this repository with the full compiler SHA. Download its `benchmark-<SHA>` artifact and pass the extracted directory to `python3 scripts/replay.py <directory> <run-id>`. The script writes only `reports/<SHA>/timings.json` and preserves the original report. Rebuild with `python3 scripts/site.py`.

To measure only standard library imports and initialization on an archived Linux commit, select `audit_only` when running Benchmark. Download `suite-audit` and run `python3 scripts/replay.py --audit <directory> <run-id>`. The CSV and run ID stay under `reports/<SHA>/audit/`. The site prefers original CI data when available.

## SPX games in the browser

[Choose a game and two compiler commits](https://go-wyvern.github.io/go2wasm-bench/games.html?game=30746682#game-history) to compare **ixgo Go → interp** with **go2wasm Go → Wasm**. Each game runs through three paired builds. In each round, XGo generates one Go source file for both backends. They run sequentially in fresh Web Workers, alternating which backend starts first. The page shows the median for each backend. XGo → Go is timed separately.

- **Including dependencies** is the default. Each round includes SPX context initialization for ixgo and guest dependency preparation for go2wasm.
- **[After setup](https://go-wyvern.github.io/go2wasm-bench/games.html?game=30746682&build=ready#game-history)** compares `LoadFile` and `NewInterp` with compiling the game against prepared dependencies. Both views exclude Worker startup.

Changing the timing scope updates the overview, sort order, game table and charts together. [History](https://go-wyvern.github.io/go2wasm-bench/api/games-history.json) leaves gaps where a commit lacks browser measurements for the selected scope. Available average FPS, P90 FPS and `ispx.wasm` and `game.wasm` sizes remain visible.

The [SPX workflow](https://github.com/go-wyvern/go2wasm/actions/workflows/spx.yml) runs only [locally qualified Favorites](data/game-reviews/README.md) on GitHub-hosted Linux runners for each commit on the first-parent history of `go2wasm/main`. New runs use 60 Hz. The history view retains earlier 30 Hz readings. Both engines for a given game share one runner and use the original 480 × 360 canvas. The report times WebGL draws (FPS) and completed SPX updates (UPS) separately. UPS divided by the replay rate gives simulated seconds per wall second. Chrome uses software WebGL. The [history view](https://go-wyvern.github.io/go2wasm-bench/games.html?env=runner&game=30746682#game-history) uses GitHub Actions measurements only.

[Local Chrome](https://go-wyvern.github.io/go2wasm-bench/games.html?env=local#comparison) shows measurements by compiler commit with overview and per-game charts. Both environments show Prepare, Compile and median FPS. Each engine takes the median of three trials per game, then the median across paired games. Earlier multi-version samples remain available with per-game revisions. They stay outside both commit histories.

Use `python3 scripts/local-chrome.py` to [measure the latest archived compiler and publish](games/README.md#local-chrome) or pass a compiler SHA. The script rejects a second submission for the same compiler. It leaves the Runner archive and playable modules unchanged.

Both engines run the full recording three times. The chart shows the median draw rate and the range across those trials. The other measurements come from that median trial. The go2wasm host also reports allocations, bytes allocated, collections and time spent in GC. Older runs without counters leave gaps.

[SPX Replay](games/browser/README.md#spx-replay) now covers all 54 games with 20 recorded sequences, six edited recordings and 28 scripted playthroughs. The two players receive identical inputs and measurement windows. A failed replay leaves a gap. Random events can still change gameplay. The separate [sand and water experiment](https://go-wyvern.github.io/go2wasm-bench/api/sand-water.json) compares normal mouse input with fixed playback on one Runner. Its results stay out of the commit series.

[Play a precompiled guest](https://go-wyvern.github.io/go2wasm-bench/play/?game=30746682&lang=en) or [compile it live](https://go-wyvern.github.io/go2wasm-bench/play/?game=30746682&mode=source&lang=en). Below the player, **Compare in this browser** runs the same three rounds on your device. The result stays local. All 54 Favorite games include their SPX scripts. See the [timing protocol and setup guide](games/README.md).

## CI and report API

The compiler's [CI](https://github.com/go-wyvern/go2wasm/actions/workflows/ci.yml) calls the pinned [reusable workflow](.github/workflows/benchmark.yml) on every run. GitHub executes it in the caller's run with read-only repository access. The import audit requires at least 67 passes and no failures among available packages. Four jobs test the exact checkout, then the workflow returns the commit, run count and artifact ID. CI downloads the matching artifact, checks the SHA and requires 946/946 passing runs. The reports stay on the caller's Actions run for 30 days. Pin the same benchmark commit in both `uses` and `revision` when updating the suite.

The [Page workflow](.github/workflows/pages.yml) publishes the latest smoke-tested Host and Guests from a main-branch SPX build. It checks for updates every ten minutes and on bench pushes. It verifies the build, source revisions and file hashes without running games. The [player catalog](https://go-wyvern.github.io/go2wasm-bench/play/catalog.json) records the playable compiler in `commit` and the latest measured compiler in `benchmarkCommit`. Player timings appear only for the matching build.

[Benchmark collection](.github/workflows/measurements.yml) runs twice hourly or on manual request. It validates paired Go and SPX reports, reuses checks for identical binaries, inputs and verification code, and archives results after correctness checks. Pages picks up that archive independently and keeps the newer player if measurements arrive out of order. Run `python3 scripts/site.py --published` to render the archived pair and `python3 -m unittest discover -s scripts` to test report handling offline.

[Latest report](https://go-wyvern.github.io/go2wasm-bench/api/latest.json) · [History](https://go-wyvern.github.io/go2wasm-bench/api/history.json) · [Fixtures](https://go-wyvern.github.io/go2wasm-bench/api/testdir.csv) · [Library examples](https://go-wyvern.github.io/go2wasm-bench/api/examples.csv) · [Library imports and initialization](https://go-wyvern.github.io/go2wasm-bench/api/stdlib.csv) · [Packages](https://go-wyvern.github.io/go2wasm-bench/api/packages.json) · [Games](https://go-wyvern.github.io/go2wasm-bench/api/games.json)

The Shields endpoints [benchmark](https://go-wyvern.github.io/go2wasm-bench/api/benchmark.json) and [wasm](https://go-wyvern.github.io/go2wasm-bench/api/wasm.json) show matching single-file runs and the median size of their Wasm modules.
