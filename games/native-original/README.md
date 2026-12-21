# Original SPX runner prototype

This directory is an isolated prototype for the original package architecture.
It does not modify the historical `games/runner` or `games/native` paths.

`build.sh` uses a temporary module file to replace the pinned go2wasm module
with the local compiler checkout. It builds a Host from the original SPX and
scratchcompat package graph and adds a small shared control package. Raw
generated game Go is compiled as a Guest with an extra lifecycle entry file.

```sh
GO2WASM_COMPILER_DIR=/path/to/go2wasm sh games/native-original/build.sh /private/tmp/ispx-original
GO2WASM_COMPILER_DIR=/path/to/go2wasm sh games/native-original/build.sh /private/tmp/ispx-original /private/tmp/xgo-source 211393717
```

The Host starts a persistent control worker before loading guests. The extra
guest file calls `control.Start(main)` to queue the original entry. Scheduled
tasks keep their module lifetimes, while shared channel operations can run
ready peers across Host and Guest queues. The runner keeps the existing
`ispx_build`, `ispx_start`, `ispx_stop`, resource, and replay protocol shape.
Its player drains the Host queue after start and engine callbacks.

The default Host includes original XGo and go2wasm source compilation.
`ispx_build` accepts the original `.spx` project files or generated Go; package
types come from the running Host's manifest. `GO2WASM_RUNNER_PRECOMPILED=1`
selects a smaller Host that accepts precompiled Guests. Both variants select
the same wide callback build configuration in their embedded dependencies.

The full compiler needs more than the default 256 MiB shared memory limit.
The builder selects a 1 GiB maximum through the general `MaxMemoryPages`
option. Guests inherit the exact limit from the fingerprinted Host contract.

For paired browser Go-to-Wasm / Go-to-interpreter measurements, build with
`GO2WASM_RUNNER_BENCH=1`, then run `compile.cjs`. The benchmark tag adds isolated
timing entry points and does not alter the normal ispx protocol. The harness
uses unchanged generated Go, alternates backend order, retains three trials,
and reports preparation separately from compilation and Wasm loading.
