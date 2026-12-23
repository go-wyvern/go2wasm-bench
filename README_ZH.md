# go2wasm-bench

[English](README.md) · [基准网站](https://go-wyvern.github.io/go2wasm-bench/?lang=zh) · [54 个 Favorite 游戏的编译与帧率对照](https://go-wyvern.github.io/go2wasm-bench/games.html?lang=zh) · [go2wasm](https://github.com/go-wyvern/go2wasm)

本仓库运行 Go 1.26.0 官方测试、测量开源包的 Wasm 体积，并在浏览器 Web Worker 中对比两种 SPX 游戏编译方式。报告按编译器提交归档，记录平台和每个适用样本的结果。

## 复现测试

将本仓库与 go2wasm 放在同一个父目录。准备 Go 1.26.0、Python 3.10 以上版本和 POSIX shell，在本仓库根目录执行以下命令。

```sh
sh scripts/test-go.sh ../go2wasm
python3 scripts/packages.py ../go2wasm out/packages.json
sh scripts/test-go.sh ../go2wasm audit
python3 scripts/summary.py out "$(git -C ../go2wasm rev-parse HEAD)"
```

测试脚本复制待测编译器到临时目录，复用其内部依赖解析器。它会下载并校验 Go 源码包。已有可信的 Go 1.26.0 源码时，指定 `GO2WASM_GO_TEST` 为它的 `test` 目录即可跳过下载。安装的 Go 工具链需包含 `src/all.bat`。

- [官方测试](suite/upstream_test.go)保留原有的构建条件、超时和逐字节输出对比。单文件运行通过代表输出匹配，三个用例提前返回或仅走到错误路径。详见[样本范围和限制](https://go-wyvern.github.io/go2wasm/zh-CN/compatibility.html)。
- [标准库包导入与初始化](suite/audit.go)对 176 个公开的 `js/wasm` 包分别编译空导入，调用 `Engine.Run` 执行空的 `main`。结果分为通过、未提供和失败。`stdlib.csv` 记录每个包的状态，仅通过项计入体积和耗时的中位数。标准库示例单独核对程序输出。
- [七个开源包](packages/)均固定版本和校验值。先在原生 Go 校验，再保存 Wasm 并执行相同检查。体积包含封装代码和运行时，同时记录 gzip 9 级压缩大小。
- 按[转换步骤](corpus/README.md)准备本地 XBP，再运行[游戏测试](games/README.md)。仅收录 54 个 Favorite 项目，统一使用 SPX 4.0.4 和 maxFPS 90。Go 构建工具负责生成和校验参考模块，编译耗时与回放帧率均在 Chrome 中测量。每次归档记录编译器提交和浏览器版本。

## 按提交查看趋势

[提交趋势](https://go-wyvern.github.io/go2wasm-bench/?lang=zh#trends)以 go2wasm 的提交为横轴。可切换 Go 单文件运行、标准库示例、[标准库包导入与初始化](https://go-wyvern.github.io/go2wasm-bench/?lang=zh&workload=stdlib#trends)或[具体的开源包](https://go-wyvern.github.io/go2wasm-bench/?lang=zh&workload=pkg-snappy#trends)。点选图中位置或使用左右箭头，两张图会同步显示对应提交。点击下方短 SHA 可查看源码变更。

- 体积按未压缩 Wasm 字节数统计，1 KiB 等于 1024 字节。
- 计时从调用 `Engine.Call` 到返回。它包含 Wasm 的加载、引擎编译、实例化、初始化和执行，不含 Go 源码编译、启动 CLI、读取模块文件或核对输出。它反映一次完整调用的耗时。
- 官方用例每项运行一次，CSV 的 `run_ns` 只记录执行并通过的用例。每个提交按通过项取中位数。仅编译和失败项留空。开源包使用同一个 Wasm 文件，预热一次后调用 `Check` 三次取中位数。JSON 的 `medianRunMs` 和 `runMs` 均以毫秒为单位。
- 缺少数据时曲线留空。标记为「历史补测」的点链接到独立测量任务，只保留原始和补测都通过且 Wasm 字节数相同的用例。包名和版本也须一致。`timed` 给出匹配数。CI 机器负载和通过的用例集合都可能变化，解读差异时应一并核对。SPX 的口径见[游戏测试](games/README.md)。

如需为既有 Linux 归档补测，在基准仓库手动运行 Benchmark 工作流，传入完整编译器 SHA。下载该次运行的 `benchmark-<SHA>` 产物，解压后运行 `python3 scripts/replay.py <产物目录> <运行编号>`。脚本只写入 `reports/<SHA>/timings.json`，保留首次归档的结果。再运行 `python3 scripts/site.py` 查看更新。

若仅补测旧 Linux 提交的标准库导入与初始化，手动运行 Benchmark 时勾选 `audit_only`，下载 `suite-audit`，然后运行 `python3 scripts/replay.py --audit <解压目录> <工作流运行编号>`。补测文件和来源单独保存在 `reports/<SHA>/audit/` 下。页面优先展示原始 CI 数据。

## SPX 游戏浏览器对比

在[提交对比页](https://go-wyvern.github.io/go2wasm-bench/games.html?lang=zh&game=30746682#game-history)选择游戏和两个提交，对比 **ixgo 的 Go → interp** 与 **go2wasm 的 Go → Wasm**。每款游戏测三轮，每轮由 XGo 生成一份 Go 源码，交给两个后端依次在新建的 Web Worker 中编译。两边轮流先跑，分别取三轮的中位数。XGo → Go 单独计时。

- **含依赖**（默认）计入 ixgo 初始化 SPX 上下文、go2wasm 准备 Guest 依赖的时间。
- **[依赖就绪后](https://go-wyvern.github.io/go2wasm-bench/games.html?lang=zh&game=30746682&build=ready#game-history)** 对比 ixgo 的 `LoadFile` 和 `NewInterp` 总耗时与 go2wasm 编译游戏模块的耗时。两种口径都排除 Worker 启动时间。

切换计时口径后，概览、排序、游戏明细和历史曲线同步更新。[历史数据](https://go-wyvern.github.io/go2wasm-bench/api/games-history.json)中缺少对应浏览器测量的提交会在曲线上留空，已有的平均 FPS、P90 FPS、`ispx.wasm` 和 `game.wasm` 体积仍可查看。

[SPX 工作流](https://github.com/go-wyvern/go2wasm/actions/workflows/spx.yml)在 GitHub 托管的 Linux Runner 上测试全部 54 款游戏。一次推送包含多个提交时，按 `go2wasm/main` 的第一父提交链逐个测试。新测试只运行 60 Hz 回放。历史页仍可查看早期的 30 Hz 数据。同一游戏的两套后端在同一台 Runner 上依次运行，Chrome 使用软件 WebGL，画布保持 480 × 360。绘制 FPS 计入向画布提交的帧，逻辑 UPS 单独统计每秒完成的 SPX 更新次数。UPS 除以回放频率，得到每秒实际推进的模拟秒数。[历史页](https://go-wyvern.github.io/go2wasm-bench/games.html?lang=zh&env=runner&game=30746682#game-history)将 Runner 数据与旧的本地 Chrome 数据分开展示。

[本地 Chrome](https://go-wyvern.github.io/go2wasm-bench/games.html?lang=zh&env=local#comparison) 和 GitHub Runner 分别展示总览、各游戏变化对比及单游戏历史。两种环境都单列准备时间和纯编译时间。总览 FPS 先按游戏取三轮中位数，再按引擎对所有配对游戏取中位数。早期跨版本实测保留各款对应的版本，独立于两组提交趋势。

在 bench 仓库运行 `python3 scripts/local-chrome.py` 可[测试最新已归档的编译器并上传结果](games/README.md#local-chrome)，也可以在命令末尾指定编译器提交。已测过的提交会报错。上传只新增本地 Chrome 数据，保留 Runner 的归档和播放器文件。

两种引擎各完整运行三轮回放。图表显示绘制 FPS 的中位数和三轮范围，其他指标取自中位数所在的那一轮。go2wasm 还记录每帧分配对象数、分配字节数、GC 次数与耗时。旧提交缺少计数器时图表留空。

[SPX 回放](games/browser/README.md#spx-replay)覆盖 54 款游戏，其中 21 款沿用录制操作，5 款调整了操作，28 款使用专门编写的试玩脚本。两端输入和采样窗口一致。回放失败时曲线留空。随机事件仍会造成场景差异。[沙水对照实验](https://go-wyvern.github.io/go2wasm-bench/api/sand-water.json)在同一台 Runner 上对比实时鼠标操作和固定回放，数据单列，不计入提交曲线。

播放器支持[预编译运行](https://go-wyvern.github.io/go2wasm-bench/play/?game=30746682&lang=zh)和[实时编译](https://go-wyvern.github.io/go2wasm-bench/play/?game=30746682&mode=source&lang=zh)。点击播放器下方的 **在此浏览器中对比（Compare in this browser）**，即可在自己的浏览器里完成同样的三轮对比，结果仅保留在本地。54 款 Favorite 游戏均提供 SPX 脚本。详见[具体口径与复测步骤](games/README.md)。

## 持续集成

主仓 CI 调用本仓库固定版本的[可复用工作流](.github/workflows/benchmark.yml)。四个任务在主仓当前提交上运行，返回 SHA、通过数和产物编号。主仓下载对应报告并核对 SHA，要求 946 个适用运行用例全部通过。标准库导入检查要求至少 67 个包通过，且已提供的包均能完成初始化。CI 报告保留 30 天。更新测试版本时，需同步更新主仓的 `uses` 和 `revision`。

本站在发布、手动触发和每半小时检查一次主仓已完成的 main 推送与手动运行，验证 CSV 后按提交归档，不用 PR 的结果更新公开基线。用 `python3 scripts/site.py` 可在本地生成静态页面。官网与徽章可能晚于 CI 更新。用 `python3 -m unittest discover -s scripts` 可离线验证归档及覆盖率的统计规则。

[最新结果](https://go-wyvern.github.io/go2wasm-bench/api/latest.json) · [历史记录](https://go-wyvern.github.io/go2wasm-bench/api/history.json) · [运行与编译明细](https://go-wyvern.github.io/go2wasm-bench/api/testdir.csv) · [标准库示例](https://go-wyvern.github.io/go2wasm-bench/api/examples.csv) · [标准库包导入与初始化](https://go-wyvern.github.io/go2wasm-bench/api/stdlib.csv) · [开源包](https://go-wyvern.github.io/go2wasm-bench/api/packages.json) · [游戏](https://go-wyvern.github.io/go2wasm-bench/api/games.json)

[benchmark 徽章](https://go-wyvern.github.io/go2wasm-bench/api/benchmark.json)显示 Go 官方单文件运行的通过数。[wasm 徽章](https://go-wyvern.github.io/go2wasm-bench/api/wasm.json)显示通过项的 Wasm 原始体积中位数。
