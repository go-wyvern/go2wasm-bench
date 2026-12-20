# go2wasm-bench

[English](README.md) · [基准网站](https://go-wyvern.github.io/go2wasm-bench/?lang=zh) · [100 个游戏的编译对照](https://go-wyvern.github.io/go2wasm-bench/games.html?lang=zh) · [go2wasm](https://github.com/go-wyvern/go2wasm)

本仓库负责 Go 1.26.0 官方测试、开源包 Wasm 实测和 SPX 编译对照。报告按编译器提交归档，记录平台和每个适用样本的结果。

## 复现测试

将本仓库与 go2wasm 放在同一个父目录。准备 Go 1.26.0、Python 3.10 以上版本和 POSIX shell，在本仓库根目录执行以下命令。

```sh
sh scripts/test-go.sh ../go2wasm
python3 scripts/packages.py ../go2wasm out/packages.json
python3 scripts/summary.py out "$(git -C ../go2wasm rev-parse HEAD)"
sh scripts/test-go.sh ../go2wasm audit
```

测试脚本复制待测编译器到临时目录，复用其内部依赖解析器。它会下载并校验 Go 源码包。已有可信的 Go 1.26.0 源码时，指定 `GO2WASM_GO_TEST` 为它的 `test` 目录即可跳过下载。安装的 Go 工具链需包含 `src/all.bat`。

- [官方测试](suite/upstream_test.go)保留原有的构建条件、超时和逐字节输出对比。单文件运行通过代表输出匹配，三个用例提前返回或仅走到错误路径。详见[样本范围和限制](https://go-wyvern.github.io/go2wasm/zh-CN/compatibility.html)。
- [七个开源包](packages/)均固定版本和校验值。先在原生 Go 校验，再保存 Wasm 并执行相同检查。体积包含封装代码和运行时，同时记录 gzip 9 级压缩大小。
- 按[转换步骤](corpus/README.md)准备本地 XBP，再运行[游戏测试](games/README.md)。页面按 54 个 Favorite games 和 46 个补充样本分组。整游戏和提取的算术模块分开计时。到报错的时间不计入成功耗时。CI 无需游戏素材，这些数据通过本地独立复测后更新。

## 持续集成

主仓 CI 调用本仓库固定版本的[可复用工作流](.github/workflows/benchmark.yml)。三个任务在主仓当前提交上运行，返回 SHA、通过数和产物编号。主仓下载对应报告并核对 SHA，要求 946 个适用运行用例全部通过。CI 报告保留 30 天。更新测试版本时，需同步更新主仓的 `uses` 和 `revision`。

本站在发布、手动触发和每半小时检查一次主仓已完成的 main 推送与手动运行，验证 CSV 后按提交归档，不用 PR 的结果更新公开基线。用 `python3 scripts/site.py` 可在本地生成静态页面。官网与徽章可能晚于 CI 更新。用 `python3 -m unittest discover -s scripts` 可离线验证归档及覆盖率的统计规则。

[最新结果](https://go-wyvern.github.io/go2wasm-bench/api/latest.json) · [历史记录](https://go-wyvern.github.io/go2wasm-bench/api/history.json) · [运行与编译明细](https://go-wyvern.github.io/go2wasm-bench/api/testdir.csv) · [标准库示例](https://go-wyvern.github.io/go2wasm-bench/api/examples.csv) · [开源包](https://go-wyvern.github.io/go2wasm-bench/api/packages.json) · [游戏](https://go-wyvern.github.io/go2wasm-bench/api/games.json)

[benchmark 徽章](https://go-wyvern.github.io/go2wasm-bench/api/benchmark.json)显示 Go 官方单文件运行的通过数。[wasm 徽章](https://go-wyvern.github.io/go2wasm-bench/api/wasm.json)显示通过项的 Wasm 原始体积中位数。
