# Adding a Favorite to CI and Pages

The pinned bench commit defines the automatic SPX test set. Keep the complete corpus in `corpus/manifest.csv`. Each `data/game-reviews/<id>.json` admits one game. A failed or missing local review cannot add a game. The Go compatibility suites are independent.

1. Restore the selected project and measure it locally with the intended compiler and pinned SPX sources. Use three fresh browser pairs on identical generated Go. Check that `median(wasmTotalMs) <= median(ixgoTotalMs) or median(wasmTotalMs) < 300` and `median(wasmMs) < median(ixgoMs)` and Guest bytes are at most five times the generated Go bytes. Measure setup separately and add it to compilation within each pair before taking the median. Capture three 60 Hz input replays per backend at maxFPS 90. The go2wasm FPS median must reach 55. For values up to and including 58 it must also match or exceed ixgo.
2. Use the same replay input, seed and viewport. Check every tick from the first draw through the last update for identical pixels and observable game state at fixed 1/60-second logic steps. Check real-time input and runtime errors separately. Keep the comparison log. Record the results in a new file using [211393717](211393717.json) as an example. `part` is the two-digit release archive containing `games/<id>.zip`. Include the actual measurements and the following fields.

| JSON field | Value from local verification |
| --- | --- |
| `identity` | Object with `id` and SHA-256 fields `go`, `guest`, `host`, `ixgo`, `engine` and `replay`. Compare local digests against the command output. |
| `fixedHz`, `sameSeed` | Logic frequency of 60 and whether both seeds matched |
| `firstTick`, `lastTick` | Inclusive start and end of the complete replay window |
| `matchingFrames`, `matchingStates` | Counts of corresponding pixel-identical frames and equal states. Both must equal `lastTick - firstTick + 1` with no missing observations. |
| `stateFields` | Nonempty array naming the observed game variables or properties |
| `realTimeInputOK`, `noRuntimeErrors` | Booleans confirming that gameplay responded to input, kept rendering and completed without errors |

3. Check the planned list with `python3 -B scripts/ci_games.py /tmp/spx-reviewed.csv`. It prints the selected archives. Inspect the CSV and run `python3 -B -m unittest discover -s scripts`. Push bench first and update both reusable workflow references and revision inputs in the compiler to that bench commit. The automatic SPX workflow builds and measures only this list. A missing game, duplicate row or wrong archive fails the run.
4. Pages admits a new game only when the current binaries match the review and the cloud results meet the first-release limits. After a successful deployment, the Page workflow records the game ID and deployment run in [published-games.json](../published-games.json). The initial entries come from verified deployments [50975093019](https://github.com/go-wyvern/go2wasm-bench/actions/runs/50975093019) and [50982656525](https://github.com/go-wyvern/go2wasm-bench/actions/runs/50982656525). CI membership and archived measurements alone never confer publication history.
5. For a previously published game, update the review when the project or replay changes. Keep the real measurements even if performance has regressed. Pages can reuse matching correctness evidence. For changed binaries with the same replay it compares the new Guest and Host against the reference in Chrome, using the complete fixed-clock pixel and sprite state sequences. The extra check only runs when needed and supplies no timings. A failed runtime or replay excludes the game while leaving the deployment record intact. A later correct result restores it automatically. An unverifiable artifact stops deployment.
6. Run `python3 -B scripts/publication.py check <compiler-sha> <id>` for the archive-only decision. A pending replay requires the verified CI build and Web release. The Page workflow uses `plan` to select downloads and `stage --work` to recheck changed binaries before installing the final roster. Review files, pending lists and deployment records stay outside the published site.

A legacy review marked `monitoringFrom` stays in CI only. Its original inputs and binaries must match the specified archived compiler SHA. Replace the entire review after validating the current binaries.

## Cloud publication

First apply every strict local check above. Only the paired GitHub Actions results for
those exact binaries can use a 10% relative allowance. Use the original three-run medians,
before display rounding. CI relaxes relative limits only. The absolute thresholds stay unchanged.

| Metric | Local review | First release in CI |
| --- | --- | --- |
| First build including setup | ≤ ixgo or < 300 ms | ≤ 110% of ixgo or < 300 ms |
| Compile only | < 100% of ixgo | ≤ 110% of ixgo |
| Gameplay FPS | ≥ 55 and (≥ ixgo or > 58) | ≥ 55 and (≥ 90% of ixgo or > 58) |

The initial size limit is five times the generated Go bytes. Subsequent performance or size misses remain visible. The API keeps `publication.measured` for the strict count across all CI games. Among displayed games, `withinTolerance` lists games inside first-release limits with at least one missed strict target. The disjoint `belowTarget` map lists games outside those limits. Both name the affected strict targets using `total`, `compile`, `fps` or `size`. Subtract the two map lengths from `published` for the strict count among displayed games. All figures come from the latest matching CI report.
