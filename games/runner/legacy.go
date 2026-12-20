//go:build js && wasm && !ispx_native

package main

import (
	"bytes"
	_ "embed"
	"syscall/js"
)

// The Go-toolchain player (including the live compiler) uses a separate
// scene instance. This file is excluded from the go2wasm host.
//
//go:embed host.wasm
var linkedHost []byte

// Reuse machine code, but create a new heap and function table for each game.
var hostModule js.Value

func hostExports(module func([]byte) js.Value) js.Value {
	if hostModule.IsUndefined() {
		hostModule = module(linkedHost)
	}
	return js.Global().Get("WebAssembly").Get("Instance").New(hostModule).Get("exports")
}

func acceptsHost(host []byte) bool { return len(host) == 0 || bytes.Equal(host, linkedHost) }

func waitForExit() { select {} }

func (g *stage) readMemory(dst []byte, offset int) {
	view := jsTypeUint8Array.New(g.host.Get("memory").Get("buffer"), offset, len(dst))
	js.CopyBytesToGo(dst, view)
}
