//go:build js && wasm

package webcompiler

import (
	"bytes"
	_ "embed"
	"fmt"
	"go/token"
	"go/types"
	"sort"

	"github.com/goplus/mod/modfile"
	"github.com/goplus/xgo/cl"
	"github.com/goplus/xgo/parser"
	"github.com/goplus/xgo/parser/fsx/memfs"
	"golang.org/x/tools/go/gcexportdata"
)

// Use the same exported types as ispx without linking its interpreter into
// the compiler Worker. Generate these files on the build machine with gen.go.
var (
	//go:embed math.types
	mathTypes []byte
	//go:embed fmt.types
	fmtTypes []byte
	//go:embed spx.types
	spxTypes []byte
	//go:embed scratch.types
	scratchTypes []byte
)

const spxPath = "github.com/goplus/spx/v4"

type xgoImporter struct {
	fset *token.FileSet
	pkgs map[string]*types.Package
}

func (imp xgoImporter) Import(path string) (*types.Package, error) {
	if p := imp.pkgs[path]; p != nil && p.Complete() {
		return p, nil
	}
	var data []byte
	switch path {
	case "fmt":
		data = fmtTypes
	case "math":
		data = mathTypes
	case spxPath:
		data = spxTypes
	case spxPath + "/pkg/scratchcompat":
		data = scratchTypes
	default:
		return nil, fmt.Errorf("XGo import %q is unavailable in the browser", path)
	}
	return gcexportdata.Read(bytes.NewReader(data), imp.fset, imp.pkgs, path)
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
	pkg, err := cl.NewPackage("", pkgs["main"], &cl.Config{
		Fset:     fset,
		Importer: xgoImporter{fset, make(map[string]*types.Package)},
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
