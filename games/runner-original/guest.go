//go:build js && wasm

package main

import (
	"errors"
	"fmt"
	"syscall/js"

	_ "github.com/goplus/spx/v4/pkg/scratchcompat"
)

var loadedGuest js.Value

func buildGuest(wasm []byte) (err error) {
	defer func() {
		if p := recover(); p != nil {
			err = fmt.Errorf("instantiate original game: %v", p)
		}
	}()
	bytes := jsTypeUint8Array.New(len(wasm))
	js.CopyBytesToJS(bytes, wasm)
	web := js.Global().Get("WebAssembly")
	module := web.Get("Module").New(bytes)
	host := js.Global().Get("ispx_host")
	guest := web.Get("Instance").New(module, map[string]any{"host": host}).Get("exports")
	if guest.Get("Go2WasmStart").Type() != js.TypeFunction {
		guest.Call("__go2wasm_close")
		return errors.New("game.wasm lacks the original runner lifecycle entry")
	}
	for _, key := range []string{"memory", "__indirect_function_table"} {
		if !host.Get(key).Equal(guest.Get(key)) {
			guest.Call("__go2wasm_close")
			return fmt.Errorf("host/guest mismatch: %s", key)
		}
	}
	loadedGuest = guest
	js.Global().Set("ispx_guest_updates", 0)
	js.Global().Set("ispx_guest_error", false)
	return nil
}

func closeGuest() {
	if !loadedGuest.IsUndefined() {
		guest := loadedGuest
		loadedGuest = js.Undefined()
		guest.Call("__go2wasm_close")
	}
}

func runGuest() error {
	if loadedGuest.IsUndefined() {
		return errors.New("game not built")
	}
	loadedGuest.Call("Go2WasmStart")
	return nil
}

func acceptsHost(host []byte) bool { return len(host) == 0 }
