//go:build ignore

// Run from games/webcompiler before the js/wasm build:
// go run -tags go2wasm_wide gen.go "$(go list -m -f '{{.Dir}}' github.com/goplus/spx/v4)" <ispx.wasm>
package main

import (
	"bytes"
	"go/importer"
	"go/token"
	"log"
	"os"
	"path/filepath"

	"github.com/go-wyvern/go2wasm-bench/games/adapter"
	"golang.org/x/tools/go/gcexportdata"
)

func main() {
	if len(os.Args) != 3 {
		log.Fatal("usage: go run -tags go2wasm_wide gen.go <spx-module-directory> <ispx.wasm>")
	}
	host, err := adapter.Host()
	if err != nil {
		log.Fatal(err)
	}
	player, err := os.ReadFile(os.Args[2])
	if err != nil {
		log.Fatal(err)
	}
	if !bytes.Contains(player, host) {
		log.Fatal("the generated scene host does not match the one embedded in ispx.wasm")
	}
	if err := os.WriteFile("scene.wasm", host, 0644); err != nil {
		log.Fatal(err)
	}
	root := filepath.Join(os.Args[1], "pkg/ispx/internal/pkg/github.com/goplus/spx/v4")
	for name, rel := range map[string]string{
		"spx":     "export.types",
		"scratch": "pkg/scratchcompat/export.types",
	} {
		data, err := os.ReadFile(filepath.Join(root, rel))
		if err != nil {
			log.Fatal(err)
		}
		writeTypes(name, data)
	}

	fset := token.NewFileSet()
	imp := importer.ForCompiler(fset, "gc", nil)
	for _, name := range []string{"math", "fmt"} {
		pkg, err := imp.Import(name)
		if err != nil {
			log.Fatal(err)
		}
		var data bytes.Buffer
		if err := gcexportdata.Write(&data, fset, pkg); err != nil {
			log.Fatal(err)
		}
		writeTypes(name, data.Bytes())
	}
}

func writeTypes(name string, data []byte) {
	if err := os.WriteFile(name+".types", data, 0644); err != nil {
		log.Fatal(err)
	}
}
