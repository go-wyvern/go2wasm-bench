// Command ixcompiler measures the Go stage of SPX 4.0.4's default BuildFS.
// Each Worker creates a fresh interpreter for the supplied Go source.
package main

import (
	"fmt"
	"runtime/debug"
	"syscall/js"

	"github.com/goplus/ixgo"
	"github.com/goplus/ixgo/xgobuild"
	"github.com/goplus/spx/v4/pkg/ispx"
)

func main() {
	defer func() {
		if r := recover(); r != nil {
			js.Global().Set("buildError", fmt.Sprint(r))
		}
	}()
	// Match the one-shot go2wasm Worker's GC settings.
	debug.SetMemoryLimit(384 << 20)
	debug.SetGCPercent(400)
	if err := build(); err != nil {
		js.Global().Set("buildError", err.Error())
	}
}

func build() error {
	global := js.Global()
	clock := global.Get("performance")
	begin := clock.Call("now").Float()
	ctx := ispx.NewContext(ixgo.SupportMultipleInterp | ixgo.EnableCachedReg | xgobuild.StaticLoad)
	if err := ispx.Init(ctx); err != nil {
		return fmt.Errorf("ispx.Init: %w", err)
	}

	global.Set("setupMs", clock.Call("now").Float()-begin)
	input := make(chan struct{})
	ready := js.FuncOf(func(js.Value, []js.Value) any {
		close(input)
		return nil
	})
	global.Call("onSource", ready)
	<-input
	ready.Release()
	source := global.Get("source")
	src := make([]byte, source.Length())
	js.CopyBytesToGo(src, source)

	// Use the same boundary as the Go -> interp stage of the native harness.
	start := clock.Call("now").Float()
	pkg, err := ctx.LoadFile("main.go", src)
	if err != nil {
		return fmt.Errorf("ixgo.LoadFile: %w", err)
	}
	it, err := ctx.NewInterp(pkg)
	elapsed := clock.Call("now").Float() - start
	if err != nil {
		return fmt.Errorf("ixgo.NewInterp: %w", err)
	}
	it.UnsafeRelease()
	global.Set("elapsed", elapsed)
	return nil
}
