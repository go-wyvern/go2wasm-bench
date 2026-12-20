// Command games compares compilation of local SPX archives. It never runs a
// game. The only public output is a manifest-indexed set of measurements.
package main

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"runtime/debug"
	"strings"
	"time"
)

const compiler = "github.com/go-wyvern/go2wasm"
const spx = "github.com/goplus/spx/v4"

type Report struct {
	Go       string `json:"go"`
	SPX      string `json:"spx"`
	IXGo     string `json:"ixgo"`
	Go2Wasm  string `json:"go2wasm"`
	Platform string `json:"platform"`
	Runs     int    `json:"runs"`
	Games    []Game `json:"games"`
}
type Game struct {
	ID               string  `json:"id"`
	Suite            string  `json:"suite"`
	SourceBytes      int     `json:"sourceBytes,omitempty"`
	DuplicateScripts int     `json:"duplicateScripts,omitempty"`
	XGoMS            float64 `json:"xgoMs,omitempty"`
	XGoStatus        string  `json:"xgoStatus"`
	Pair
	Expressions *Pair `json:"expressions,omitempty"`
}
type Pair struct {
	Count      int     `json:"count,omitempty"`
	GoBytes    int     `json:"goBytes,omitempty"`
	IXGoMS     float64 `json:"ixgoMs,omitempty"`
	IXGoStatus string  `json:"ixgoStatus"`
	IXGoReason string  `json:"ixgoReason,omitempty"`
	WasmMS     float64 `json:"wasmMs,omitempty"`
	WasmStatus string  `json:"wasmStatus"`
	WasmReason string  `json:"wasmReason,omitempty"`
	WasmBytes  int     `json:"wasmBytes,omitempty"`
}

func main() {
	manifest := flag.String("manifest", "../corpus/manifest.csv", "CSV containing id,suite")
	dir := flag.String("xbp", "", "directory with <id>.xbp archives")
	runs := flag.Int("runs", 3, "odd number of measured builds per backend")
	probe := flag.Bool("probe-host", false, "diagnose CompileHost on SPX alone, without loading games")
	one := flag.String("worker", "", "internal isolated benchmark process")
	flag.Parse()
	if *runs < 1 || *runs > 11 || *runs%2 == 0 {
		fatal(errors.New("runs must be odd, from 1 through 11"))
	}
	if *one != "" {
		// A private file descriptor keeps compiler diagnostics out of results.
		output := os.NewFile(3, "result")
		defer output.Close()
		sources, err := dependencies(os.Stdin)
		if err != nil {
			fatal(err)
		}
		result := measure(*one, sources, *runs)
		if err := json.NewEncoder(output).Encode(result); err != nil {
			fatal(err)
		}
		return
	}
	if *probe {
		if err := probeHost(); err != nil {
			fatal(err)
		}
		return
	}
	if *dir == "" || flag.NArg() != 0 {
		fatal(errors.New("usage: games -xbp <dir> [-manifest file] [-runs 3]"))
	}
	if err := run(*manifest, *dir, *runs); err != nil {
		fatal(err)
	}
}

func fatal(err error) { fmt.Fprintln(os.Stderr, err); os.Exit(1) }

