# Native WeChat Mini Program prototype

This directory is the first native mini-program experiment for the precompiled-game path. It uses the original `goplus/spx/pkg/ispx` package and the original `cmd/ispx/build.sh` flow. It does not use the historical `games/runner` scene adapter.

The Host is built with the `ispx_precompiled` tag. That removes the XGo compiler context from the Host while keeping SPX, scratchcompat, the go2wasm runtime, shared memory and the function table. `ispx.BuildFS` still accepts `game.wasm`. A source project intentionally returns an explicit error in this Host variant.

## Build

```sh
export GO2WASM_COMPILER_DIR=/absolute/path/to/go2wasm
export GO2WASM_SPX_DIR=/absolute/path/to/pinned/spx
mkdir -p /tmp/go2wasm-mini-source
printf 'package main\nfunc main() {}\n' > /tmp/go2wasm-mini-source/main.go
bash games/miniprogram/build-app.sh /tmp/go2wasm-mini /tmp/go2wasm-mini-source/main.go
```

The second argument can be any Go source that has already been generated for the Guest. The result is a Mini Program project under `/tmp/go2wasm-mini/app`, with `wasm/ispx.wasm`, `wasm/game.wasm` and the Host link metadata.

Before opening the project, the module boundary can be checked with the Node smoke test. It uses a small `WXWebAssembly` facade backed by Node to verify the same Host/Guest imports.

```sh
node games/miniprogram/smoke.cjs /tmp/go2wasm-mini/app
```

Open that `app` directory in the WeChat Developer Tools. The page performs three checks in order.

1. It obtains the page Canvas node and clears it once.
2. It instantiates `ispx.wasm` through `WXWebAssembly.instantiate`, installs the go2wasm JavaScript imports and starts the Host runtime.
3. It instantiates `game.wasm` with the Host exports, then verifies that memory and `__indirect_function_table` are shared.

The current prototype deliberately stops after Guest instantiation. It validates the platform loading boundary without pretending that the synchronous browser `exec.Context.Instantiate` path is already a native-mini-program API. Wiring `ispx.BuildFS` and `ispx.Run` to an asynchronous `WXWebAssembly` Guest load is the next step after this smoke test passes on a real device.
