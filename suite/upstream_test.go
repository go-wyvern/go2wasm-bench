package suite_test

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/csv"
	"fmt"
	"go/ast"
	"go/build"
	"go/build/constraint"
	"go/doc"
	"go/parser"
	"go/printer"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/go-wyvern/go2wasm"
	"github.com/go-wyvern/go2wasm/internal/engine"
	"github.com/go-wyvern/go2wasm/internal/stdlib"
)

func TestUpstreamRecipe(t *testing.T) {
	for _, test := range []struct {
		source, action string
		skip           bool
	}{
		{"//run\npackage main", "run", false},
		{"\n//  compile\npackage p", "compile", false},
		{"//go:build js && wasm && test_run && !cgo\n\n// run\npackage main", "run", false},
		{"// run\n\n//go:build linux\n\npackage main", "run", true},
		{"//go:build !wasm\n\n// compile\npackage p", "compile", true},
		{"// run -race\npackage main", "run -race", false},
		{"// errorcheck\n// run\npackage p", "errorcheck", false},
		{"// run\npackage main\n//go:build linux", "run", false},
	} {
		action, excluded := upstreamRecipe([]byte(test.source))
		if action != test.action || (excluded != "") != test.skip {
			t.Errorf("%q: action %q, excluded by %q", test.source, action, excluded)
		}
	}
}

// TestUpstreamRun is an opt-in survey of trusted, single-file Go test programs.
// Use scripts/test-go.sh with the checkout under test.
func TestUpstreamRun(t *testing.T) {
	dir := os.Getenv("GO2WASM_GO_TEST")
	if dir == "" {
		t.Skip("set GO2WASM_GO_TEST to the test directory of a trusted Go 1.26.0 source tree")
	}
	version, err := os.ReadFile(filepath.Join(dir, "..", "VERSION"))
	if err != nil {
		t.Fatal(err)
	}
	if line, _, _ := strings.Cut(string(version), "\n"); strings.TrimSpace(line) != "go1.26.0" {
		t.Fatalf("want Go 1.26.0 sources, found %q", line)
	}

	// Keep previous passes under regression coverage. Log every other
	// outcome so new implementations can move into this list.
	baseline := strings.Fields(`
	235.go alias1.go align.go armimm.go atomicload.go bigalg.go bigmap.go chancap.go clear.go
	closure1.go closure2.go closure4.go closure7.go complit.go compos.go const3.go const4.go
	const8.go convT2X.go convert4.go ddd.go decl.go defer.go defernil.go deferprint.go divide.go
	escape.go escape3.go float_lit.go float_lit2.go floatcmp.go for.go func.go func5.go func6.go
	func7.go func8.go gc.go gc1.go helloworld.go if.go indirect.go initcomma.go intcvt.go iota.go
	literal.go literal2.go makeslice.go map.go method.go method3.go method5.go method7.go named.go
	newexpr.go nilptr2.go noinit.go print.go range.go range3.go range4.go recover1.go rename.go
	reorder.go reorder2.go shift3.go simassign.go sizeof.go slicecap.go struct0.go turing.go
	typeswitch1.go unsafe_string.go unsafebuiltins.go utf.go varinit.go zerodivide.go
	fixedbugs/issue11256.go fixedbugs/issue5963.go fixedbugs/issue8158.go
	`)
	// Follow Go 1.26.0 src/cmd/internal/testdir's list. Do not treat
	// auxiliary files in *.dir as independent programs.
	dirs := strings.Fields(`. ken chan interface internal/runtime/sys syntax dwarf
        fixedbugs codegen abi typeparam typeparam/mdempsky arenas simd`)
	var report [][]string
	var sources [][]byte
	counts := map[string]map[string]int{"run": {}, "compile": {}}
	passed := map[string]bool{}
	for _, sub := range dirs {
		root := filepath.Join(dir, sub)
		entries, err := os.ReadDir(root)
		if err != nil {
			t.Fatal(err)
		}
		for _, entry := range entries {
			if strings.HasPrefix(entry.Name(), ".") || entry.IsDir() || !strings.HasSuffix(entry.Name(), ".go") {
				continue
			}
			name := filepath.ToSlash(filepath.Join(sub, entry.Name()))
			src, err := os.ReadFile(filepath.Join(dir, name))
			if err != nil {
				t.Fatal(err)
			}
			action, excluded := upstreamRecipe(src)
			if action != "run" && action != "compile" {
				continue
			}
			report = append(report, []string{action, name, "BUILD", excluded, "", ""})
			sources = append(sources, src)
		}
	}
	// Independent SDKs can run the long GC and concurrency stress tests
	// concurrently. Bound memory usage and retain deterministic CSV order.
	jobs := make(chan int, len(report))
	for i, row := range report {
		if row[3] == "" {
			jobs <- i
		}
	}
	close(jobs)
	t.Run("fixtures", func(t *testing.T) {
		for worker := range 4 {
			t.Run(strconv.Itoa(worker), func(t *testing.T) {
				t.Parallel()
				for i := range jobs {
					row := report[i]
					row[2], row[3] = upstreamCase(t, &row[4], &row[5], row[0], dir, row[1], sources[i])
					if row[2] != "PASS" {
						t.Logf("%s %-9s %s %s", row[0], row[2], row[1], row[3])
					}
				}
			})
		}
	})
	for _, row := range report {
		counts[row[0]][row[2]]++
		passed[row[1]] = row[2] == "PASS"
	}
	for _, action := range []string{"run", "compile"} {
		n := counts[action]
		var total int
		for _, v := range n {
			total += v
		}
		t.Logf("Go 1.26.0 // %s TOTAL=%d ELIGIBLE=%d %v", action, total, total-n["BUILD"], n)
		if want := map[string]int{"run": 1006, "compile": 481}[action]; total != want {
			t.Errorf("want %d // %s fixtures, found %d", want, action, total)
		}
	}
	writeUpstreamReport(t, "testdir.csv", report)
	// Keep the eligibility rules fixed. Count all failures, including
	// missing imports and timeouts, against the run compatibility target.
	const eligible = 946
	run := counts["run"]
	if run["BUILD"] != 1006-eligible || run["PASS"] != eligible {
		t.Errorf("expected all %d eligible run fixtures, got %d passes and %d exclusions", eligible, run["PASS"], run["BUILD"])
	}
	for _, name := range baseline {
		if !passed[name] {
			t.Errorf("previously passing upstream test did not pass: %s", name)
		}
	}
}

