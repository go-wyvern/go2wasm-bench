package main

import (
	"archive/zip"
	"context"
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing/fstest"
	"time"

	"github.com/go-wyvern/go2wasm-bench/games/adapter"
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

func measure(file string, host []byte, runs int, out string) Game {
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
	// Both backends receive the exact same XGo output. Only backend builds
	// are repeated; loading the archive and obtaining sprite metadata are untimed.
	start := time.Now()
	src, err := xgobuild.BuildFSDir(ctx, scripts, ".")
	g.XGoMS = float64(time.Since(start).Nanoseconds()) / 1e6
	g.XGoStatus, _ = classify(err)
	if err != nil {
		return g
	}
	g.GoBytes = len(src)
	g.IXGoMS, g.IXGoStatus, g.IXGoReason = sample(runs, func() (func(), error) {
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
	names, err := adapter.Sprites(src)
	if err != nil {
		g.WasmStatus = "invalid_sprites"
		return g
	}
	costumes, err := adapter.CostumeNames(file, names)
	if err != nil {
		g.WasmStatus = "invalid_costumes"
		return g
	}
	var module []byte
	g.WasmMS, g.WasmStatus, g.WasmReason = sample(runs, func() (func(), error) {
		var err error
		module, err = adapter.Compile(host, src, names, costumes)
		return nil, err
	})
	if g.WasmStatus != "ok" {
		return g
	}
	if err := validate(module); err != nil {
		g.WasmStatus = "invalid_wasm"
		return g
	}
	if out != "" {
		name := strings.TrimSuffix(filepath.Base(file), ".xbp") + ".wasm"
		if err := os.WriteFile(filepath.Join(out, name), module, 0600); err != nil {
			g.WasmStatus = "write_error"
			return g
		}
	}
	g.WasmBytes = len(module)
	return g
}

// Independently compile the emitted bytes without instantiating or running the game.
func validate(module []byte) error {
	ctx := context.Background()
	rt := wazero.NewRuntimeWithConfig(ctx, wazero.NewRuntimeConfigInterpreter())
	defer rt.Close(ctx)
	_, err := rt.CompileModule(ctx, module)
	return err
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
	case strings.Contains(msg, "too many callbacks in one module"):
		return "callback_limit", ""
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
