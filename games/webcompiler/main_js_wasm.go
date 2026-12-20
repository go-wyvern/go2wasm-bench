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
	// Benchmarks run XGo, ixgo and go2wasm in separate Workers. Both
	// backends consume identical Go bytes after their setup phase.
	stage := global.Get("benchStage")
	live := stage.IsUndefined()
	if live {
		global.Call("progress", "ready", now())
	}
	var compile func(*adapter.Project, *adapter.Scene) ([]byte, error)
	var err error
	if live || stage.String() == "go2wasm" {
		start := now()
		compile, err = adapter.Prepare(host)
		setup := now() - start
		if !live && err == adapter.ErrUnpreparedSDK {
			// Previous SDKs can only measure an unsplit build.
			compile = func(project *adapter.Project, scene *adapter.Scene) ([]byte, error) {
				return project.Compile(host, scene)
			}
		} else if err != nil {
			return err
		} else if live {
			global.Call("progress", "deps", setup)
			waitForProject()
		} else {
			global.Set("setupMs", setup)
		}
	}
	var src []byte
	if live || stage.String() == "xgo" {
		var files map[string]string
		if err := json.Unmarshal([]byte(global.Get("scripts").String()), &files); err != nil {
			return err
		}
		start := now()
		src, err = transpile(files)
		elapsed := now() - start
		if err != nil {
			return fmt.Errorf("XGo: %w", err)
		}
		if !live {
			global.Set("elapsed", elapsed)
			global.Set("source", toJS(src))
			return nil
		}
		global.Call("progress", "xgo", elapsed)
	} else {
		source := global.Get("source")
		src = make([]byte, source.Length())
		js.CopyBytesToGo(src, source)
	}
	indexes := global.Get("indexes")
	start := now()
	project, err := adapter.ParseProject(src)
	// The compiler reuses this AST. Charge its parse time to Go → Wasm
	// even though we also need the sprite names for scene lookup.
	parseMs := now() - start
	if err != nil {
		return err
	}
	scene, err := adapter.ReadSceneIndexes(project.Names, func(name string, limit int64) ([]byte, error) {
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
	if live {
		global.Call("progress", "scene", now()-start-parseMs)
	}
	start = now()
	module, err := compile(project, scene)
	elapsed := parseMs + (now() - start)
	if err != nil {
		return fmt.Errorf("Go: %w", err)
	}
	if live {
		global.Call("progress", "wasm", elapsed)
	} else {
		global.Set("elapsed", elapsed)
	}
	global.Set("guest", toJS(module))
	return nil
}

func toJS(buf []byte) js.Value {
	data := js.Global().Get("Uint8Array").New(len(buf))
	js.CopyBytesToJS(data, buf)
	return data
}

func waitForProject() {
	global := js.Global()
	// The scripts may arrive before or after the fixed packages are ready.
	input := make(chan struct{})
	ready := js.FuncOf(func(js.Value, []js.Value) any {
		close(input)
		return nil
	})
	global.Call("onProject", ready)
	<-input
	ready.Release()
}
