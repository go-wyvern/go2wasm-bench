# Adding a Favorite to Pages

Use one reviewed file per game. The full CI suite and its archives always retain all Favorites. For an existing successful CI report the publication step can run independently of compilation and replay.

1. Run the following command from the bench root with the full compiler SHA and numeric game ID. It prints the exact input and binary fingerprints and the inclusive tick interval. A nonzero exit means that a required measurement or review is missing or failed.

   ```sh
   python3 -B scripts/publication.py check "$compiler" "$game"
   ```

2. Check the measured targets in the archived report. Compare three paired first compilations after setup. The go2wasm compile median must be strictly below half of ixgo. Setup time and the combined total are reported separately and do not decide publication. Guest bytes must be at most five times the generated Go bytes. Both backends must complete matching 60 Hz input replays with maxFPS 90. Real-time go2wasm FPS must reach both 55 and ixgo.
3. Test that game locally against the exact binaries and input. Use the same seed and viewport on both engines. Compare every rendered frame and observable game state at each corresponding tick using fixed 1/60-second logic steps. Include the first and last observed ticks. Exercise real-time input separately and check for runtime errors. Normal CI FPS and sampled screenshots cannot establish frame equality.
4. Once verified, record the local comparison in `data/game-reviews/<id>.json`. Keep the comparison log or artifact with the review. The record is a human attestation of the local checks. Pages matches its fingerprints and checks coverage and performance. It does not perform the local frame comparison.

| JSON field | Value from local verification |
| --- | --- |
| `identity` | Object with `id` and SHA-256 fields `go`, `guest`, `host`, `ixgo`, `engine` and `replay`. Compare local digests against the command output. |
| `fixedHz`, `sameSeed` | Logic frequency of 60 and whether both seeds matched |
| `firstTick`, `lastTick` | Inclusive start and end of the complete replay window |
| `matchingFrames`, `matchingStates` | Counts of corresponding pixel-identical frames and equal states. Both must equal `lastTick - firstTick + 1` with no missing observations. |
| `stateFields` | Nonempty array naming the observed game variables or properties |
| `realTimeInputOK`, `noRuntimeErrors` | Booleans confirming that gameplay responded to input, kept rendering and completed without errors |

5. Run the same check again, then `python3 -B -m unittest discover -s scripts`. Commit the single new or updated record after reviewing it. The Page workflow on main restores the exact measured build, filters its player files and verifies the resulting Guest bytes. If that build artifact has expired, obtain a new verified SPX run first.

Changes to tested binaries, generated source, engine or input invalidate that game's old review. Any cloud regression also removes it from the next release. Adding a game does not require editing the workflow or other review files.
