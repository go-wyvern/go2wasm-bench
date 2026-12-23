# Go 1.26.0 example surveys

Run the two surveys from the benchmark repository against a checkout of the compiler.

```sh
sh scripts/test-go.sh ../go2wasm examples
sh scripts/test-go.sh ../go2wasm examples-extra
```

Set `GO2WASM_REPORT_DIR` to choose an output directory. The default is `out/`.

## Fixed cohort

`examples-go1.26.0.csv` records the 672 package and example pairs from the
[original survey](../reports/d582d26f5a9d5d8b5568480dd1db4987dd650873/examples.csv).
It stores only identities and eligibility. The driver checks that all 610 eligible
examples and the same 60 without output and two without standalone programs
remain accounted for. A missing example or changed eligibility fails the survey.
The `examples` job writes `examples.csv` for the existing historical series.

Pages links each example to its definition in the official go1.26.0 tree.
Run `python3 scripts/example_sources.py` from the repository root to refresh
`data/go1.26.0-examples.csv` from the js/wasm test files for that toolchain.

## Additional examples

`examples-extra` selects every example from the compiler's bundled public
packages outside that fixed cohort. Its denominator can change with the package
inventory. The optional runner job writes `examples-extra.csv` and preserves
individual failures and exclusions even if no example passes. If the survey
cannot finish in 35 minutes, no partial data is published.

When present, `examplesExtra` in `api/latest.json` and `api/history.json`
includes counts by outcome and aggregates over passing cases. Download the
latest rows from `api/examples-extra.csv` or find historical rows under
`reports/<compiler-sha>/examples-extra.csv`. Missing data means the survey
was unavailable for that revision.

## Shared measurement rules

Both surveys discover examples in the Go 1.26.0 toolchain with the js/wasm
build constraints and cgo disabled. They use the examples and expected output
from `go/doc`. The driver restores the test package name for type formatting,
isolates standard output from flag diagnostics, and runs file examples in the
corresponding read-only package directory under the SDK's virtual GOROOT.
The time package uses the Pacific time zone set by its upstream test suite.

The compiler generates Wasm using go2wasm. Each SDK call has a five-second
deadline. The `run_ns` column measures a successful `Engine.Call` including
module loading, initialization, driver setup and execution. Source compilation
and output checking happen outside this interval.
