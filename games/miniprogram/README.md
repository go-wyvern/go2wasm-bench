# WeChat Mini Program: native shell + web-view runner

This directory is the mini-program entry point for the precompiled-game path.
The mini-program itself is a **native shell** (catalog page, covers, game page);
the game runs in a `<web-view>` that loads the SPX web runner from a CDN.

## Why the game is not run natively

Running the engine inside a native mini-program page is not possible:

- `engine.js` is an Emscripten bundle that needs `window`, `document`,
  `navigator`, `location`, `WebGL` and `requestAnimationFrame`; a mini-program
  page has none of them, and a Worker has no `window`/`document`/`WebGL` either.
- `WXWebAssembly.instantiate(path, imports)` only accepts a **code-package
  path**, not an `ArrayBuffer`. The raw engine module is ~33MB, so it cannot live in the
  code package (2MB main package, 20MB total) and cannot be downloaded either.
- `FileSystemManager.readFile` reads local paths only; reading a code-package
  path fails with `readfile:fail: permission denied` (`1301000`).

The official SPX v4.1.0 mini-program artifact (`spx_web_miniprogram.zip`) uses
the same shape: an H5 page plus `<web-view>`.

## Layout

```
app/                 native shell (open this in WeChat Developer Tools)
  pages/player/      catalog
  pages/game/        <web-view src="{{url}}"> + <cover-view> HUD
  config.js          runnerBase
  data/games.{json,js}
  assets/covers/
web/                 the runner page (served from the CDN)
  index.html         loads the engine and starts the game
  config.js          window.GO2WASM_CDN.engineBase
  game.js            GameRunner: engine + ispx build/start
cdn/runner/          the deployable runner bundle (web/ + release assets)
  games/<id>.zip     one project archive per game
```

`cdn/runner/` is what gets uploaded to `<runnerBase>/`:

```
index.html, config.js, engine.js, game.js, javascript.js, fflate.js,
project-archive.js, wxsdk.js, capture.js, input-session.js,
engine.audio*.worklet.js, engine.wasm.br, ispx.wasm.br, engine.zip,
games/<gameId>.zip
```

## What is inside a game archive

`games/<gameId>.zip` follows the SPX project layout and adds the precompiled
Guest at the root:

```
assets/...      project resources
main.spx        placeholder source, keeps the Host from treating the
                project as source-less
game.wasm.br    Brotli-compressed compiled Guest
```

`game.wasm` is the key `ispx.buildWasm` reads:

```go
wasm, err := fs.ReadFile(fsys, "game.wasm")
if !errors.Is(err, fs.ErrNotExist) { return wasm, err }
source, err := transpile(ctx, fsys)   // XGo compile fallback
```

Because the Guest is precompiled, the Host never invokes the XGo compiler. The
archive stores the Guest as `game.wasm.br`; the browser-side archive loader
expands it to `game.wasm` before passing the project to the Host.

All three WebAssembly payloads use Brotli. `engine.wasm.br` and
`ispx.wasm.br` are fetched with `Content-Encoding: br`, while each project zip
contains a root-level `game.wasm.br` that the runner decodes with the vendored
browser Brotli module. When uploading to a CDN, set `Content-Encoding: br` and
`Content-Type: application/wasm` on both `.wasm.br` files. Do not rename them
to `.wasm`, or the browser will receive compressed bytes without automatic
decoding.

The runner starts the Host through go2wasm's `javascript.js` loader. Do not
replace it with Go's standard `go.wasm.exec.js`. That loader expects the
`gojs` import namespace, while this Host imports `go2wasm.clock`,
`go2wasm.random` and `go2wasm.js`. The runner calls `instantiateHost`, then
`host.main()`, and pumps `__go2wasm_dispatch` after SPX lifecycle calls.

The runner's `buildGame` filters the project files down to `.spx` / `.xgo` /
`.json`; `web/game.js` forwards the loader's decoded `game.wasm`:

```js
if (path.endsWith(".spx") || path.endsWith(".xgo") || path.endsWith('.json') ||
    path === 'game.wasm') {
    nonAssetFiles[path] = new Uint8Array(file.content);
}
```

## Build

```sh
export SPX_RELEASE_DIR=/tmp/spx-web-mp      # SPX v4.1.0: engine.wasm, ispx.wasm, engine.zip
export GO2WASM_MINIPROGRAM_ASSETS_DIR=/tmp/go2wasm-game-assets
export GO2WASM_MINIPROGRAM_GAMES_DIR=/path/to/compiled-guests
bash games/miniprogram/build-app.sh /tmp/go2wasm-mini /tmp/go2wasm-mini-source/main.go
```

The result is `/tmp/go2wasm-mini/app` (the shell) and
`/tmp/go2wasm-mini/runner` (upload to the CDN). `build-local.sh` does the same
and copies the results back into `app/` and `cdn/runner/`.

`build-web.sh` rebuilds only the project archives:

```sh
bash games/miniprogram/build-web.sh   # -> games/miniprogram/cdn/games/<id>.zip
```

## Host variant

`cdn/runner/ispx.wasm` must be **our** Host, not the one from the SPX release.
The release `ispx.wasm` is the stock `goplus/spx` Host: it compiles XGo sources
and has no go2wasm runtime, so it can neither run a Guest built against our
Host nor accept a `game.wasm` produced by `build-guest.sh`. Only `engine.wasm`
and `engine.zip` come from the release.

`build-host.sh` builds `ispx.wasm` with the `ispx_precompiled` tag:

