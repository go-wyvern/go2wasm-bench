package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/go-wyvern/go2wasm"
)

func TestOriginalGuestEntryRegistersMainForRun(t *testing.T) {
	compiler := os.Getenv("GO2WASM_COMPILER_DIR")
	if compiler == "" {
		t.Fatal("set GO2WASM_COMPILER_DIR to the compiler checkout")
	}
	source, err := os.ReadFile(filepath.Join(compiler, "exec/entry.go"))
	if err != nil {
		t.Fatal(err)
	}
	const execPath = "github.com/go-wyvern/go2wasm/exec"
	e := go2wasm.New()
	e.IntBits = 64
	e.Packages = map[string]map[string][]byte{execPath: {"entry.go": source, "test.go": []byte(`package exec
var entry func()
func Setup(){registering=&entry}
func Run(){registering=nil;entry()}
`)}}
	host, err := e.CompileHostPackages(map[string][]byte{"main.go": []byte(`package main
import "github.com/go-wyvern/go2wasm/exec"
func Setup(){exec.Setup()}
func Run(){exec.Run()}
`)}, execPath)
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
	before, err := g.Call(t.Context(), "Value")
	if err != nil || len(before) != 1 || before[0] != 0 {
		t.Fatalf("registration must not run main: %v %v", before, err)
	}
	if _, err := h.Call(t.Context(), "Run"); err != nil {
		t.Fatal(err)
	}
	value, err := g.Call(t.Context(), "Value")
	if err != nil || len(value) != 1 || value[0] != 42 {
		t.Fatalf("guest main did not execute: %v %v", value, err)
	}
}