// Only plain recipes: flags, arguments, generated tests and multi-package
// directories require other drivers. Go's testdir evaluates header constraints
// rather than inferring the build target from filename suffixes.
func upstreamRecipe(src []byte) (action, excluded string) {
	for line := range strings.Lines(string(src)) {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "package ") {
			break
		}
		if expr, err := constraint.Parse(line); err == nil {
			if !expr.Eval(func(tag string) bool {
				return tag == "js" || tag == "wasm" || tag == "gc" || tag == "test_run" ||
					slices.Contains(build.Default.ReleaseTags, tag) ||
					strings.HasPrefix(tag, "goexperiment.") && slices.Contains(build.Default.ToolTags, tag)
			}) {
				excluded = line
			}
		} else if action == "" {
			action = strings.TrimSpace(strings.TrimPrefix(line, "//"))
		}
	}
	return
}

func upstreamCase(t *testing.T, size, runNS *string, action, dir, name string, src []byte) (status, detail string) {
	t.Helper()
	// Continue the inventory even if an unsupported SSA construct panics.
	defer func() {
		if v := recover(); v != nil {
			status, detail = "PANIC", fmt.Sprint(v)
		}
	}()
	f, err := parser.ParseFile(token.NewFileSet(), name, src, parser.ImportsOnly)
	if err != nil {
		return "COMPILE", err.Error()
	}
	var missing []string
	for _, imp := range f.Imports {
		path, err := strconv.Unquote(imp.Path.Value)
		if err != nil {
			t.Fatal(err)
		}
		if path != "runtime" && !stdlib.Has(path) {
			missing = append(missing, path)
		}
	}
	if len(missing) > 0 {
		return "IMPORT", strings.Join(missing, ", ")
	}
	e := go2wasm.New()
	// The reference toolchain supplies the source tree. Only programs
	// that use the read-only file service will request a mount.
	e.GOROOT = runtime.GOROOT()
	var out bytes.Buffer
	e.Output = &out
	files := map[string][]byte{name: src}
	if action == "compile" {
		// The fixtures are selected for Go's js/wasm target, whose language
		// int is 64 bits. Compile-only cases include layouts wider than the
		// physical linear memory; keep the source and eligibility unchanged.
		e.IntBits = 64
		// The standalone SDK requires an entry point even for a library.
		// Leave the test source intact and never run its initializers.
		files["go2wasm_probe.go"] = []byte("package " + f.Name.Name + "\nfunc Go2wasmCompileProbe() {}\n")
	}
	mod, err := e.CompileFiles(files)
	if err != nil {
		return "COMPILE", err.Error()
	}
	*size = strconv.Itoa(len(mod))
	ctx, cancel := context.WithTimeout(t.Context(), 90*time.Second)
	defer cancel()
	if action == "compile" {
		rt := engine.NewRuntime(ctx)
		defer rt.Close(ctx)
		if _, err := rt.CompileModule(ctx, mod); err != nil {
			return "INVALID", err.Error()
		}
		return "PASS", ""
	}
	want, err := os.ReadFile(filepath.Join(dir, strings.TrimSuffix(name, ".go")+".out"))
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	elapsed, err := timeMain(ctx, e, mod)
	if err != nil {
		if ctx.Err() != nil {
			return "TIMEOUT", ctx.Err().Error()
		}
		line, _, _ := strings.Cut(err.Error(), "\n")
		return "TRAP", line
	}
	if got := strings.ReplaceAll(out.String(), "\r\n", "\n"); got != string(want) {
		return "MISMATCH", fmt.Sprintf("want %.120q, got %.120q", want, got)
	}
	*runNS = strconv.FormatInt(elapsed.Nanoseconds(), 10)
	return "PASS", ""
}

