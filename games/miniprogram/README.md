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

For a catalog-style local package, provide a directory of Guests that were all
compiled against the same Host. The files are copied to
`wasm/games/<id>.wasm`, matching `app/data/games.json`.

```sh
export GO2WASM_MINIPROGRAM_GAMES_DIR=/tmp/go2wasm-precompiled-games
bash games/miniprogram/build-app.sh /tmp/go2wasm-mini /tmp/go2wasm-mini-source/main.go
```

Game asset archives can be supplied to the build. The build extracts each
archive into `assets/games/<id>/` and writes a file manifest. The mini-program
then reads individual packaged files instead of opening a ZIP at runtime.

```sh
export GO2WASM_MINIPROGRAM_ASSETS_DIR=/tmp/go2wasm-game-assets
bash games/miniprogram/build-app.sh /tmp/go2wasm-mini /tmp/go2wasm-mini-source/main.go
```

To update the repository directory opened by the Developer Tools directly,
use `build-local.sh`. It builds into a temporary staging directory and copies
only the generated Host, Guest and asset files into `games/miniprogram/app`.

```sh
bash games/miniprogram/build-local.sh /tmp/go2wasm-mini-source/main.go
```

Before opening the project, the module boundary can be checked with the Node smoke test. It uses a small `WXWebAssembly` facade backed by Node to verify the same Host/Guest imports.

```sh
node games/miniprogram/smoke.cjs /tmp/go2wasm-mini/app /wasm/games/1113579491.wasm /assets/games/1113579491
```

Open the generated `app` directory in the WeChat Developer Tools. Do not open
`games/miniprogram/app` directly because that directory is only the source
template and intentionally does not contain `wasm/ispx.wasm` or its link
metadata. The page performs three checks in order.

1. It obtains the page Canvas node and clears it once.
2. It instantiates `ispx.wasm` through `WXWebAssembly.instantiate`, installs the go2wasm JavaScript imports and starts the Host runtime.
3. It instantiates a Guest with the Host exports, then verifies that memory and `__indirect_function_table` are shared.

The page then calls the Host's `ispx_attach_guest` bridge and `ispx_start`.
Those callbacks wrap the already-instantiated Guest in `exec.NewWebInstance`,
so the asynchronous `WXWebAssembly` load still uses the regular SPX `Run` and
`Shutdown` lifecycle. The build extracts the selected archive ahead of time,
writes a file manifest, and the page reads the individual packaged files. It
checks `assets/index.json` and passes the extracted `assets/*` files to
`ispx_attach_guest` before calling `ispx_start`.

The game page reports Host, Guest, archive read, archive extraction, resource
mount and logic startup progress. The current native prototype stops at logic
startup because it does not package the Godot `engine.wasm` and `engine.zip`
renderer yet. A dark Canvas after reaching 100% therefore indicates the
renderer boundary, rather than a blocked Guest load.

The smoke test validates the platform loading boundary. It does not render a
game because it does not provide the game's asset archive or a real Canvas.
Open the generated `app` directory in WeChat Developer Tools to exercise the
catalog, landscape game page and pause/stop/home controls.
