//go:build ignore

// Print a reproducible Markdown inventory from the repository root:
//
//	sh scripts/test-go.sh ../go2wasm audit
//
// go list and go/importer supply the reference APIs only. The programs
// under test use the same in-memory SDK and embedded sources as the browser.
package main

import (
	"bytes"
	"encoding/csv"
	"fmt"
	"go/importer"
	"go/token"
	"go/types"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/go-wyvern/go2wasm"
	"github.com/go-wyvern/go2wasm/internal/frontend"
	"github.com/go-wyvern/go2wasm/internal/stdlib"
)

func list(args ...string) []string {
	cmd := exec.Command(filepath.Join(runtime.GOROOT(), "bin", "go"), append([]string{"list"}, args...)...)
	cmd.Env = append(os.Environ(), "GOOS=js", "GOARCH=wasm", "CGO_ENABLED=0", "GOPROXY=off",
		"GOTOOLCHAIN=local", "GOENV=off", "GOFLAGS=", "GOWORK=off", "GOEXPERIMENT=")
	cmd.Stderr = os.Stderr
	out, err := cmd.Output()
	if err != nil {
		log.Fatal(err)
	}
	return strings.Split(strings.TrimSuffix(string(out), "\n"), "\n")
}

// Read target export data, not the native machine's package cache.
func reference(paths []string) types.Importer {
	files := map[string]string{}
	for _, line := range list(append([]string{"-deps", "-export", "-f", "{{.ImportPath}}\t{{.Export}}"}, paths...)...) {
		path, file, _ := strings.Cut(line, "\t")
		files[path] = file
	}
	return importer.ForCompiler(token.NewFileSet(), "gc", func(path string) (io.ReadCloser, error) {
		return os.Open(files[path])
	})
}

func probe(path string, size, runNS *string) (*types.Package, error) {
	src := []byte(fmt.Sprintf("package main\nimport _ %q\nfunc main() {}\n", path))
	e := go2wasm.New()
	wasm, err := e.Compile("probe.go", src)
	if err != nil {
		return nil, err
	}
	*size = strconv.Itoa(len(wasm))
	start := time.Now()
	err = e.Run(wasm)
	elapsed := time.Since(start)
	if err != nil {
		return nil, err
	}
	root, err := frontend.Build(map[string][]byte{"probe.go": src})
	if err != nil {
		return nil, err
	}
	for _, pkg := range root.Pkg.Imports() {
		if pkg.Path() == path {
			*runNS = strconv.FormatInt(elapsed.Nanoseconds(), 10)
			return pkg, nil
		}
	}
	return nil, fmt.Errorf("missing import after type checking")
}

func writeReport(rows [][]string) error {
	dir := os.Getenv("GO2WASM_REPORT_DIR")
	if dir == "" {
		return nil
	}
	if err := os.MkdirAll(dir, 0755); err != nil {
		return err
	}
	var buf bytes.Buffer
	if err := csv.NewWriter(&buf).WriteAll(rows); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, "stdlib.csv"), buf.Bytes(), 0644)
}

func main() {
	log.SetFlags(0)
	if runtime.Version() != "go1.26.0" {
		log.Fatal("run with GOTOOLCHAIN=go1.26.0")
	}
	var paths, absent []string
	rows := [][]string{{"package", "result", "wasm_bytes", "run_ns"}}
	var failures int
	found := map[string]*types.Package{}
	for _, line := range list("-f", "{{.ImportPath}} {{.Name}}", "std") {
		path, name, _ := strings.Cut(line, " ")
		parts := strings.Split(path, "/")
		if name == "main" || path == "builtin" || slices.Contains(parts, "internal") || slices.Contains(parts, "vendor") {
			continue
		}
		row := []string{path, "PASS", "", ""}
		rows = append(rows, row)
		pkg, err := probe(path, &row[2], &row[3])
		if err != nil {
			if path != "runtime" && !stdlib.Has(path) && strings.Contains(err.Error(), fmt.Sprintf("no source for import %q", path)) {
				row[1] = "UNAVAILABLE"
				absent = append(absent, path)
				continue
			}
			row[1] = "FAIL"
			log.Printf("%s: %v", path, err)
			failures++
		}
		paths = append(paths, path)
		found[path] = pkg
	}
	if err := writeReport(rows); err != nil {
		log.Fatal(err)
	}
	slices.Sort(paths)
	slices.Sort(absent)
	upstream := reference(paths)
	fmt.Println("## Standard library inventory")
	fmt.Println()
	fmt.Printf("Go 1.26.0 `js/wasm`, cgo disabled. Of %d public packages, %d passed, %d are unavailable and %d failed.\n\n",
		len(paths)+len(absent), len(paths)-failures, len(absent), failures)
	fmt.Println("Each probe compiles a blank import and runs an empty main with the offline SDK. This checks initialization. Name counts exclude methods and do not verify signatures or behavior.")
	fmt.Println()
	fmt.Println("| Package | Compile and run | Exported names present / upstream |")
	fmt.Println("| --- | --- | ---: |")
	for _, path := range paths {
		ref, err := upstream.Import(path)
		if err != nil {
			log.Fatalf("%s: %v", path, err)
		}
		got := found[path]
		if got == nil {
			fmt.Printf("| `%s` | Fail | — |\n", path)
			continue
		}
		var present, total int
		for _, name := range ref.Scope().Names() {
			if token.IsExported(name) {
				total++
				if got.Scope().Lookup(name) != nil {
					present++
				}
			}
		}
		fmt.Printf("| `%s` | Pass | %d / %d |\n", path, present, total)
	}
	fmt.Println()
	fmt.Println("### Unavailable packages")
	fmt.Println()
	if len(absent) == 0 {
		fmt.Println("None.")
	} else {
		fmt.Printf("`%s`\n", strings.Join(absent, "`, `"))
	}
	fmt.Println()
	fmt.Println("Reproduce from the repository root with `sh scripts/test-go.sh ../go2wasm audit`. The inventory excludes commands, internal packages and vendored dependencies.")
	if failures > 0 {
		os.Exit(1)
	}
}
