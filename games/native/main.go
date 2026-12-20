// Command native builds a precompiled-game player with a single go2wasm host.
package main

import (
	"flag"
	"fmt"
	gobuild "go/build"
	"os"
	"path/filepath"

	"github.com/go-wyvern/go2wasm"
	"github.com/go-wyvern/go2wasm-bench/games/adapter"
)

func main() {
	runner := flag.String("runner", "runner", "SPX runner source directory")
	out := flag.String("o", "ispx-lite.wasm", "output module")
	flag.Parse()
	if err := build(*runner, *out); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func build(dir, output string) error {
	deps, err := dependencies(dir)
	if err != nil {
		return err
	}
	const scene = "go2wasm.local/scene"
	deps[scene] = adapter.HostSources()
	// Select exactly the browser, lite and native build constraints. The
	// scene import is resolved by the SDK from the in-memory sources above.
	ctx := gobuild.Default
	ctx.GOOS, ctx.GOARCH, ctx.CgoEnabled = "js", "wasm", false
	ctx.BuildTags = []string{"ispx_lite", "ispx_native"}
	pkg, err := ctx.ImportDir(dir, 0)
	if err != nil {
		return err
	}
	app := make(map[string][]byte, len(pkg.GoFiles))
	for _, name := range pkg.GoFiles {
		src, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			return err
		}
		app[name] = src
	}
	e := go2wasm.New()
	e.Packages = deps
	data, err := e.CompileHostPackage(app, scene)
	if err != nil {
		return err
	}
	return os.WriteFile(output, data, 0644)
}
