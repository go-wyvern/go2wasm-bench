//go:build js && wasm && ispx_native

package main

import (
	"syscall/js"
	"unsafe"

	_ "go2wasm.local/scene"
)

// The release loader publishes this instance before entering main. Its
// exports already contain the scene, memory, table, and runtime services.
func hostExports(_ func([]byte) js.Value) js.Value {
	return js.Global().Get("ispx_host")
}

func acceptsHost(host []byte) bool { return len(host) == 0 }

// Browser callbacks keep the WebAssembly instance alive.
func waitForExit() {}

// Scene methods return byte offsets in our own Wasm memory. A JS view
// would be detached if a Go allocation grew memory during the read.
func (g *stage) readMemory(dst []byte, offset int) {
	copy(dst, unsafe.Slice((*byte)(unsafe.Pointer(uintptr(offset))), len(dst)))
}
