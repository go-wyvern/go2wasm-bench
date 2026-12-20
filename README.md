# go2wasm-bench

[中文](README_ZH.md) · [Benchmarks](https://go-wyvern.github.io/go2wasm-bench/) · [SPX comparison](https://go-wyvern.github.io/go2wasm-bench/games.html) · [go2wasm](https://github.com/go-wyvern/go2wasm)

This repository runs Go 1.26.0 compatibility tests, measures saved WebAssembly modules and compares the compiler stages of local SPX games. Each archived report identifies its compiler commit and platform.

## Reproduce

Keep the two repositories next to one another. Run these commands here with Go 1.26.0, Python 3.10+ and a POSIX shell.

```sh
sh scripts/test-go.sh ../go2wasm
python3 scripts/packages.py ../go2wasm out/packages.json
python3 scripts/summary.py out "$(git -C ../go2wasm rev-parse HEAD)"
sh scripts/test-go.sh ../go2wasm audit
```

- The runner copies the compiler into a temporary directory to exercise the exact internal package resolver. It verifies the checksum of the Go release and extracts only the fixtures. Set `GO2WASM_GO_TEST` to a trusted Go 1.26.0 source tree's `test` directory to skip the download. Use a full toolchain with `src/all.bat`.
- The [suite](suite/upstream_test.go) preserves the original test selection, build constraints, timeouts and comparison rules. It records failures even when the regression check fails. A passing `// run` program matched expected output. Three programs take early returns or limited error paths. See [scope and limitations](https://go-wyvern.github.io/go2wasm/compatibility.html).
- The [seven open-source wrappers](packages/) run a native self-check and then the same check in saved Wasm. Package versions and checksums are pinned. Byte counts include the wrapper and linked runtime. gzip uses level 9.
- [Prepare the local corpus](corpus/README.md) and [run the game benchmarks](games/README.md). The public data contains only measurements, identifiers, input digests and diagnostic labels. Full games and extracted arithmetic modules have separate results. Game timings are a manual snapshot tied to the recorded compiler version. CI does not receive the private corpus.

## CI and report API

The compiler's [CI](https://github.com/go-wyvern/go2wasm/actions/workflows/ci.yml) calls the pinned [reusable workflow](.github/workflows/benchmark.yml) on every run. GitHub executes it in the caller's run with read-only repository access. Three jobs test the exact checkout, then the workflow returns the commit, run count and artifact ID. CI downloads the matching artifact, checks the SHA and requires 946/946 passing runs. The reports stay on the caller's Actions run for 30 days. Pin the same benchmark commit in both `uses` and `revision` when updating the suite.

The [Page workflow](.github/workflows/pages.yml) checks completed main-branch pushes and manual runs on publication, on manual request and twice hourly. It validates the CSV totals, imports the Go coverage profile if available, and archives a report per compiler commit. Pull requests cannot replace the public baseline. Publishing can lag behind CI. Run `python3 scripts/site.py` to rebuild the static site from the checked-in data. Run `python3 -m unittest discover -s scripts` to check report selection and coverage aggregation offline.

[Latest report](https://go-wyvern.github.io/go2wasm-bench/api/latest.json) · [History](https://go-wyvern.github.io/go2wasm-bench/api/history.json) · [Fixtures](https://go-wyvern.github.io/go2wasm-bench/api/testdir.csv) · [Library examples](https://go-wyvern.github.io/go2wasm-bench/api/examples.csv) · [Packages](https://go-wyvern.github.io/go2wasm-bench/api/packages.json) · [Games](https://go-wyvern.github.io/go2wasm-bench/api/games.json)

The Shields endpoints [benchmark](https://go-wyvern.github.io/go2wasm-bench/api/benchmark.json) and [wasm](https://go-wyvern.github.io/go2wasm-bench/api/wasm.json) show matching single-file runs and the median size of their Wasm modules.
