# go2wasm-bench

Compatibility and size measurements for [go2wasm](https://github.com/go-wyvern/go2wasm). The reusable workflow runs the compiler commit supplied by GitHub Actions in an isolated checkout. It reports every eligible test and retains failures.

```sh
sh scripts/test-go.sh ../go2wasm
python3 scripts/packages.py ../go2wasm out/packages.json
python3 scripts/summary.py out "$(git -C ../go2wasm rev-parse HEAD)"
```

Use Go 1.26.0, Python 3.10+ and a POSIX shell. The official suite uses a checksum-verified Go source archive. Set `GO2WASM_GO_TEST` to a trusted local Go 1.26.0 `test` directory to work offline. No upstream archives or compiled binaries are tracked.
