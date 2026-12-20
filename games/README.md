# Local SPX compiler benchmark

The [corpus](../corpus) contains 54 SPXBench favorites and 46 additional projects. The executable reads local XBP archives. It emits only measurements, project IDs, suite names and bounded status labels. It never invokes the game's entry point or instantiates an output module.

## Reproduce

First [prepare the archives](../corpus/README.md). Use a native macOS or Linux host with Go 1.26.0. The worker uses a POSIX file descriptor to separate metrics from diagnostics. From the benchmark repository root, run these commands in the same shell as the conversion.

```sh
cd games
export GOTOOLCHAIN=go1.26.0
go mod download
go test ./...
go run . -xbp "$work/xbp" -runs 3 > "$work/games.json"
```

For a smaller selection, pass `-manifest subset.csv` with the same columns. Run on an otherwise idle machine. Use the pinned module versions and keep the benchmark directory as the working directory, since `go list` selects dependency sources from its module graph. Only benchmark trusted local inputs. A process timeout and Go heap target do not sandbox arbitrary code.

## Reading a row

- Each project gets a fresh worker with `GOMAXPROCS=2`, a 768 MiB Go soft memory limit and a 60 s deadline. Archive loading, dependency reads and `ispx.Init` happen before timing. The root scripts are read in memory with a 16 MiB total limit. The last entry wins for duplicate script paths, and `duplicateScripts` records the collision count. Assets stay outside both compilers.
- Every stage gets one warm-up and three measured invocations by default. The report contains the median in milliseconds. A forced GC before each invocation and interpreter release afterwards are outside the timer. A change in status between attempts is marked `unstable`.
- **Shared frontend** — `xgoMs` covers `xgobuild.BuildFSDir` with the SPX project registered by ispx. The final generated Go source is passed unchanged to both backends. `sourceBytes` and `goBytes` track the input scripts and generated code, respectively.
- **ixgo** — `ixgoMs` covers `ctx.LoadFile` and `ctx.NewInterp` with the same pre-registered native SPX packages and default options as [ispx.BuildFS](https://github.com/goplus/spx/blob/v4.0.4/pkg/ispx/ispx.go). It excludes resource mounting and execution.
- **go2wasm** — `wasmMs` covers `Engine.Compile` in standalone mode. It receives real Go sources selected for `js/wasm` with cgo disabled. The compiler checks SPX and its dependencies alongside the program. There is no prelinked SPX host for this compiler yet. A successful build also has to pass wazero validation outside the timer. Only then is `wasmBytes` populated.
- **Failures** — `wasmStatus` or `ixgoStatus` other than `ok` means any reported time is time to failure. Keep failed rows in the denominator and omit them from successful timing statistics. A common `external_decl` for `github.com/visualfc/gid.fastGet` identifies a dependency on Go runtime assembly. This is the first observed compiler error. Later errors may still exist.

These paths have different dependency costs. The native ixgo build uses the host word size. The go2wasm target uses 32-bit integers and pointers. Report shared frontend and backend timings separately. A failed Wasm attempt does not measure time to produce a runnable module. No row measures rendering, execution speed or FPS.

## Diagnose the SPX host independently

Run `go run . -probe-host` from this directory to call `CompileHost` on the actual SPX package without loading game archives. The command prints both compiler outcomes. It exits successfully after completing the probes even when the compiler cannot build the host.

With the pinned versions, normal `js/wasm` selection stops at `github.com/visualfc/gid.fastGet`, an assembly function used by SPX coroutines. A second, diagnostic-only attempt selects the same dependency’s portable `gid.go` and `gid_slow.go` implementations, which use `runtime.Stack`. It then reaches `internal/godebug.setUpdate`, an external runtime declaration imported through `archive/zip` by SPX file utilities. Neither probe affects the timed workload.

## Separate arithmetic comparison

`expressions` is an optional microbenchmark, never a successful game build. After ixgo type-checks the generated Go file, the extractor visits its syntax tree in source order and keeps up to 128 non-overlapping numeric binary expressions. It preserves operators, numeric literals and explicit casts. Scalar variable reads, field accesses, indexing and call results become typed function parameters. Eligible expressions require one to 16 such parameters. An extracted module contains the resulting functions and an empty entry point. Both compilers receive those same bytes.

The expression benchmark excludes SPX, callbacks, control flow, rendering and the cost of generating inputs. It only indicates how the two compilers handle arithmetic in small Go functions. Only compare rows where both expression statuses are `ok`. The absence of `expressions` means there were no eligible expressions or no successful ixgo build.