func run(manifest, dir string, runs int) error {
	f, err := os.Open(manifest)
	if err != nil {
		return err
	}
	defer f.Close()
	rows, err := csv.NewReader(f).ReadAll()
	if err != nil {
		return err
	}
	if len(rows) < 2 || len(rows[0]) < 2 || rows[0][0] != "id" || rows[0][1] != "suite" {
		return errors.New("expected id,suite CSV")
	}
	id := regexp.MustCompile(`^[0-9]{1,16}$`)
	seen := map[string]bool{}
	for _, row := range rows[1:] {
		if !id.MatchString(row[0]) || seen[row[0]] || (row[1] != "favorite" && row[1] != "extra") {
			return errors.New("invalid suite or invalid/duplicate project ID")
		}
		seen[row[0]] = true
	}
	report := Report{Go: runtime.Version(), Platform: runtime.GOOS + "/" + runtime.GOARCH, Runs: runs}
	info, ok := debug.ReadBuildInfo()
	if !ok {
		return errors.New("missing build information")
	}
	for _, dep := range info.Deps {
		switch dep.Path {
		case compiler:
			// Tie the full SHA to the module version. Never silently attribute a
			// modified local checkout to the published compiler.
			report.Go2Wasm = dep.Version
			if dep.Version == "v0.0.0-20261220022939-361e12528180" {
				report.Go2Wasm = "361e12528180004909dadc956245e656f06fb523"
			}
		case spx:
			report.SPX = dep.Version
		case "github.com/goplus/ixgo":
			report.IXGo = dep.Version
		default:
			continue
		}
		if dep.Replace != nil {
			return fmt.Errorf("untracked replacement of %s", dep.Path)
		}
	}
	if report.Go2Wasm == "" || report.SPX == "" || report.IXGo == "" {
		return errors.New("missing dependency versions")
	}
	deps, err := listDependencies()
	if err != nil {
		return err
	}
	self, err := os.Executable()
	if err != nil {
		return err
	}
	for index, row := range rows[1:] {
		file := filepath.Join(dir, row[0]+".xbp")
		result, err := worker(self, file, deps, runs)
		if err != nil {
			fmt.Fprintf(os.Stderr, "%s: %v\n", row[0], err)
		}
		result.ID, result.Suite = row[0], row[1]
		report.Games = append(report.Games, result)
		fmt.Fprintf(os.Stderr, "%d/%d %s %s %s %s\n", index+1, len(rows)-1, row[0], result.XGoStatus, result.IXGoStatus, result.WasmStatus)
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	return enc.Encode(report)
}

// Use a fresh process per game so that caches and SPX globals cannot leak
// across projects. Stop pathological builds without dropping the row.
func worker(self, file string, deps []byte, runs int) (Game, error) {
	failed := Game{XGoStatus: "worker_error", Pair: Pair{IXGoStatus: "not_run", WasmStatus: "not_run"}}
	r, w, err := os.Pipe()
	if err != nil {
		return failed, err
	}
	defer r.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, self, "-worker", file, "-runs", fmt.Sprint(runs))
	cmd.Env = append(os.Environ(), "GOMAXPROCS=2", "GOMEMLIMIT=768MiB")
	cmd.Stdin = bytes.NewReader(deps)
	cmd.ExtraFiles = []*os.File{w}
	err = cmd.Start()
	w.Close()
	if err != nil {
		return failed, err
	}
	var g Game
	decode := json.NewDecoder(io.LimitReader(r, 64<<10)).Decode(&g)
	if err = cmd.Wait(); err != nil {
		if ctx.Err() != nil {
			failed.XGoStatus = "timeout"
		}
		return failed, err
	}
	if decode != nil {
		return failed, decode
	}
	return g, nil
}

// Include real js/wasm dependencies, including GOROOT packages absent from
// go2wasm's built-in library. Never provide hand-written SPX stand-ins.
func dependencies(r io.Reader) (map[string]map[string][]byte, error) {
	type pkg struct {
		Dir, ImportPath string
		GoFiles         []string
	}
	var packages []pkg
	var bundled string
	dec := json.NewDecoder(r)
	for dec.More() {
		var p pkg
		if err := dec.Decode(&p); err != nil {
			return nil, err
		}
		if p.ImportPath == compiler+"/internal/stdlib" {
			bundled = filepath.Join(p.Dir, "src")
		}
		packages = append(packages, p)
	}
	if bundled == "" {
		return nil, errors.New("missing builtin package source directory")
	}
	files := map[string]map[string][]byte{}
	for _, p := range packages {
		if p.ImportPath == "unsafe" || p.ImportPath == "runtime" || strings.HasPrefix(p.ImportPath, compiler+"/") {
			continue
		}
		embedded, err := filepath.Glob(filepath.Join(bundled, p.ImportPath, "*.go"))
		if err != nil {
			return nil, err
		}
		if len(embedded) > 0 {
			continue
		}
		sources := map[string][]byte{}
		for _, name := range p.GoFiles {
			data, err := os.ReadFile(filepath.Join(p.Dir, name))
			if err != nil {
				return nil, err
			}
			sources[name] = data
		}
		files[p.ImportPath] = sources
	}
	return files, nil
}

func listDependencies() ([]byte, error) {
	list := exec.Command("go", "list", "-mod=readonly", "-deps", "-json=Dir,ImportPath,GoFiles", spx, spx+"/pkg/scratchcompat", "github.com/qiniu/x/xgo", "github.com/qiniu/x/xgo/ng", compiler+"/internal/stdlib")
	list.Env = append(os.Environ(), "GOOS=js", "GOARCH=wasm", "CGO_ENABLED=0")
	list.Stderr = os.Stderr
	return list.Output()
}
