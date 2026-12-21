# Original SPX Host and Guest builds

The SPX runner, compiler callbacks, lifecycle control, browser loader and Host builder live in `cmd/ispx/go2wasm` in [go-wyvern/spx](https://github.com/go-wyvern/spx). The [pinned revision](../spx-revision) selects that code. This directory builds the XGo-generated games against the measured Host. The Guest entry calls `control.Start(main)` to schedule the game on the shared Host queue.

Run the following commands from the bench root with clean compiler and SPX checkouts. The work directory must contain the Favorite projects restored by `games/ci-inputs.sh`.

```sh
export GO2WASM_COMPILER_DIR=/absolute/path/to/go2wasm
export GO2WASM_SPX_DIR=/absolute/path/to/spx
git -C "$GO2WASM_SPX_DIR" checkout --detach "$(cat games/spx-revision)"
bash games/ci-build.sh "$GO2WASM_COMPILER_DIR" "$work" "$(git -C "$GO2WASM_COMPILER_DIR" rev-parse HEAD)"
```

For a standalone build with a directory of generated Go files, use

```sh
mkdir -p "$work/standalone"
SPX_WEB_VERSION=v4.0.4 sh games/native-original/build.sh "$work/standalone" "$work/go" 30746682
```

Use the official Web renderer matching the Host's `spxVersion`. The official ixgo comparison uses the original Web release unchanged. The custom Host and both JS loaders are installed only in the go2wasm copy. The CI path never uses the old scene adapter.
