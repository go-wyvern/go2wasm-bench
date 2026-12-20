package main

import (
	"archive/zip"
	"bytes"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"

	"github.com/go-wyvern/go2wasm"
	"github.com/goplus/ixgo"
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
	missing := measure(file+".missing", nil, 1)
	if missing.XGoStatus != "missing_xbp" || missing.IXGoStatus != "not_run" || missing.WasmStatus != "not_run" {
		t.Fatalf("unexpected missing-archive result: %+v", missing)
	}
}

func TestCompare(t *testing.T) {
	src := []byte(`package main
type game struct { Score int }
func main(){panic("must not run")}
func value(x game) int { return int(float64(x.Score)*2.5) - 2 }
`)
	ctx := ixgo.NewContext(ixgo.SupportMultipleInterp | ixgo.EnableCachedReg)
	if _, err := ctx.LoadFile("main.go", src); err != nil {
		t.Fatal(err)
	}
	code, n := kernels(ctx.SourcePackage("main"))
	if n != 1 || bytes.Contains(code, []byte("Score")) || !bytes.Contains(code, []byte("2.5")) {
		t.Fatalf("unexpected extracted expressions: %s", code)
	}
	pair := compare(ctx, go2wasm.New(), code, 1)
	if pair.IXGoStatus != "ok" || pair.WasmStatus != "ok" || pair.WasmBytes == 0 || pair.GoBytes != len(code) {
		t.Fatalf("pair: %+v", pair)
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
