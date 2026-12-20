# Local Scratch corpus

[manifest.csv](manifest.csv) pins 100 distinct Scratch archives for the game compiler comparison. Each row records the benchmark ID, group, local Scratch folder ID and SHA-256 of the input archive. The comparison uses private local copies. Neither the game files nor their converted programs are included here.

## Reproduce the conversion

Use Python 3.9 or later and [sb2xbp at revision 9c6042d](https://github.com/goplus/sb2xbp/commit/9c6042dcb758accc1b9904a7eea5fe183feb15f3). Build its CLI from that checkout or provide an equivalent binary. Run the following from the benchmark repository root with the paths to your checkouts and local archive collection.

```sh
work=$(mktemp -d)
(cd "$SB2XBP" && go build -o "$work/sb2xbp" ./cmd/sb2xbp)
python3 corpus/convert.py "$SCRATCH_POPULAR" "$work/xbp" --converter "$work/sb2xbp"
```

Place each original `.sb2` or `.sb3` under `$SCRATCH_POPULAR/<source_id>/`. Filenames may vary. The converter checks the source digest before writing to a **new** directory. Each output is named `<id>.xbp`. The script checks ZIP integrity and the presence of SPX scripts. It never runs a game. Conversion and file checks happen outside the compiler timing interval.

## Selection

- **Favorite games (54)** includes all members of [SPXBench suite 11](https://spxbench.qiniu.io/suites) on 2026-12-20. Recording readiness has no bearing on compilation. SPXBench ID `257` maps to Scratch folder `735247295` in the [project catalog](https://spxbench.qiniu.io/api/projects?q=257). For seven folders containing two archives, the catalog's source filename identified the selected copy.
- **Extra (46)** extends coverage with other local projects. Each candidate has a numeric folder, a single Scratch archive, a game-related filename and input-related markers in `project.json`. The sample takes the first 46 candidates ordered by SHA-256 of the ASCII decimal folder ID, excluding the 54 source folders above. This is a convenience sample. It does not estimate the proportion of working projects on Scratch.

The frozen manifest is the input to future runs, independent of suite changes or additions to a local collection. Do not drop failed builds or select replacements based on compilation results.

## Conversion checks

All 12 SB2 and 88 SB3 inputs converted to XBP with 100 distinct sets of script contents. Together they contain 1,439 `.spx` files (2,649,950 bytes). The converter reported unavailable bundled fonts in 30 projects, skipped unsupported `timeAndDate` monitors in two and detected PNG bytes in a costume labelled JPEG in one. Successful conversion alone gives no assurance about rendering or gameplay.
