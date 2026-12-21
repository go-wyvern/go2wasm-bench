//go:build js && wasm && !ispx_precompiled

package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"go/token"
	"go/types"
	"sort"
	"syscall/js"

	"github.com/goplus/mod/modfile"
	"github.com/goplus/xgo/cl"
	"github.com/goplus/xgo/parser"
	"github.com/goplus/xgo/parser/fsx/memfs"
	"golang.org/x/tools/go/gcexportdata"
)

const spxPath = "github.com/goplus/spx/v4"

type xgoImporter struct {
	fset    *token.FileSet
	pkgs    map[string]*types.Package
	exports map[string][]byte
}

func (imp xgoImporter) Import(path string) (*types.Package, error) {
	if p := imp.pkgs[path]; p != nil && p.Complete() {
		return p, nil
	}
	data := imp.exports[path]
	if len(data) == 0 {
		return nil, fmt.Errorf("XGo import %q is not provided by this host", path)
	}
	return gcexportdata.Read(bytes.NewReader(data), imp.fset, imp.pkgs, path)
}

func hostXGoImporter(fset *token.FileSet) (xgoImporter, error) {
	value := js.Global().Get("ispx_host_metadata")
	if value.IsUndefined() || value.IsNull() {
		return xgoImporter{}, fmt.Errorf("missing running host package metadata")
	}
	data := make([]byte, value.Length())
	if js.CopyBytesToGo(data, value) != len(data) {
		return xgoImporter{}, fmt.Errorf("invalid running host package metadata")
	}
	var contract struct {
		Packages map[string][]byte `json:"packages"`
	}
	if err := json.Unmarshal(data, &contract); err != nil {
		return xgoImporter{}, err
	}
	return xgoImporter{fset: fset, pkgs: make(map[string]*types.Package), exports: contract.Packages}, nil
}

func init() {
	cl.SetDebug(cl.FlagNoMarkAutogen)
}

// transpile compiles the project's root .spx files to a single Go main package.
func transpile(files map[string]string) (src []byte, err error) {
	defer func() {
		if r := recover(); r != nil {
			src, err = nil, fmt.Errorf("XGo compilation failed: %v", r)
		}
	}()

	// Match SPX's gox.mod. The project and its sprites share the .spx suffix.
	project := &modfile.Project{
		Ext: ".spx", Class: "Game",
		Works:    []*modfile.Class{{Ext: ".spx", Class: "SpriteImpl", Embedded: true}},
		PkgPaths: []string{spxPath, "math"},
	}
	names := make([]string, 0, len(files))
	for name := range files {
		names = append(names, name)
	}
	sort.Strings(names)
	fs := memfs.New(map[string][]string{".": names}, files)
	fset := token.NewFileSet()
	pkgs, err := parser.ParseFSDir(fset, fs, ".", parser.Config{
		ClassInfo: func(name string) (map[string]int, bool, bool) {
			ext := modfile.ClassExt(name)
			return project.AutoLambdas, project.IsProj(ext, name), ext == project.Ext
		},
	})
	if err != nil {
		return nil, err
	}
	if pkgs["main"] == nil {
		return nil, fmt.Errorf("no main package in SPX project")
	}
	importer, err := hostXGoImporter(fset)
	if err != nil {
		return nil, err
	}
	pkg, err := cl.NewPackage("", pkgs["main"], &cl.Config{
		Fset:     fset,
		Importer: importer,
		LookupClass: func(ext string) (*cl.Project, bool) {
			return project, ext == project.Ext
		},
	})
	if err != nil {
		return nil, err
	}
	var buf bytes.Buffer
	if err := pkg.WriteTo(&buf); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
