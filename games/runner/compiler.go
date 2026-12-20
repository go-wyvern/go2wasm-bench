//go:build js && wasm && !ispx_lite

package main

import (
	"syscall/js"
	"testing/fstest"

	"github.com/go-wyvern/go2wasm-bench/games/webcompiler"
)

func compilerMode() bool {
	global := js.Global()
	if !global.Get("ispxCompilerWorker").Truthy() && global.Get("benchStage").IsUndefined() {
		return false
	}
	webcompiler.RunWorker(linkedHost)
	return true
}

func compileSources(files fstest.MapFS) ([]byte, error) {
	return webcompiler.Build(linkedHost, files)
}
