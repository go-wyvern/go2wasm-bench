// Command native-original builds an original-package SPX host and raw games.
package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/go-wyvern/go2wasm/compiler"
)

const controlPath = "github.com/goplus/spx/v4/go2wasmrunneroriginal/control"

type inputPackage struct {
	ImportPath, Dir     string
	GoFiles, EmbedFiles []string
	Standard            bool
}

func main() {
	runner := flag.String("runner", "runner-original", "original runner source directory")
	output := flag.String("o", "ispx-original.wasm", "output host")
	guestDir := flag.String("guests", "", "directory containing raw <id>.go game sources")
	one := flag.String("game", "", "compile only this numeric guest ID")
	measureHost := flag.String("measure-host", "", "measure raw guests against this existing Host")
	reportDir := flag.String("report-dir", "", "write per-game measurements and Guests here")
	checkSize := flag.Bool("check-size", false, "fail after reporting every game if any Guest exceeds 5x source size")
	ciHost := flag.String("ci-host", "", "build the original Favorite corpus against this Host and write the CI report to stdout")
	xbp := flag.String("xbp", "", "directory containing Favorite <id>.xbp projects")
	manifest := flag.String("manifest", "../corpus/manifest.csv", "Favorite corpus CSV manifest")
	ciWorker := flag.String("ci-worker", "", "internal isolated Favorite build")
	flag.Parse()
	var err error
	if *ciWorker != "" {
		err = writeCIWorker(*ciWorker, *ciHost, *reportDir)
	} else if *ciHost != "" {
		err = buildCICorpus(*ciHost, *xbp, *manifest, *reportDir, *one)
	} else if *measureHost != "" {
		err = measureGuests(*measureHost, *guestDir, *reportDir, *one, *checkSize)
	} else {
		err = build(*runner, *output, *guestDir, *one)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func build(runner, output, guestDir, one string) error {
	// Resolve the embedded compiler from the same checkout that is building
	// this host. Temporary module files leave the selected upstream tree intact.
	work, err := os.MkdirTemp("", "go2wasm-original-module-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(work)
	for _, name := range []string{"go.mod", "go.sum"} {
		data, err := os.ReadFile(filepath.Join(runner, name))
		if err != nil {
			return err
		}
		if err := os.WriteFile(filepath.Join(work, name), data, 0644); err != nil {
			return err
		}
	}
	moduleFile := filepath.Join(work, "go.mod")
	compilerDir := os.Getenv("GO2WASM_COMPILER_DIR")
	if compilerDir != "" {
		edit := exec.Command("go", "mod", "edit", "-modfile="+moduleFile, "-replace=github.com/go-wyvern/go2wasm="+compilerDir)
		edit.Dir = runner
		if data, err := edit.CombinedOutput(); err != nil {
			return fmt.Errorf("select compiler sources: %w: %s", err, data)
		}
	}
	args := []string{"list", "-mod=mod", "-deps", "-json=ImportPath,Dir,GoFiles,EmbedFiles,Standard"}
	tags := "go2wasm_wide"
	if os.Getenv("GO2WASM_RUNNER_PRECOMPILED") == "1" {
		tags += ",ispx_precompiled"
	}
	if os.Getenv("GO2WASM_RUNNER_BENCH") == "1" {
		tags += ",ispx_bench"
	}
	args = append(args, "-tags="+tags)
	args = append(args, ".")
	cmd := exec.Command("go", args...)
	cmd.Dir = runner
	cmd.Env = append(os.Environ(), "GOOS=js", "GOARCH=wasm", "CGO_ENABLED=0", "GOWORK=off", "GOFLAGS=-modfile="+moduleFile)
	cmd.Stderr = os.Stderr
	raw, err := cmd.Output()
	if err != nil {
		return fmt.Errorf("resolve original runner: %w", err)
	}
	var inputs []inputPackage
	decoder := json.NewDecoder(bytes.NewReader(raw))
	for {
		var p inputPackage
		if err := decoder.Decode(&p); err != nil {
			if err == io.EOF {
				break
			}
			return err
		}
		inputs = append(inputs, p)
	}
	deps := make(map[string]map[string][]byte)
	var app map[string][]byte
	for _, p := range inputs {
		if p.Standard {
			continue
		}
		if p.ImportPath == "github.com/visualfc/gid" {
			// Use the library's upstream portable fallback for this runtime.
			p.GoFiles = []string{"gid.go", "gid_slow.go"}
		}
		files := make(map[string][]byte)
		for _, name := range p.GoFiles {
			data, err := os.ReadFile(filepath.Join(p.Dir, name))
			if err != nil {
				return err
			}
			files[name] = data
		}
		for _, name := range p.EmbedFiles {
			data, err := os.ReadFile(filepath.Join(p.Dir, name))
			if err != nil {
				return err
			}
			files[compiler.EmbedPrefix+filepath.ToSlash(name)] = data
		}
		if p.ImportPath == "github.com/goplus/spx/v4/go2wasmrunneroriginal" {
			app = files
		} else {
			deps[p.ImportPath] = files
		}
	}
	if app == nil {
		return fmt.Errorf("runner package was not selected: %s", runner)
	}
	builder := compiler.New()
	builder.IntBits = 64
	builder.WallClock = true
	builder.MaxMemoryPages = 16384
	builder.Packages = deps
	started := time.Now()
	host, err := builder.CompileHostPackages(app, "github.com/goplus/spx/v4", "github.com/goplus/spx/v4/pkg/scratchcompat", controlPath)
	if err != nil {
		return fmt.Errorf("compile original host: %w", err)
	}
	fmt.Fprintf(os.Stderr, "original host bytes=%d elapsed=%s\n", len(host), time.Since(started))
	if err := os.WriteFile(output, host, 0644); err != nil {
		return err
	}
	metadata, err := json.Marshal(map[string]any{
		"hostCompileMS": float64(time.Since(started)) / float64(time.Millisecond),
		"hostBuildTags": strings.Split(tags, ","),
		"hostPackages": []string{"github.com/goplus/spx/v4", "github.com/goplus/spx/v4/pkg/scratchcompat", controlPath},
		"intBits": 64, "wallClock": true, "maxMemoryPages": 16384,
	})
	if err != nil {
		return err
	}
	if err := os.WriteFile(output+".build.json", append(metadata, '\n'), 0644); err != nil {
		return err
	}
	if guestDir == "" {
		return nil
	}
	paths, err := filepath.Glob(filepath.Join(guestDir, "*.go"))
	if err != nil {
		return err
	}
	sort.Strings(paths)
	for _, p := range paths {
		id := strings.TrimSuffix(filepath.Base(p), ".go")
		if one != "" && id != one {
			continue
		}
		source, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		files := map[string][]byte{"xgo_autogen.go": source, "go2wasm_entry.go": GuestEntry()}
		started := time.Now()
		guest, err := compiler.New().CompileGuest(files, host)
		if err != nil {
			return fmt.Errorf("compile original game %s: %w", id, err)
		}
		path := filepath.Join(filepath.Dir(output), id+".wasm")
		if err := os.WriteFile(path, guest, 0644); err != nil {
			return err
		}
		fmt.Fprintf(os.Stderr, "original guest id=%s goBytes=%d wasmBytes=%d elapsed=%s\n", id, len(source), len(guest), time.Since(started))
	}
	return nil
}

func GuestEntry() []byte {
	return []byte("package main\nimport control \"" + controlPath + "\"\nfunc Go2WasmStart(){ if err:=control.Start(main); err!=nil { panic(err) } }\n")
}
