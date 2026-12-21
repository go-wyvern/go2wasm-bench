package main

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"

	"github.com/go-wyvern/go2wasm/compiler"
)

func TestBuildGuestsUsesOnlyGeneratedGo(t *testing.T) {
	e := compiler.New()
	e.IntBits = 64
	host, err := e.CompileHost(map[string][]byte{"host.go": []byte("package host; func Add(n int) int { return n+1 }")})
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	output := filepath.Join(dir, "ispx.wasm")
	if err := os.WriteFile(output, host, 0644); err != nil {
		t.Fatal(err)
	}
	source := []byte(`package main
import "host"
func main(){ if host.Add(41) != 42 { panic("wrong answer") } }
`)
	if err := os.WriteFile(filepath.Join(dir, "1.go"), source, 0644); err != nil {
		t.Fatal(err)
	}
	if err := buildGuests(output, dir, "1"); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(filepath.Join(dir, "1.wasm"))
	if err != nil {
		t.Fatal(err)
	}
	want, err := e.CompileGuest(map[string][]byte{"xgo_autogen.go": source}, host)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) {
		t.Fatal("bench guest differs from compiling xgo_autogen.go alone")
	}
}
