// Package webcompiler supplies the source-build path of the full ispx player.
// The runner can build directly from project files or serve many build requests
// in an isolated Worker. Both paths use the same host ABI and compiler.
package webcompiler

import (
	"encoding/json"
	"errors"
	"fmt"
	"runtime/debug"
	"strings"
	"syscall/js"
	"testing/fstest"

	"github.com/go-wyvern/go2wasm-bench/games/adapter"
)

type readIndex func(string, int64) ([]byte, error)
type report func(string, float64)

func now() float64 { return js.Global().Get("performance").Call("now").Float() }

// The playback instance prepares its compiler lazily. Loading a compiled guest
// must never construct the package graph, even in the full player.
var direct adapter.Compiler

func Build(host []byte, files fstest.MapFS) ([]byte, error) {
	scripts := make(map[string]string)
	for name, file := range files {
		if !strings.Contains(name, "/") && strings.HasSuffix(name, ".spx") {
			scripts[name] = string(file.Data)
		}
	}
	if len(scripts) == 0 {
		return nil, errors.New("expected .spx scripts or game.wasm")
	}
	if direct == nil {
		compile, err := adapter.Prepare(host, true)
		if err != nil {
			return nil, err
		}
		direct = compile
	}
	src, err := transpile(scripts)
	if err != nil {
		return nil, fmt.Errorf("XGo: %w", err)
	}
	return build(direct, src, func(name string, limit int64) ([]byte, error) {
		file := files[name]
		if file == nil || int64(len(file.Data)) > limit {
			return nil, fmt.Errorf("missing or oversized scene entry %q", name)
		}
		return file.Data, nil
	}, nil)
}

// RunWorker is entered only when requested before go.run. The paired benchmark
// uses a fresh instance per stage and exits. Live compilation keeps one instance.
func RunWorker(host []byte) {
	global := js.Global()
	defer func() {
		if r := recover(); r != nil {
			global.Set("buildError", fmt.Sprint(r))
		}
	}()
	debug.SetMemoryLimit(384 << 20)
	debug.SetGCPercent(400)
	if stage := global.Get("benchStage"); !stage.IsUndefined() {
		if err := benchmark(host, stage.String()); err != nil {
			global.Set("buildError", err.Error())
		}
		return
	}
	global.Call("progress", "ready", now())
	start := now()
	compile, err := adapter.Prepare(host, true)
	if err != nil {
		global.Set("buildError", err.Error())
		return
	}
	elapsed := now() - start
	global.Set("ispx_compile", js.FuncOf(func(_ js.Value, args []js.Value) (result any) {
		defer func() {
			if r := recover(); r != nil {
				result = global.Get("Error").New(fmt.Sprint(r))
			}
		}()
		if len(args) != 2 {
			return global.Get("Error").New("expected scripts and scene indexes")
		}
		progress := func(step string, ms float64) { global.Call("progress", step, ms) }
		src, err := source(args[0], progress)
		if err != nil {
			return global.Get("Error").New(err.Error())
		}
		module, err := build(compile, src, indexesJS(args[1]), progress)
		if err != nil {
			return global.Get("Error").New(err.Error())
		}
		return toJS(module)
	}))
	global.Call("progress", "deps", elapsed)
	select {}
}

func benchmark(host []byte, stage string) error {
	global := js.Global()
	elapsed := func(_ string, ms float64) { global.Set("elapsed", ms) }
	if stage == "xgo" {
		src, err := source(global.Get("scripts"), elapsed)
		if err != nil {
			return err
		}
		global.Set("source", toJS(src))
		return nil
	}
	if stage != "go2wasm" {
		return fmt.Errorf("unknown compiler stage %q", stage)
	}
	start := now()
	compile, err := adapter.Prepare(host, false)
	setup := now() - start
	if err == adapter.ErrUnpreparedSDK {
		// Older SDKs can only measure an unsplit build.
		compile = func(project *adapter.Project, scene *adapter.Scene) ([]byte, error) {
			return project.Compile(host, scene)
		}
	} else if err != nil {
		return err
	} else {
		global.Set("setupMs", setup)
	}
	input := global.Get("source")
	src := make([]byte, input.Length())
	js.CopyBytesToGo(src, input)
	module, err := build(compile, src, indexesJS(global.Get("indexes")), elapsed)
	if err != nil {
		return err
	}
	global.Set("guest", toJS(module))
	return nil
}

func source(input js.Value, progress report) ([]byte, error) {
	var files map[string]string
	if err := json.Unmarshal([]byte(input.String()), &files); err != nil {
		return nil, err
	}
	start := now()
	src, err := transpile(files)
	if err != nil {
		return nil, fmt.Errorf("XGo: %w", err)
	}
	progress("xgo", now()-start)
	return src, nil
}

func indexesJS(indexes js.Value) readIndex {
	return func(name string, limit int64) ([]byte, error) {
		value := indexes.Get(name)
		if value.IsUndefined() || int64(value.Length()) > limit {
			return nil, fmt.Errorf("missing or oversized scene entry %q", name)
		}
		data := make([]byte, value.Length())
		js.CopyBytesToGo(data, value)
		return data, nil
	}
}

func build(compile adapter.Compiler, src []byte, read readIndex, progress report) ([]byte, error) {
	start := now()
	project, err := adapter.ParseProject(src)
	// The compiler reuses this AST. Charge its parse time to Go → Wasm
	// even though we also need the sprite names for scene lookup.
	parseMs := now() - start
	if err != nil {
		return nil, err
	}
	scene, err := adapter.ReadSceneIndexes(project.Names, read)
	if err != nil {
		return nil, err
	}
	if progress != nil {
		progress("scene", now()-start-parseMs)
	}
	start = now()
	module, err := compile(project, scene)
	if err != nil {
		return nil, fmt.Errorf("Go: %w", err)
	}
	if progress != nil {
		progress("wasm", parseMs+(now()-start))
	}
	return module, nil
}

func toJS(buf []byte) js.Value {
	data := js.Global().Get("Uint8Array").New(len(buf))
	js.CopyBytesToJS(data, buf)
	return data
}
