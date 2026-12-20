// Command native builds a standalone SPX application host, optionally with a source compiler.
package main

import (
	"bytes"
	"flag"
	"fmt"
	gobuild "go/build"
	"os"
	"path/filepath"

	"github.com/go-wyvern/go2wasm-bench/games/adapter"
	"github.com/go-wyvern/go2wasm/compiler"
)

func main() {
	runner := flag.String("runner", "runner", "SPX runner source directory")
	out := flag.String("o", "ispx-lite.wasm", "output module")
	lite := flag.String("lite", "", "include the compiler using the public ABI from this lite host")
	flag.Parse()
	if err := build(*runner, *out, *lite); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func build(dir, output, lite string) error {
	full := lite != ""
	deps, err := dependencies(dir, full)
	if err != nil {
		return err
	}
	const scene = "go2wasm.local/scene"
	deps[scene] = adapter.HostSources()
	// Both builds import the same in-memory scene package.
	ctx := gobuild.Default
	ctx.GOOS, ctx.GOARCH, ctx.CgoEnabled = "js", "wasm", false
	ctx.BuildTags = []string{"ispx_native", "go2wasm_wide"}
	if !full {
		ctx.BuildTags = append(ctx.BuildTags, "ispx_lite")
	}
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
	// The compiler needs type information and the link ID only. No host
	// code, memory, or function table is embedded in the application.
	var abi []byte
	if full {
		data, err := os.ReadFile(lite)
		if err != nil {
			return err
		}
		abi, err = compiler.HostInterface(data)
		if err != nil {
			return fmt.Errorf("read lite host ABI: %w", err)
		}
		app[compiler.EmbedPrefix+"scene.abi"] = abi
	}
	e := compiler.New()
	e.Packages = deps
	data, err := e.CompileHostPackage(app, scene)
	if err != nil {
		return err
	}
	if full {
		actual, err := compiler.HostInterface(data)
		if err != nil {
			return err
		}
		if !bytes.Equal(actual, abi) {
			return fmt.Errorf("full and lite host interfaces differ")
		}
	}
	return os.WriteFile(output, data, 0644)
}
