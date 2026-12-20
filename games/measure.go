package main

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"testing/fstest"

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

func buildGuest(file string, host []byte, out string) Game {
	g := Game{WasmStatus: "not_run"}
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
	src, err := xgobuild.BuildFSDir(ctx, scripts, ".")
	g.XGoStatus, _ = classify(err)
	if err != nil {
		return g
	}
	g.GoBytes = len(src)
	// The browser regenerates this Go input. Compare digests without storing
	// generated source in the build report or on disk.
	g.GoSHA256 = fmt.Sprintf("%x", sha256.Sum256(src))
	names, err := adapter.Sprites(src)
	if err != nil {
		g.WasmStatus = "invalid_sprites"
		return g
	}
	scene, err := adapter.ReadScene(file, names)
	if err != nil {
		g.WasmStatus = "invalid_costumes"
		return g
	}
	module, err := adapter.Compile(host, src, names, scene)
	g.WasmStatus, g.WasmReason = classify(err)
	if err != nil {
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
