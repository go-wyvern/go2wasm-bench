# Adding a Favorite to CI and Pages

The pinned bench commit defines the automatic SPX test set. Keep the complete corpus in `corpus/manifest.csv`. Each `data/game-reviews/<id>.json` admits one game. A failed or missing local review cannot add a game. The Go compatibility suites are independent.

1. Restore the selected project and measure it locally with the intended compiler and pinned SPX sources. Use three fresh browser pairs on identical generated Go. Check that `2 * median(wasmTotalMs) < median(ixgoTotalMs)` and `median(wasmMs) < median(ixgoMs)` and Guest bytes are at most five times the generated Go bytes. Measure setup separately and add it to compilation within each pair before taking the median. Capture three 60 Hz input replays per backend at maxFPS 90. The go2wasm FPS median must reach both 55 and ixgo.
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
4. Pages rechecks cloud measurements and local review fingerprints before showing a game. A result outside the cloud publication limits hides the game but leaves it in CI for monitoring. Changes to generated Go, Guest, Host, ixgo, engine or replay invalidate the publication review. Recheck those binaries locally before updating the record. Once the run is archived use `python3 -B scripts/publication.py check <compiler-sha> <id>` to inspect publication eligibility. Historical reports retain their original coverage.

Existing CI entries that passed the former pure compilation limit can stay under observation with
`monitoringFrom` set to an archived compiler SHA. Its explicit CI selection and all six fingerprints
must match. These records are excluded from Pages and player installation. Replace the entire
record after fresh local validation under the current limits.

## Cloud publication

First apply every strict local check above. Only the paired GitHub Actions results for
those exact binaries can use a 10% relative allowance. Use the original three-run medians,
before display rounding. The limits are inclusive.

| Metric | Local review | Pages limit in CI |
| --- | --- | --- |
| First build including setup | < 50% of ixgo | ≤ 55% of ixgo |
| Compile only | < 100% of ixgo | ≤ 110% of ixgo |
| Gameplay FPS | ≥ 55 and ≥ ixgo | ≥ 55 and ≥ 90% of ixgo |

Size, input, successful completion, fixed-clock correctness, and artifact fingerprints
remain mandatory. A monitoring entry cannot publish. The API retains strict
`publication.measured` for the whole CI set. The `publication.withinTolerance` map
lists only published games that needed the allowance and names each affected metric
(`total`, `compile`, or `fps`). The public strict count is `published` minus the number
of entries in that map. The dashboard and player show the original timings and FPS.
