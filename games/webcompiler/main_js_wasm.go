// The SPX compiler runs once in a dedicated browser Worker. Only the new guest
// is returned. The compiler heap and its copy of the host die with the Worker.
package main

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"runtime/debug"
	"syscall/js"

	"github.com/go-wyvern/go2wasm-bench/games/adapter"
)

//go:embed scene.wasm
var host []byte

func now() float64 { return js.Global().Get("performance").Call("now").Float() }

func main() {
	defer func() {
		if r := recover(); r != nil {
			js.Global().Set("buildError", fmt.Sprint(r))
		}
	}()
	// A short-lived compiler can trade a little heap for fewer GC pauses.
	debug.SetMemoryLimit(384 << 20)
	debug.SetGCPercent(400)
	if err := build(); err != nil {
		js.Global().Set("buildError", err.Error())
	}
}

func build() error {
	global := js.Global()
	global.Call("progress", "ready", now())
	start := now()
	compile, err := adapter.Prepare(host)
	if err != nil {
		return err
	}
	global.Call("progress", "deps", now()-start)
	// The scripts may arrive before or after the fixed packages are ready.
	input := make(chan struct{})
	ready := js.FuncOf(func(js.Value, []js.Value) any {
		close(input)
		return nil
	})
	global.Call("onProject", ready)
	<-input
	ready.Release()
	var files map[string]string
	if err := json.Unmarshal([]byte(global.Get("scripts").String()), &files); err != nil {
		return err
	}
	indexes := global.Get("indexes")
	start = now()
	src, err := transpile(files)
	elapsed := now() - start
	if err != nil {
		return fmt.Errorf("XGo: %w", err)
	}
	global.Call("progress", "xgo", elapsed)
	// Report the fixed dependencies and scene setup separately so the
	// Go -> Wasm number includes adapter codegen, linking and byte encoding.
	start = now()
	names, err := adapter.Sprites(src)
	if err != nil {
		return err
	}
	scene, err := adapter.ReadSceneIndexes(names, func(name string, limit int64) ([]byte, error) {
		value := indexes.Get(name)
		if value.IsUndefined() || value.Length() > int(limit) {
			return nil, fmt.Errorf("missing or oversized scene entry %q", name)
		}
		data := make([]byte, value.Length())
		js.CopyBytesToGo(data, value)
		return data, nil
	})
	if err != nil {
		return err
	}
	global.Call("progress", "scene", now()-start)
	start = now()
	module, err := compile(src, names, scene)
	elapsed = now() - start
	if err != nil {
		return fmt.Errorf("Go: %w", err)
	}
	global.Call("progress", "wasm", elapsed)
	data := global.Get("Uint8Array").New(len(module))
	js.CopyBytesToJS(data, module)
	global.Set("guest", data)
	return nil
}
