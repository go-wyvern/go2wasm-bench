package main

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing/fstest"
	"time"

	"github.com/go-wyvern/go2wasm"
	"github.com/goplus/ixgo"
	"github.com/goplus/ixgo/xgobuild"
	"github.com/goplus/spx/v4/pkg/ispx"
	"github.com/tetratelabs/wazero"
)

type scripts struct{ fstest.MapFS }

func (scripts) Join(elem ...string) string      { return path.Join(elem...) }
func (scripts) Base(name string) string         { return path.Base(name) }
func (scripts) Abs(name string) (string, error) { return "", errors.ErrUnsupported }

// SPX receives the project as a path-keyed map. Apply the final script at
// each duplicate path and report collisions, without unpacking assets.
func readScripts(file string, g *Game) (scripts, error) {
	var src = scripts{make(fstest.MapFS)}
	z, err := zip.OpenReader(file)
	if err != nil {
		return src, err
	}
	defer z.Close()
	remaining := int64(16 << 20)
	for _, e := range z.File {
		if !fs.ValidPath(e.Name) || strings.ContainsAny(e.Name, "/\\") {
			continue
		}
		switch path.Ext(e.Name) {
		case ".spx", ".xgo", ".gop", ".go":
		default:
			continue
		}
		if !e.Mode().IsRegular() || e.UncompressedSize64 > uint64(remaining) {
			return src, fs.ErrInvalid
		}
		f, err := e.Open()
		if err != nil {
			return src, err
		}
		data, err := io.ReadAll(io.LimitReader(f, remaining+1))
		f.Close()
		remaining -= int64(len(data))
		if err != nil || remaining < 0 {
			return src, fs.ErrInvalid
		}
		if old, ok := src.MapFS[e.Name]; ok {
			g.DuplicateScripts++
			g.SourceBytes -= len(old.Data)
		}
		src.MapFS[e.Name] = &fstest.MapFile{Data: data}
		g.SourceBytes += len(data)
	}
	if g.SourceBytes == 0 {
		return src, fs.ErrInvalid
	}
	return src, nil
}

func measure(file string, deps map[string]map[string][]byte, runs int) Game {
	g := Game{Pair: Pair{IXGoStatus: "not_run", WasmStatus: "not_run"}}
	scripts, err := readScripts(file, &g)
	if err != nil {
		g.XGoStatus = "invalid_xbp"
		if errors.Is(err, os.ErrNotExist) {
			g.XGoStatus = "missing_xbp"
		}
		return g
	}
	ctx := ispx.NewContext(ixgo.SupportMultipleInterp | ixgo.EnableCachedReg | xgobuild.StaticLoad)
	if err := ispx.Init(ctx); err != nil {
		g.XGoStatus = "init_error"
		return g
	}
	var src []byte
	g.XGoMS, g.XGoStatus, _ = sample(runs, func() (func(), error) {
		src, err = xgobuild.BuildFSDir(ctx, scripts, ".")
		return nil, err
	})
	if g.XGoStatus != "ok" {
		return g
	}
	engine := go2wasm.New()
	engine.Packages = deps
	g.Pair = compare(ctx, engine, src, runs)
	if g.IXGoStatus == "ok" {
		if extract, count := kernels(ctx.SourcePackage("main")); count > 0 {
			pair := compare(ctx, engine, extract, runs)
			pair.Count = count
			g.Expressions = &pair
		}
	}
	return g
}

func compare(ctx *ixgo.Context, engine *go2wasm.Engine, src []byte, runs int) Pair {
	result := Pair{GoBytes: len(src)}
	result.IXGoMS, result.IXGoStatus, result.IXGoReason = sample(runs, func() (func(), error) {
		pkg, err := ctx.LoadFile("main.go", src)
		if err != nil {
			return nil, err
		}
		it, err := ctx.NewInterp(pkg)
		if err != nil {
			return nil, err
		}
		return it.UnsafeRelease, nil
	})
	var module []byte
	result.WasmMS, result.WasmStatus, result.WasmReason = sample(runs, func() (func(), error) {
		var err error
		module, err = engine.Compile("main.go", src)
		return nil, err
	})
	if result.WasmStatus == "ok" {
		// Validate the emitted bytes independently. Never instantiate the module.
		check := context.Background()
		rt := wazero.NewRuntimeWithConfig(check, wazero.NewRuntimeConfigInterpreter())
		defer rt.Close(check)
		if _, err := rt.CompileModule(check, module); err != nil {
			result.WasmStatus = "invalid_wasm"
		} else {
			result.WasmBytes = len(module)
		}
	}
	return result
}

// Discard one warm-up per stage. Preserve the cost of a reproducible failure
// separately and never include it in the successful-build distribution.
func sample(runs int, build func() (func(), error)) (ms float64, status, reason string) {
	defer func() {
		if recover() != nil {
			ms, status, reason = 0, "panic", ""
		}
	}()
	var times []time.Duration
	for i := 0; i <= runs; i++ {
		runtime.GC()
		t := time.Now()
		cleanup, err := build()
		elapsed := time.Since(t)
		if cleanup != nil {
			cleanup()
		}
		s, r := classify(err)
		if i == 0 {
			status, reason = s, r
			continue
		}
		if status != s || reason != r {
			return 0, "unstable", ""
		}
		times = append(times, elapsed)
	}
	slices.Sort(times)
	return float64(times[runs/2].Nanoseconds()) / 1e6, status, reason
}

// Do not serialize diagnostics from local archives or the host filesystem.
func classify(err error) (string, string) {
	if err == nil {
		return "ok", ""
	}
	msg := err.Error()
	switch {
	case strings.Contains(msg, "external declarations are unsupported"):
		if strings.Contains(msg, "github.com/visualfc/gid") && strings.Contains(msg, "fastGet:") {
			return "external_decl", "github.com/visualfc/gid.fastGet"
		}
		return "external_decl", ""
	case strings.Contains(msg, "no source for import"):
		return "missing_import", ""
	case strings.Contains(msg, "undefined:"), strings.Contains(msg, "has no field or method"):
		return "missing_symbol", ""
	case strings.Contains(msg, "cannot use "):
		return "type_error", ""
	default:
		return "compile_error", ""
	}
}

// probeHost is separate from the timed path. In particular, this experiment
// never changes a dependency selected by a game worker.
func probeHost() error {
	index, err := listDependencies()
	if err != nil {
		return err
	}
	packages, err := dependencies(bytes.NewReader(index))
	if err != nil {
		return err
	}
	root := packages[spx]
	if len(root) == 0 {
		return errors.New("SPX source missing")
	}
	delete(packages, spx)
	compile := func(label string) {
		e := go2wasm.New()
		e.Packages = packages
		e.HostPath = spx
		wasm, err := e.CompileHost(root)
		if err != nil {
			fmt.Printf("%s: %v\n", label, err)
			return
		}
		fmt.Printf("%s: emitted %d bytes\n", label, len(wasm))
	}
	compile("js/wasm")
	const gid = "github.com/visualfc/gid"
	dir, err := exec.Command("go", "list", "-mod=readonly", "-f", "{{.Dir}}", gid).Output()
	if err != nil {
		return err
	}
	// The fallback is shipped by gid for targets without assembly. Select
	// those two files explicitly for this one diagnostic attempt.
	packages[gid] = make(map[string][]byte)
	for _, name := range []string{"gid.go", "gid_slow.go"} {
		data, err := os.ReadFile(filepath.Join(strings.TrimSpace(string(dir)), name))
		if err != nil {
			return err
		}
		packages[gid][name] = data
	}
	compile("diagnostic only, portable gid")
	return nil
}