// Time the complete SDK call, including module loading and initialization.
// Source compilation and comparison against the reference output are separate.
func timeMain(ctx context.Context, e *go2wasm.Engine, wasm []byte) (time.Duration, error) {
	start := time.Now()
	_, err := e.Call(ctx, wasm, "main")
	return time.Since(start), err
}

func writeUpstreamReport(t *testing.T, filename string, rows [][]string) {
	t.Helper()
	dir := os.Getenv("GO2WASM_REPORT_DIR")
	if dir == "" {
		return
	}
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	header := []string{"recipe", "file", "result", "detail", "wasm_bytes", "run_ns"}
	if filename == "examples.csv" || filename == "examples-extra.csv" {
		header[0], header[1] = "package", "example"
	}
	var buf bytes.Buffer
	w := csv.NewWriter(&buf)
	if err := w.Write(header); err != nil {
		t.Fatal(err)
	}
	if err := w.WriteAll(rows); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, filename), buf.Bytes(), 0644); err != nil {
		t.Fatal(err)
	}
}

// Original example IDs and eligibility only. Results and expected output
// always come from compiling the reference toolchain's actual programs.
//
//go:embed examples-go1.26.0.csv
var exampleManifest string

type exampleID struct{ pkg, name string }

func baselineExamples(t *testing.T) map[exampleID]string {
	t.Helper()
	rows, err := csv.NewReader(strings.NewReader(exampleManifest)).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	entries := make(map[exampleID]string)
	counts := map[string]int{}
	for _, row := range rows[1:] {
		key := exampleID{row[0], row[1]}
		if _, ok := entries[key]; ok {
			t.Fatalf("duplicate example %v", key)
		}
		entries[key] = row[2]
		counts[row[2]]++
	}
	if len(entries) != 672 || counts["ELIGIBLE"] != 610 || counts["NO_PLAY"] != 2 || counts["NO_OUTPUT"] != 60 {
		t.Fatalf("unexpected Go 1.26.0 example inventory: %v", counts)
	}
	return entries
}

