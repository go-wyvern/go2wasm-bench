package main

import (
	"archive/zip"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"

	"github.com/go-wyvern/go2wasm"
	"github.com/go-wyvern/go2wasm-bench/games/adapter"
)

func TestScripts(t *testing.T) {
	file := filepath.Join(t.TempDir(), "demo.xbp")
	f, err := os.Create(file)
	if err != nil {
		t.Fatal(err)
	}
	z := zip.NewWriter(f)
	for _, name := range []string{"main.spx", "assets/other.spx", "image.svg", "main.spx"} {
		entry, err := z.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(entry, "ok"); err != nil {
			t.Fatal(err)
		}
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	var g Game
	src, err := readScripts(file, &g)
	if err != nil || g.DuplicateScripts != 1 || g.SourceBytes != 2 || len(src.MapFS) != 1 {
		t.Fatalf("archive: %+v, %v", g, err)
	}
	missing := measure(file+".missing", nil, 1, "")
	if missing.XGoStatus != "missing_xbp" || missing.IXGoStatus != "not_run" || missing.WasmStatus != "not_run" {
		t.Fatalf("unexpected missing-archive result: %+v", missing)
	}
}

func TestCompare(t *testing.T) {
	host, err := adapter.Host()
	if err != nil {
		t.Fatal(err)
	}
	if err := validate(host); err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	file := filepath.Join(dir, "42.xbp")
	f, err := os.Create(file)
	if err != nil {
		t.Fatal(err)
	}
	z := zip.NewWriter(f)
	for key, body := range map[string]string{
		"main.spx": "onStart => { }\n",
		"Ball.spx": `@procedure
func inner(x int) {
    wait 0
    if x == 1 { stop ThisScript }
    penDown
}

onStart => {
    show
    inner 1
    penDown
    penUp
    stop ThisScript
    penDown
}
`,
		"assets/index.json":              `{"zorder":["Ball"]}`,
		"assets/sprites/Ball/index.json": `{"costumes":[] }`,
	} {
		w, err := z.Create(key)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(w, body); err != nil {
			t.Fatal(err)
		}
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	g := measure(file, host, 1, dir)
	if g.XGoStatus != "ok" || g.IXGoStatus != "ok" || g.WasmStatus != "ok" ||
		g.GoBytes <= 0 || g.XGoMS <= 0 || g.IXGoMS <= 0 || g.WasmMS <= 0 {
		t.Fatalf("game: %+v", g)
	}
	module, err := os.ReadFile(filepath.Join(dir, "42.wasm"))
	if err != nil || len(module) != g.WasmBytes || validate(module) != nil {
		t.Fatalf("guest module: %d bytes, %v", len(module), err)
	}
	ctx := t.Context()
	h, err := go2wasm.New().NewHost(ctx, host)
	if err != nil {
		t.Fatal(err)
	}
	defer h.Close(ctx)
	guest, err := h.Load(ctx, module)
	if err != nil {
		t.Fatal(err)
	}
	defer guest.Close(ctx)
	for i := range 2 {
		if _, err := h.Call(ctx, "Configure", uint64(i), 0, 0, 0, 0, 1, 0, 0); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := guest.Call(ctx, "main"); err != nil {
		t.Fatal(err)
	}
	if err := guest.Dispatch(ctx, 0, 0); err != nil {
		t.Fatal(err)
	}
	if err := guest.Dispatch(ctx, 1, 1.0/60); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"Pens", "Updates"} {
		results, err := h.Call(ctx, key)
		if err != nil || len(results) != 1 || results[0] != 1 {
			t.Fatalf("host.%s()=%v, %v", key, results, err)
		}
	}
}

func TestFailureResults(t *testing.T) {
	count := 0
	ms, status, reason := sample(3, func() (func(), error) {
		count++
		return nil, errors.New("/private/game.go: undefined: privateGameData")
	})
	if count != 4 || status != "missing_symbol" || ms <= 0 || reason != "" {
		t.Fatalf("reported %d %s %g %s", count, status, ms, reason)
	}
	count = 0
	_, status, _ = sample(1, func() (func(), error) {
		count++
		if count == 1 {
			return nil, nil
		}
		return nil, errors.New("repeat failed")
	})
	if status != "unstable" {
		t.Fatalf("mixed sample status: %s", status)
	}
	_, status, reason = sample(1, func() (func(), error) { panic("private") })
	if status != "panic" || reason != "" {
		t.Fatalf("unexpected panic details %s %s", status, reason)
	}
}