- `pkg/ispx/context.go` is replaced by `context_precompiled.go`, whose
  `defaultContext` returns `exec.NewContext(nil)` and whose `transpile` returns
  `"ispx: source builds are disabled in the precompiled host"`.
- `ispx.BuildFS` still accepts `game.wasm`, so the precompiled path is intact.
- `pkg/ispx/bridge_precompiled.go` adds `ispx_attach_guest`, which wraps an
  already-instantiated Guest via `exec.NewWebInstance` and registers the
  project files as the SPX resource schema.

The upstream `cmd/ispx/build.sh` builds against the Go module for
`SPX_WEB_VERSION` while always using this checkout's `pkg/ispx`, which keeps
the Host ABI matched to the Godot engine shipped with the same release.

A quick way to tell which `ispx.wasm` a runner bundle has: the stock one contains
`goplus/xgo` and no `go2wasm` symbols, ours contains `ispx_attach_guest` and
`source builds are disabled`.

## Smoke test

```sh
node games/miniprogram/smoke.cjs games/miniprogram/cdn/runner
```

It checks the runner bundle without a browser: the required files exist, the
page resolves `games/<id>.zip`, `game.js` forwards `game.wasm`, and every
project archive carries `assets/index.json` plus a root-level `game.wasm.br`.

## Run it locally in WeChat Developer Tools

The game page is a `<web-view>`, so two things must be true before a game can
start: the runner must be reachable over HTTPS from the device, and its domain
must be on the **业务域名** whitelist of the appid you are previewing with.

1. Build or refresh the runner bundle (it must contain **our** `ispx.wasm`,
   see [Host variant](#host-variant)):

   ```sh
   cd games/miniprogram
   GO2WASM_SPX_DIR=/tmp/spx-pinned \
   GO2WASM_COMPILER_DIR=~/go/src/github.com/go-wyvern/go2wasm \
   SPX_RELEASE_DIR=/tmp/spx-web-mp \
   bash build-local.sh /path/to/guest-main.go
   ```

   `build-local.sh` writes the shell to `app/` and the uploadable runner to
   `cdn/runner/`.

2. Serve `cdn/runner/` over HTTPS and put that origin in `app/config.js`:

   ```sh
   node dev-server.cjs 8787            # http://127.0.0.1:8787
   # then tunnel it, e.g. cloudflared tunnel --url http://127.0.0.1:8787
   ```

   ```js
   // app/config.js
   module.exports = { runnerBase: 'https://<your-tunnel-host>/' }
   ```

   Keep the trailing `/`. `web/config.js` carries the same value as
   `window.GO2WASM_CDN.engineBase` for the deployed copy.

3. Open `app/` in WeChat Developer Tools (导入项目 -> 选择 `app/`), then:

   - 详情 -> 本地设置 -> 勾选「不校验合法域名、web-view（业务域名）、TLS 版本以及 HTTPS 证书」.
     With this on, a tunnel or any HTTPS host works for local testing.
   - If you want to test without that switch, the domain must be on the
     业务域名 whitelist in the MP admin console; that requires a real appid and
     a verified domain, not `touristappid`.

4. Tap the featured game. The web-view loads
   `https://<host>/index.html?gameId=1113579491`, which fetches
   `engine.wasm.br`, `ispx.wasm.br`, `engine.zip` and `games/1113579491.zip`.

To check the runner alone without the mini-program, open
`http://127.0.0.1:8787/index.html?gameId=1113579491` in a desktop browser.

## Deploy

1. Upload `cdn/runner/` to the origin configured by `runnerBase` in
   `app/config.js` (the same value as `window.GO2WASM_CDN.engineBase` in
   `web/config.js`). Both must end with `/`.
2. Add that domain to the **业务域名** whitelist in the MP admin console
   (开发管理 -> 开发设置 -> 业务域名). `<web-view>` requires it.
3. Open `app/` in WeChat Developer Tools.

## Account for on-device testing

`app/project.config.json` ships `"appid": "touristappid"`, which runs
Developer Tools in tourist mode: it can edit and simulate locally, but it
cannot 预览/真机调试 (and cannot use `wx.operateWXData`). For a real device you
need a real appid — either a **测试号** (fastest) or your own registered
mini-program:

- 测试号: <https://mp.weixin.qq.com/wxamp/sandbox?doc=1> — scan with WeChat,
  no review. On the phone, open the 右上角 menu -> 打开调试 to skip the
  domain check while previewing.
- Own account: register at <https://mp.weixin.qq.com/> (立即注册 -> 小程序),
  then 设置 -> 开发设置 -> 复制 AppID, and put it in
  `app/project.config.json` (or `project.private.config.json`).
- 个人主体 cannot configure **业务域名** — the official docs state the
  web-view capability is not open to 个人类型账号. For a permanent on-device
  test of the web-view you need a 非个人主体 account (企业/个体工商户/政府/媒体)
  with an ICP-filed HTTPS domain and the 校验文件 uploaded to its root.
  While testing, the 预览 + 打开调试 route above avoids needing the whitelist.

## Limits

- `<web-view>` covers the whole page; the HUD is `<cover-view>` on top of it.
- `postMessage` from the web page is only delivered when the page navigates
  back or is destroyed, so progress arrives late. The runner still throttles
  progress messages to one per 5% step.
- Only the featured game (`1113579491`) has a project archive in
  `cdn/runner/games/`; the rest of the catalog needs a Guest and an asset
  archive before it can be played.
