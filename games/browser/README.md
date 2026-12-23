# SPX browser FPS sample

This Chrome benchmark checks the 54 Favorite projects in the [manifest](../../corpus/manifest.csv) using the [SPX 4.0.4 web release](https://github.com/goplus/spx/releases/tag/v4.0.4). The default uses the release **ixgo** player. A separate run can test a replacement player against the same engine and scripts. The [compiler benchmark](../README.md) runs separately. Use a trusted local corpus on a machine with WebGL support. The browser runner executes game code.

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
export SPX_REPLAY_DIR=/path/to/spxbench/e2e/testdata
node games/browser/measure.cjs "$work/web" "$work/xbp90" "$work/favorites.json" --replay-dir "$SPX_REPLAY_DIR"
```

Append a single Favorite ID, e.g. `30746682`, to test just that project. Choose a different output path for a single-project probe. A run replaces its JSON file after every project. Verify that all 54 rows are present before summarizing a full run.

On Apple silicon, an x64 Node process may launch Chrome under Rosetta. Use a native Node binary or point `CHROME_PATH` at an executable script containing the following two lines to select native Chrome.

```sh
#!/bin/sh
exec /usr/bin/arch -arm64 "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" "$@"
```

## Measure a replacement player

Build the [lite host and guest](../README.md#local-player) in `$work/lite`. Use a fresh copy of the same Web release for the go2wasm run.

```sh
cp -R "$work/web" "$work/replacement"
cp "$work/lite/ispx-lite.wasm" "$work/replacement/ispx.wasm"
cp "$work/lite/native.js" "$work/lite/javascript.js" "$work/replacement/"
node games/browser/measure.cjs "$work/replacement" "$work/xbp90" "$work/replacement.json" 30746682 --guest-dir "$work/lite" --native --auto --hz 60
```

The runner checks the other 21 release files against a combined SHA-256 fingerprint. The `--native` option loads the JS bridge for the go2wasm application host. With `--native --guest-dir`, the runner adds the raw `game.wasm` bytes to the in-memory archive. The SPX loader forwards them to `ispx_build`. For a full run, build the entire manifest and remove the numeric ID. Use the same `--auto --hz 60` parameters for the ixgo run.

No files are written to either input directory. The report records the player, host and guest byte sizes and SHA-256 values separately. Missing guests produce `guest_missing` without a frame rate. A missing host or unexpected release stops the run. A successful frame sample alone cannot prove which execution backend an alternative player used. Independently verify that player’s build and invocation before attributing results to it.

### Check a live build in local Chrome

Prepare the [hosted player](../README.md#build-the-hosted-player-locally) and an unmodified SPX release in `$work/web`. The following checks use a visible Chrome window. Leave it in the foreground during replay. Remove `SPX_HEADED` to use the default headless setup.

```sh
export SPX_HEADED=1
SPX_LIVE_DIR="$work/live" node games/browser/player.cjs "$work/play"
cp -R "$work/web" "$work/full"
cp "$work/play/ispx.wasm" "$work/play/javascript.js" "$work/play/native.js" "$work/full/"
node games/browser/measure.cjs "$work/full" "$work/xbp90" "$work/live.json" 30746682 \
  --native --guest-dir "$work/live" --auto --hz 60
node games/browser/measure.cjs "$work/full" "$work/xbp90" "$work/source.json" 30746682 \
  --native --source --auto --hz 60
```

The first command starts 30746682, switches to 257, returns to 30746682 and reloads. It checks live compilation, precompiled playback and the capture lab. When `SPX_LIVE_DIR` is set, it saves each Web Worker's actual output after checking every byte against the reference guest. The live page must never request that precompiled guest. The first replay uses the saved Worker output. The second serves the original source archive and rejects bundled modules. It checks that the original script reaches `ispx_build` and compiles inside the running Host. Both measure draws and logic updates only during the replay window. The public benchmark uses the same Host as the player with precompiled guests.

## SPX Replay

Use `--auto --hz 60` on both players to reproduce all 54 Runner workloads. The CLI defaults to 60 Hz. Use `--auto --hz 30` only to reproduce historical measurements. The [input changes](inputs.json) encode 20 SPXBench recordings, six edited recordings and 27 scripted playthroughs. [The sand and water generator](replay.cjs) supplies the last game. Each entry describes the action. The 30 Hz track uses the original input ticks. The 60 Hz track holds each state for two ticks, sends each edge once, doubles the measurement boundaries and keeps the final freeze tick separate. Both tracks cover the same amount of simulated time. SPX advances the simulation by the input timestep regardless of how fast Chrome runs. The [digest test](fps.test.mjs) covers the delivered inputs and timing metadata. A missing input fails collection. Playback errors and incomplete draws leave a gap. Historical no-input samples remain separate.

The harness sends each sequence from tick zero. `firstTick` and `lastTick` select the inclusive measurement window around gameplay. A recorded end can be cut before a results screen. For #1094936140 the native SPX prompt handles keyboard events outside the replay, so Playwright confirms it with Enter at `confirmTick` before timing starts. Scripted input can reproduce an action without reproducing a random game state. For example, #720243438 can start with a different number of balls across engines.

Supply a directory containing `<Favorite ID>/input-replay.json` files recorded with SPX. Use the same directory for both runs. The command stores an input digest and tick range in the report. Recordings stay local. Without a directory, only the bundled sand and water routine runs. A missing recording, an empty recording or a recording with only capture-key presses yields `no_replay` and no FPS. An invalid replay file stops collection.

For a quick test, use `node games/browser/measure.cjs "$work/web" "$work/xbp90" "$work/sand.json" 30746682`. [The input generator](replay.cjs) gives the intro 165 ticks, selects SAND and WATR twice each and drags across the same area. Timing starts on the first water stroke at tick 268. The final image must contain both colors inside the simulation, excluding the toolbar. This is a scripted workload. A local recording takes precedence over the scripted input, including for 30746682. Timing starts at the first button press or key other than the P capture marker. For a pointer-only recording, timing starts at the first move.

1. Each project gets a fresh 480 × 360 browser context in headless Chrome. The runner checks `maxFPS = 90`, loads the project with `initGame` and calls `startGame({input:{mode:'replay', data, captureKey:null}})`. An input tick advances the simulation by `fixedTimestep`. Real elapsed time comes from `performance.now()`.
2. After each completed SPX update the meter reads the current tick. It accepts at most one draw or blit to the default WebGL framebuffer per update. The first draw in the measurement window anchors the clock. Each later draw counts one completed frame interval. The last timing point is the penultimate tick, since SPX can pause on the final tick. A tick without output adds no draw. The meter independently records the completion time of every `OnEngineUpdate` in the measurement window and checks sequential tick numbers. Both backends use the same update and draw observations. Game-specific probes check activity separately.
3. Average FPS is 1,000 times the number of intervals divided by the elapsed milliseconds. P90 FPS uses the nearest rank of `1000 / intervalMs`. P90 frame time ranks the original intervals separately. The report builder verifies both values and the sum of the intervals.
4. The runner requires `waitInputSessionCompleted` to report completion, exhaustion and the correct frame count and final tick. Waiting for this notification and capturing the final screen happen outside the timed window. A timeout, blank canvas, missing boundary draw, crash or missing SPX update invalidates the sample. Matching input does not guarantee matching game state or visual output.
5. The report rejects pairs with different replay digests, timing windows, browser settings or engine builds. The history view compares only recordings matching the current game and workload. Missing samples leave gaps.

Use `--idle` instead of `--replay-dir` on both commands to reproduce the older startup baseline. This warms up for one second after the first frame and samples three seconds with no input. The site keeps these measurements under **No input**. A blank-canvas retry requires the same settings and unchanged game module, and cannot overwrite a valid measurement.

### Checking a specific regression

The manual [single-game comparison](../../.github/workflows/spx-pair.yml) builds two go2wasm main revisions with the same SPX adapter on one Linux runner. Enter a Favorite ID and two full compiler SHAs that support the native host. It rotates the two builds and stock ixgo through three 60 Hz trials. The run summary and artifact keep this experiment separate from the 54-game series.

For #329220332 the original 60 Hz recording steered after the first hit. Its sampling window included the menu. The adjusted recording keeps the original selection and moves the first dodge earlier. It samples three seconds of the chase, ticks 438–528 at 30 Hz and 876–1056 at 60 Hz. The probe checks the visible character and four lane changes without reading pixels. A hit, a title overlay or a missed change invalidates the trial. Select an older B commit to inspect the original workload. FPS comparisons require matching inputs.

### Reading the results

New `gameplay-v3` reports store three trials at 60 Hz in `runtime` and the shared input in `replay`. Historical `gameplay-v2` reports also carry the 30 Hz series in `runtime30` and `replay30`. Older archives keep their original timestep and have no inferred UPS. Use matching inputs and replay rates when comparing commits.

* `fps` measures WebGL submissions to the game canvas per wall second. `logicHz` is the number of SPX update intervals divided by the wall time between their first and last completions. `simulationSpeed = logicHz × fixedTimestep`. For example, 45 UPS at 60 Hz advances the game by 0.75 simulated seconds per real second.
* The SPX adapter forwards each engine update to `WaitNextFrame`. Timed waits use the engine’s compensated level clock directly. Ordinary loops follow the SPX redraw flag and update budget. An explicit `Sched` checks the long-running loop watchdog. `SchedNow` requeues a runnable task within the update unless the script budget is exhausted. The compiler and its runtime have no SPX clock.
* The [observers](probes.cjs) sample both engines without pixel reads during timing. #257 counts updates with a visible five-pixel fall of at least one number. #30746682 counts strokes completing the left border of the board. This is a board redraw count. It cannot certify that every physics step finished. `activityHz` divides either count by the measured logic window.

## Sand and water controls

The [manual workflow](../../.github/workflows/spx-profile.yml) uses current compiler main or a specified full compiler SHA with an existing Runner archive, then alternates ixgo and go2wasm in three rounds on a single Linux runner. Both modes use the same 60 Hz input path. All runs check for both sand and water. [Raw round summaries](https://go-wyvern.github.io/go2wasm-bench/api/sand-water.json) identify the player, module, input and compiler revisions. The profile is an independent experiment excluded from the per-commit comparison.

| Mode | Canvas | Input and clock |
| --- | --- | --- |
| `--pointer` | 480 × 360 | Normal game start. Dispatch mouse events to the canvas on wall time along the same path. A slower engine may sample fewer events. |
| `--auto --hz 60` | 480 × 360 | SPX fixed replay. Each engine update consumes a simulation tick. |

The archived 24c302e control used a separate 30 Hz script limiter during interactive play. The current player uses the same SPX loop scheduler for normal input and replay. `updateMeanMs` is wall time inside the synchronous `OnEngineUpdate` callback divided by the number of measured frames. It includes host calls. Subtracting that value from mean frame time leaves other engine work, rendering, browser scheduling and refresh waits. It cannot isolate GPU time. P90 frame time and the mean answer different questions about smoothness.

After timing, the player checks the 480 × 360 screenshot and counts yellow and blue pixels in the 376 × 218 interior at (52, 52). The `materialPixels` fields exclude the buttons and walls. These areas can reveal different simulation progress under identical input. They measure visible coverage, not particle counts. The stock SPX scheduler may suspend a long loop across multiple engine updates. An engine draw therefore does not guarantee a completed particle update.

To refresh the control panel, run the manual workflow and download the `spx-controls` artifact. The workflow validates every round and writes `sand-water.json`. Copy it to `data/sand-water.json` only after the corresponding compiler revision has a Runner archive. Pages cross-checks the engine, player, guest and input digests.

## Check gameplay

For a separate visual comparison, use the same recording and a fresh output folder on each side. This example compares a maze transition.

```sh
node games/browser/measure.cjs "$work/web" "$work/xbp90" "$work/ixgo-check.json" 211393717 \
  --replay-dir "$SPX_REPLAY_DIR" --capture-dir "$work/ixgo-shots"
node games/browser/measure.cjs "$work/replacement" "$work/xbp90" "$work/guest-check.json" 211393717 \
  --guest-dir "$work/build" --replay-dir "$SPX_REPLAY_DIR" --capture-dir "$work/guest-shots"
```

Check the input SHA-256 values before comparing matching `<id>-<tick>.png` files. The first measured tick, up to 30 capture markers (P), and the last measured tick provide checkpoints. The JSON marks this diagnostic as `screenshots` and omits FPS because synchronous readback disturbs frame timing. Use a separate run without `--capture-dir` for FPS. Keep local recordings and screenshots out of the published results.

### Fixed replay and scheduler time

The correctness runner uses SPX input replay at 60 Hz. SPX sets the logical
delta for scripts, timers and tweens from the replay. Audio also follows replay
ticks. This check never produces the FPS used for acceptance.

The default freezes Go time between updates. A fixture with a loop that runs
until its work deadline can set `"workClock":"host"` in `inputs.json`.
Both engines then use their own unmodified Go clocks. Only the SPX logical
delta and the audio timeline are fixed. Real work deadlines can produce
different scheduling decisions, so every frame and state must still match.
No reference timing or decisions are passed to the other engine.

For loops that depend on work deadlines and vary with host load, set
`"workClock":"virtual"`. Each Go clock read advances by 100 ns on both engines.
Each SPX tick moves that clock forward to at least the tick boundary. This
keeps cooperative waits finite and repeatable while simulation and audio
advance only at 60 Hz. The work clock option only affects fixed replay checks.
