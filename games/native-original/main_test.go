package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/go-wyvern/go2wasm"
)

func TestOriginalGuestEntryUsesHostQueue(t *testing.T) {
	spx := os.Getenv("GO2WASM_SPX_DIR")
	if spx == "" {
		t.Fatal("set GO2WASM_SPX_DIR to the pinned go-wyvern/spx checkout")
	}
	source, err := os.ReadFile(filepath.Join(spx, "cmd/ispx/go2wasm/control/control.go"))
	if err != nil {
		t.Fatal(err)
	}
	e := go2wasm.New()
	e.IntBits = 64
	e.Packages = map[string]map[string][]byte{controlPath: {"control.go": source}}
	host, err := e.CompileHostPackages(map[string][]byte{"main.go": []byte(`package main
import control "github.com/goplus/spx/v4/cmd/ispx/go2wasm/control"
var done bool
var failed bool
func Setup(){control.Initialize();control.OnDone=func(err error){done=true;failed=err!=nil}}
func State() int32 {
    if failed { return -1 }
    if done { return 2 }
    if control.Running() { return 1 }
    return 0
}
`)}, controlPath)
	if err != nil {
		t.Fatal(err)
	}
	guest, err := go2wasm.New().CompileGuest(map[string][]byte{
		"xgo_autogen.go":   []byte("package main\nvar value int32\nfunc main(){value=42}\nfunc Value()int32{return value}\n"),
		"go2wasm_entry.go": GuestEntry(),
	}, host)
	if err != nil {
		t.Fatal(err)
	}
	h, err := e.NewHost(t.Context(), host)
	if err != nil {
		t.Fatal(err)
	}
	defer h.Close(t.Context())
	g, err := h.Load(t.Context(), guest)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := h.Call(t.Context(), "Setup"); err != nil {
		t.Fatal(err)
	}
	if _, err := g.Call(t.Context(), "Go2WasmStart"); err != nil {
		t.Fatal(err)
	}
	state, err := h.Call(t.Context(), "State")
	if err != nil || len(state) != 1 || state[0] != 1 {
		t.Fatalf("start must return before entry executes: %v %v", state, err)
	}
	if err := h.Dispatch(t.Context(), 0, 0); err != nil {
		t.Fatal(err)
	}
	state, err = h.Call(t.Context(), "State")
	if err != nil || len(state) != 1 || state[0] != 2 {
		t.Fatalf("host queue must complete entry and cleanup: %v %v", state, err)
	}
	value, err := g.Call(t.Context(), "Value")
	if err != nil || len(value) != 1 || value[0] != 42 {
		t.Fatalf("guest main did not execute: %v %v", value, err)
	}
}
