package main

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"math"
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
	missing := buildGuest(file+".missing", nil, "")
	if missing.XGoStatus != "missing_xbp" || missing.WasmStatus != "not_run" {
		t.Fatalf("unexpected missing-archive result: %+v", missing)
	}
}

func TestBuildGuest(t *testing.T) {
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
		"main.spx": "var Score float64 = 3\nonStart => { Score += 4 }\n",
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
		"assets/index.json":              `{"zorder":["Ball",{"type":"monitor","val":"getVar:Score"},{"type":"monitor","val":"Score"},{"type":"monitor","val":"missing"}]}`,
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
	g := buildGuest(file, host, dir)
	digest, err := hex.DecodeString(g.GoSHA256)
	if g.XGoStatus != "ok" || g.WasmStatus != "ok" || g.GoBytes <= 0 ||
		err != nil || len(digest) != sha256.Size {
		t.Fatalf("game: %+v, digest error: %v", g, err)
	}
	raw, err := json.Marshal(Report{Games: []Game{g}})
	if err != nil || !bytes.Contains(raw, []byte(`"goSHA256":"`+g.GoSHA256+`"`)) {
		t.Fatalf("missing Go digest in %s: %v", raw, err)
	}
	for _, key := range []string{"runs", "xgoMs", "ixgoMs", "wasmMs", "ixgoStatus", "ixgoReason"} {
		if bytes.Contains(raw, []byte(`"`+key+`":`)) {
			t.Fatalf("reference build reports browser field %q", key)
		}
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
	// The guest update and slider write must address the same live field.
	checkScore := func(want float64) {
		t.Helper()
		result, err := h.Call(ctx, "WatchNumber", 0)
		if err != nil || len(result) != 1 || math.Float64frombits(result[0]) != want {
			t.Fatalf("WatchNumber = %v, %v, want %v", result, err, want)
		}
	}
	checkScore(7)
	if result, err := h.Call(ctx, "WatchSet", 0, math.Float64bits(18.5)); err != nil || len(result) != 1 || result[0] != 1 {
		t.Fatalf("WatchSet = %v, %v", result, err)
	}
	checkScore(18.5)
	if result, err := h.Call(ctx, "WatchSet", 1, 0); err != nil || len(result) != 1 || result[0] != 0 {
		t.Fatalf("unexpected monitor slot: %v, %v", result, err)
	}
	for _, key := range []string{"Pens", "Updates"} {
		results, err := h.Call(ctx, key)
		if err != nil || len(results) != 1 || results[0] != 1 {
			t.Fatalf("host.%s()=%v, %v", key, results, err)
		}
	}
}

func TestFailureResults(t *testing.T) {
	status, reason := classify(errors.New("/private/game.go: undefined: privateGameData"))
	if status != "missing_symbol" || reason != "" {
		t.Fatalf("unexpected diagnostic: %s %s", status, reason)
	}
	if err := validate([]byte("malformed wasm")); err == nil {
		t.Fatal("accepted an invalid guest")
	}
}
