//go:build js && wasm && ispx_native && !ispx_lite

package main

import (
	_ "embed"
	"syscall/js"
	"testing/fstest"

	"github.com/go-wyvern/go2wasm-bench/games/webcompiler"
)

//go:embed scene.abi
var sceneABI []byte

func compilerMode() bool {
	global := js.Global()
	if !global.Get("ispxCompilerWorker").Truthy() && global.Get("benchStage").IsUndefined() {
		return false
	}
	webcompiler.RunWorker(sceneABI)
	return true
}

func compileSources(files fstest.MapFS) ([]byte, error) {
	return webcompiler.Build(sceneABI, files)
}
