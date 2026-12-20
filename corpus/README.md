# Local Scratch corpus

[manifest.csv](manifest.csv) pins the Scratch archives for the Favorite games comparison. Each row records the benchmark ID, suite, local Scratch folder ID and SHA-256 of the input archive. The comparison uses private local copies. The repository excludes project sources and XBP archives. The [hosted demos](https://go-wyvern.github.io/go2wasm/showcase.html?game=30746682) use a separate release of authorized assets and compiled modules.

## Reproduce the conversion

Use Python 3.9 or later and [sb2xbp at revision 9c6042d](https://github.com/goplus/sb2xbp/commit/9c6042dcb758accc1b9904a7eea5fe183feb15f3). Build its CLI from that checkout or provide an equivalent binary. Run the following from the benchmark repository root with the paths to your checkouts and local archive collection.

```sh
work=$(mktemp -d)
(cd "$SB2XBP" && go build -o "$work/sb2xbp" ./cmd/sb2xbp)
python3 corpus/convert.py "$SCRATCH_POPULAR" "$work/xbp" --converter "$work/sb2xbp"
```

Place each original `.sb2` or `.sb3` under `$SCRATCH_POPULAR/<source_id>/`. Filenames may vary. The converter checks the source digest before writing to a **new** directory. Each output is named `<id>.xbp`. The script checks ZIP integrity and the presence of SPX scripts. It never runs a game. Conversion and file checks happen outside the compiler timing interval.

## Selection

The initial manifest includes all 54 members of [SPXBench suite 11, Favorite games](https://spxbench.qiniu.io/suites) on 2026-12-20. Recording readiness has no bearing on compilation. SPXBench ID `257` maps to Scratch folder `735247295` in the [project catalog](https://spxbench.qiniu.io/api/projects?q=257). For seven folders containing two archives, the catalog's source filename identified the selected copy.

The manifest defines the sample for each run. To add a new Favorite game, append a row with suite `favorite` and regenerate the report in manifest order. Keep failed builds in the report.

## Conversion checks

The initial 7 SB2 and 47 SB3 inputs all converted to XBP with distinct sets of script contents. Together they contain 786 `.spx` entries (1,199,365 bytes before resolving duplicate paths). The converter reported unavailable bundled fonts in 14 projects, skipped unsupported `timeAndDate` monitors in two and detected PNG bytes in a costume labelled JPEG in one. Successful conversion alone gives no assurance about rendering or gameplay.
