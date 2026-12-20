# SPX browser FPS sample

This optional local measurement runs the 54 Favorite projects in the [manifest](../../corpus/manifest.csv) using the [SPX 4.0.4 web release](https://github.com/goplus/spx/releases/tag/v4.0.4). The default uses the release **ixgo** player. A separate run can test a replacement player against the same engine and scripts. The [compiler benchmark](../README.md) runs separately. Use a trusted local corpus on a machine with WebGL support. The browser runner executes game code.

## Reproduce

[Convert the archives](../../corpus/README.md) first. Keep the same shell and run these commands from the benchmark repository root. Use Node.js 22 or newer, a native Chrome build and a clean directory for the runtime. The example uses macOS.

```sh
curl -fL https://github.com/goplus/spx/releases/download/v4.0.4/spx_web.zip -o "$work/spx_web.zip"
echo "335d3112ec3257294f194e06489f9a3c10bfae336d44129ca9ac2e3d58285a17  $work/spx_web.zip" | shasum -a 256 -c -
unzip -q "$work/spx_web.zip" -d "$work/web"
npm install --prefix "$work/tools" --no-save playwright-core@1.66.1
export NODE_PATH="$work/tools/node_modules"
export CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
python3 games/prepare.py "$work/xbp" "$work/xbp90"
node games/browser/measure.cjs "$work/web" "$work/xbp90" "$work/favorites.json"
```

Append a single Favorite ID, e.g. `30746682`, to test just that project. Choose a different output path for a single-project probe. A run replaces its JSON file after every project. Verify that all 54 rows are present before summarizing a full run.

On Apple silicon, an x64 Node process may launch Chrome under Rosetta. Use a native Node binary or point `CHROME_PATH` at an executable script containing the following two lines to select native Chrome.

```sh
#!/bin/sh
exec /usr/bin/arch -arm64 "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" "$@"
```

## Measure a replacement player

Unpack the same Web release into a second directory and replace only `ispx.wasm`. Leave `game.zip`, the loader, JS support files, engine and lab files as shipped. Provide a separate local directory containing `host.wasm` and `<id>.wasm` files. Use a different report path for this run.

```sh
unzip -q "$work/spx_web.zip" -d "$work/replacement"
cp "$work/build/ispx.wasm" "$work/replacement/ispx.wasm"
node games/browser/measure.cjs "$work/replacement" "$work/xbp90" "$work/replacement.json" --guest-dir "$work/build"
```

The runner checks all 21 other release files against a combined SHA-256 fingerprint. With `--guest-dir` it uses the release’s `fflate.js` to add a root `go2wasm.json` to the in-memory `game.zip` response. The `guest` field contains the game module in standard padded base64. The replacement player embeds the common host. Existing XBP entries are preserved. The original `GameRunner.buildGame` forwards this JSON alongside other `.json` and `.spx` files to `window.ispx_build`. The replacement player must understand this contract. It must also support the same runtime lifecycle and SPX update events.

No files are written to either input directory. The report records the player, host and guest byte sizes and SHA-256 values separately. Missing guests produce `guest_missing` without a frame rate. A missing host or unexpected release stops the run. A successful frame sample alone cannot prove which execution backend an alternative player used. Independently verify that player’s build and invocation before attributing results to it.

## What the numbers mean

- In the default run, the tool checks the SHA-256 of both release Wasm binaries. The 49,536,784-byte `ispx.wasm` is the common player built from `github.com/goplus/spx/v4/cmd/ispx` with Go 1.26.5, ixgo v1.2.6 and `GOOS=js GOARCH=wasm CGO_ENABLED=0`. The 32,872,915-byte `engine.wasm` is a separate dependency. Neither size is a per-game output.
- One headless Chrome instance processes the projects in order. Each project gets a fresh browser context and a 480 × 360 viewport with device scale factor 1. A loopback server supplies the release runner and local XBP as `game.zip` with the optional module bundle described above. Browser requests to other origins are blocked. Game sources, screenshots and assets stay out of the JSON.
- The runner loads the archive with the release's `fflate.js`, then calls `initGame` and `startGame` after engine startup. It sends no keyboard, mouse or replay input and reads `maxFPS` from the prepared archive (90 for both players). Startup screens and menus can be part of the sample.
- The counter observes the return of `gdspx_dispatch("OnEngineUpdate", ...)` and WebGL draw or blit submissions to the game canvas's default framebuffer. It counts at most one such frame per completed update. Offscreen draws, fixed updates and browser refresh callbacks alone do not count.
- After the first observed frame, the tool warms up for one second and measures for three seconds with `performance.now()`. The actual elapsed time can exceed three seconds if the main thread is busy. `updates` counts completed engine updates in this window. `frames` counts eligible submissions in that window. A submission can correspond to the last update before the start. The final update may be drawn after the window ends. `fps = 1000 × frames / elapsedMs`.
- Record `performance.now()` immediately after each eligible draw. For consecutive submissions separated by Δ milliseconds, the instantaneous FPS is `1000 / Δ`. Sort the samples and take rank `ceil(0.9 × (frames − 1))`, starting at 1. Independently sort the original intervals for `frameTimeP90Ms`. A high P90 FPS reflects the faster frames. It gives no guarantee of a steady frame rate. The local report retains the intervals. The public report verifies both percentiles and keeps only aggregates.
- After timing, the runner checks for a nonuniform image and a live game. It retries the image check up to three times at 500 ms intervals to accommodate fades. A solid-color scene can therefore be rejected even when intended. The counter measures engine frames submitted for drawing. It cannot verify physical display refresh, distinct pixel changes, the script's loop rate or performance under active gameplay.
- For the replacement, the guest dispatch counter must also advance during the window. This checks the scheduler independently of WebGL and cannot guarantee individual handlers are correct. Only rows with `status: "ok"` include timings. A failed build, exit, crash, missing frame, blank canvas, lost context or timeout yields a status and no FPS. Keep these projects in the coverage denominator and exclude them from FPS statistics. The runner waits up to five seconds for the first frame and limits each page test to 25 seconds.

If the compositor returns a blank canvas after the image checks, a single fresh Chrome run can verify that ID. Pass the single-project JSON to `report.py --retry PATH` alongside the original reports. The script checks the player, benchmark settings and Guest digest. It accepts a successful repeat only for a blank first sample, preserves the original status and new timestamp, and rejects attempts to replace a valid measurement.