// TestUpstreamExamples keeps the original report comparable as the SDK adds
// packages. The extra run selects the complement before running any examples.
func TestUpstreamExamples(t *testing.T) {
	mode := os.Getenv("GO2WASM_EXAMPLES")
	if mode != "1" && mode != "extra" {
		t.Skip("set GO2WASM_EXAMPLES=1 to check bundled packages against Go examples")
	}
	if runtime.Version() != "go1.26.0" {
		t.Fatal("set GOTOOLCHAIN=go1.26.0 for the reference library")
	}
	target := build.Default
	target.GOOS, target.GOARCH, target.CgoEnabled = "js", "wasm", false
	target.ToolTags = nil
	baseline := baselineExamples(t)
	extra := mode == "extra"
	packages := []string{"runtime", "unsafe"}
	err := fs.WalkDir(os.DirFS("../internal/stdlib/src"), ".", func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() && entry.Name() == "internal" {
			return fs.SkipDir
		}
		if entry.IsDir() && stdlib.Has(path) {
			packages = append(packages, path)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	slices.Sort(packages)
	// Each package runs its own examples in order. Bound concurrent
	// compilers and gather results in package order for reproducible CSVs.
	results := make([][][]string, len(packages))
	jobs := make(chan int, len(packages))
	for i := range packages {
		jobs <- i
	}
	close(jobs)
	t.Run("packages", func(t *testing.T) {
		for worker := range 2 {
			t.Run(strconv.Itoa(worker), func(t *testing.T) {
				t.Parallel()
				for i := range jobs {
					results[i] = upstreamPackageExamples(t, target, packages[i], baseline, extra)
				}
			})
		}
	})
	minimum := map[string]int{
		"context": 4, "encoding/json": 13, "encoding/xml": 5, "fmt": 17,
		"log": 2, "math/big": 14, "os": 5, "reflect": 8, "runtime": 2, "time": 36,
	}
	counts := map[string]int{}
	var rows [][]string
	for i, pkg := range packages {
		oldPassed := counts["PASS"]
		for _, row := range results[i] {
			counts[row[2]]++
		}
		rows = append(rows, results[i]...)
		passed := counts["PASS"] - oldPassed
		t.Logf("%-20s PASS=%d TOTAL=%d", pkg, passed, len(results[i]))
		if min := minimum[pkg]; !extra && passed < min {
			t.Errorf("%s: matched %d examples, want at least %d", pkg, passed, min)
		}
	}
	if extra {
		writeUpstreamReport(t, "examples-extra.csv", rows)
	} else {
		for _, row := range rows {
			key := exampleID{row[0], row[1]}
			status := row[2]
			if status != "NO_OUTPUT" && status != "NO_PLAY" {
				status = "ELIGIBLE"
			}
			if want := baseline[key]; status != want {
				t.Fatalf("example %v eligibility changed: %q, want %q", key, status, want)
			}
			delete(baseline, key)
		}
		if len(baseline) != 0 {
			t.Fatalf("missing %d original examples", len(baseline))
		}
		writeUpstreamReport(t, "examples.csv", rows)
	}
	t.Logf("Go 1.26.0 examples PACKAGES=%d TOTAL=%d NO_OUTPUT=%d NO_PLAY=%d IMPORT=%d COMPILE=%d PANIC=%d TRAP=%d TIMEOUT=%d MISMATCH=%d PASS=%d",
		len(packages), len(rows), counts["NO_OUTPUT"], counts["NO_PLAY"], counts["IMPORT"], counts["COMPILE"], counts["PANIC"], counts["TRAP"], counts["TIMEOUT"], counts["MISMATCH"], counts["PASS"])
	const minimumPassed = 537
	if !extra && counts["PASS"] < minimumPassed {
		t.Errorf("matched %d examples, want at least %d", counts["PASS"], minimumPassed)
	}
}

func upstreamPackageExamples(t *testing.T, target build.Context, pkg string, baseline map[exampleID]string, extra bool) [][]string {
	var rows [][]string
	dir := filepath.Join(runtime.GOROOT(), "src", pkg)
	files, err := filepath.Glob(filepath.Join(dir, "*_test.go"))
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range files {
		match, err := target.MatchFile(dir, filepath.Base(path))
		if err != nil {
			t.Fatal(err)
		}
		if !match {
			continue
		}
		fset := token.NewFileSet()
		// Preserve caller information in playable examples without
		// embedding the path to the SDK on the reporting machine.
		source, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		f, err := parser.ParseFile(fset, filepath.Base(path), source, parser.ParseComments)
		if err != nil {
			t.Fatal(err)
		}
		for _, ex := range doc.Examples(f) {
			name := "Example" + ex.Name
			if _, original := baseline[exampleID{pkg, name}]; original == extra {
				continue
			}
			var size, runNS string
			status, reason := runUpstreamExample(t, &size, &runNS, fset, ex, pkg, f.Name.Name)
			rows = append(rows, []string{pkg, name, status, reason, size, runNS})
			if status != "PASS" {
				t.Logf("%-10s %s.Example%s %s", status, pkg, ex.Name, reason)
			}
		}
	}
	return rows
}

func runUpstreamExample(t *testing.T, size, runNS *string, fset *token.FileSet, ex *doc.Example, pkg, name string) (status, detail string) {
	t.Helper()
	defer func() {
		if v := recover(); v != nil {
			status, detail = "PANIC", fmt.Sprint(v)
		}
	}()
	if ex.Output == "" && !ex.EmptyOutput {
		return "NO_OUTPUT", ""
	}
	if ex.Play == nil {
		return "NO_PLAY", ""
	}
	// go/doc renames the test package to main, changing %T for local
	// types. Restore its identity and invoke it from a small test driver.
	ex.Play.Name = ast.NewIdent(name)
	for _, decl := range ex.Play.Decls {
		if fn, ok := decl.(*ast.FuncDecl); ok && fn.Recv == nil && fn.Name.Name == "main" {
			fn.Name = ast.NewIdent("Example" + ex.Name)
		}
	}
	var src, output bytes.Buffer
	cfg := printer.Config{Mode: printer.SourcePos | printer.RawFormat}
	if err := cfg.Fprint(&src, fset, ex.Play); err != nil {
		t.Fatal(err)
	}
	// Synthesized ast.Files can have a nil Imports field. Inspect the
	// actual Go program that the frontend receives.
	file, err := parser.ParseFile(token.NewFileSet(), "example.go", src.Bytes(), parser.ImportsOnly)
	if err != nil {
		t.Fatal(err)
	}
	usesFiles := false
	for _, imp := range file.Imports {
		path, err := strconv.Unquote(imp.Path.Value)
		if err != nil {
			t.Fatal(err)
		}
		if path != "runtime" && !stdlib.Has(path) {
			return "IMPORT", path
		}
		usesFiles = usesFiles || path == "os" || path == "io/ioutil"
	}
	engine := go2wasm.New()
	engine.Output = &output
	examplePath := pkg + "_test"
	engine.Packages = map[string]map[string][]byte{examplePath: {"example.go": src.Bytes()}}
	driver := fmt.Sprintf("package main\nimport example %q\n", examplePath)
	if pkg == "time" {
		driver += "import \"time\"\n"
	}
	if usesFiles || pkg == "flag" {
		// go test captures stdout only. Isolate flag diagnostics from
		// the SDK's default combined console without editing the example.
		driver += `import "os"
func init() {
	f, err := os.OpenFile(os.DevNull, os.O_WRONLY, 0)
	if err != nil { panic(err) }
	os.Stderr = f
}
`
	}
	if usesFiles {
		// Like go test, run in the package directory with real testdata.
		// The SDK exposes only a read-only /goroot, never the host cwd.
		engine.GOROOT = runtime.GOROOT()
		driver += fmt.Sprintf("func init() { if err := os.Chdir(%q); err != nil { panic(err) } }\n", "/goroot/src/"+pkg)
	}
	if pkg == "time" {
		// Go's src/time/internal_test.go forces US/Pacific for the suite.
		driver += `func init() {
	zone, err := time.LoadLocation("America/Los_Angeles")
	if err != nil { panic(err) }
	time.Local = zone
}
`
	}
	wasm, err := engine.Compile("driver.go", []byte(driver+"func main() { example.Example"+ex.Name+"() }\n"))
	if err != nil {
		return "COMPILE", err.Error()
	}
	*size = strconv.Itoa(len(wasm))
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	elapsed, err := timeMain(ctx, engine, wasm)
	if err != nil {
		if ctx.Err() != nil {
			return "TIMEOUT", ctx.Err().Error()
		}
		line, _, _ := strings.Cut(err.Error(), "\n")
		return "TRAP", line
	}
	got, want := strings.TrimSpace(output.String()), strings.TrimSpace(ex.Output)
	if ex.Unordered {
		got = strings.Join(slices.Sorted(strings.SplitSeq(got, "\n")), "\n")
		want = strings.Join(slices.Sorted(strings.SplitSeq(want, "\n")), "\n")
	}
	if got != want {
		return "MISMATCH", fmt.Sprintf("got %.140q, want %.140q", got, want)
	}
	*runNS = strconv.FormatInt(elapsed.Nanoseconds(), 10)
	return "PASS", ""
}
