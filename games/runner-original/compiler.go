//go:build js && wasm && !ispx_precompiled

package main

import (
	"errors"
	"fmt"
	"strings"
	"syscall/js"
	"testing/fstest"

	"github.com/go-wyvern/go2wasm/compiler"
)

// The type interface comes from the running module's custom section. It is
// supplied by the player before main, so the compiler never embeds itself or
// assumes that another host has the same memory layout.
var compileOriginalGuest func(map[string][]byte) ([]byte, error)

func originalCompiler() (func(map[string][]byte) ([]byte, error), error) {
	if compileOriginalGuest != nil {
		return compileOriginalGuest, nil
	}
	value := js.Global().Get("ispx_host_interface")
	if value.IsUndefined() || value.IsNull() {
		return nil, errors.New("missing running host type interface")
	}
	data := make([]byte, value.Length())
	if js.CopyBytesToGo(data, value) != len(data) {
		return nil, errors.New("invalid host type interface")
	}
	build, err := compiler.New().PrepareGuests(data)
	if err != nil {
		return nil, err
	}
	compileOriginalGuest = build
	return build, nil
}

func compileSources(files fstest.MapFS) ([]byte, error) {
	var generated = make(map[string][]byte)
	scripts := make(map[string]string)
	for name, file := range files {
		if strings.Contains(name, "/") || file == nil {
			continue
		}
		if strings.HasSuffix(name, ".spx") {
			scripts[name] = string(file.Data)
		} else if strings.HasSuffix(name, ".go") {
			generated[name] = file.Data
		}
	}
	if len(scripts) != 0 {
		source, err := transpile(scripts)
		if err != nil {
			return nil, fmt.Errorf("XGo: %w", err)
		}
		generated = map[string][]byte{"xgo_autogen.go": source}
	}
	if len(generated) == 0 {
		return nil, errors.New("expected .spx scripts, generated Go, or game.wasm")
	}
	generated["go2wasm_entry.go"] = []byte(`package main
import control "github.com/goplus/spx/v4/go2wasmrunneroriginal/control"
func Go2WasmStart(){if err:=control.Start(main);err!=nil{panic(err)}}
`)
	build, err := originalCompiler()
	if err != nil {
		return nil, err
	}
	return build(generated)
}
