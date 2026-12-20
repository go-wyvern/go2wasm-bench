// Command games builds the reference SPX host and guests from local archives.
// Compiler timings are measured separately by the browser Workers.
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
	"time"

	"github.com/go-wyvern/go2wasm-bench/games/adapter"
)

const compiler = "github.com/go-wyvern/go2wasm"
const spx = "github.com/goplus/spx/v4"

type Report struct {
	CompilerCommitTime int64 `json:"compilerCommitTime,omitempty"`

	Go       string `json:"go"`
	SPX      string `json:"spx"`
	IXGo     string `json:"ixgo"`
	Go2Wasm  string `json:"go2wasm"`
	Platform string `json:"platform"`
	Games    []Game `json:"games"`
}
type Game struct {
	ID               string `json:"id"`
	Suite            string `json:"suite"`
	SourceBytes      int    `json:"sourceBytes,omitempty"`
	DuplicateScripts int    `json:"duplicateScripts,omitempty"`
	XGoStatus        string `json:"xgoStatus"`
	GoBytes          int    `json:"goBytes,omitempty"`
	GoSHA256         string `json:"goSHA256,omitempty"`
	WasmStatus       string `json:"wasmStatus"`
	WasmReason       string `json:"wasmReason,omitempty"`
	WasmBytes        int    `json:"wasmBytes,omitempty"`
}

func main() {
	manifest := flag.String("manifest", "../corpus/manifest.csv", "CSV containing id,suite")
	dir := flag.String("xbp", "", "directory with <id>.xbp archives")
	out := flag.String("out", "", "write each validated <id>.wasm to this directory")
	hostFile := flag.String("host", "", "link against an existing host such as ispx-lite.wasm (default builds a scene host)")
	one := flag.String("worker", "", "internal isolated build process")
	flag.Parse()
	if *one != "" {
		// A private file descriptor keeps compiler diagnostics out of results.
		output := os.NewFile(3, "result")
		defer output.Close()
		host, err := io.ReadAll(os.Stdin)
		if err != nil {
			fatal(err)
		}
		result := buildGuest(*one, host, *out)
		if err := json.NewEncoder(output).Encode(result); err != nil {
			fatal(err)
		}
		return
	}
	if *dir == "" || flag.NArg() != 0 {
		fatal(errors.New("usage: games -xbp <dir> [-manifest file] [-out dir] [-host path]"))
	}
	if err := run(*manifest, *dir, *out, *hostFile); err != nil {
		fatal(err)
	}
}

func fatal(err error) { fmt.Fprintln(os.Stderr, err); os.Exit(1) }

func run(manifest, dir, out, hostFile string) error {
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
		if !id.MatchString(row[0]) || seen[row[0]] || row[1] != "favorite" {
			return errors.New("invalid suite or invalid/duplicate project ID")
		}
		seen[row[0]] = true
	}
	report := Report{Go: runtime.Version(), Platform: runtime.GOOS + "/" + runtime.GOARCH}
	info, ok := debug.ReadBuildInfo()
	if !ok {
		return errors.New("missing build information")
	}
	for _, dep := range info.Deps {
		switch dep.Path {
		case compiler:
			// Tie the full SHA to the module version. Never silently attribute a
			// modified local checkout to the published compiler.
			if dep.Replace != nil {
				report.Go2Wasm = "local"
				continue
			}
			report.Go2Wasm, report.CompilerCommitTime, err = compilerRevision(dep.Version)
			if err != nil {
				return err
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
	var host []byte
	if hostFile != "" {
		host, err = os.ReadFile(hostFile)
	} else {
		host, err = adapter.Host()
	}
	if err != nil {
		return fmt.Errorf("prepare host: %w", err)
	}
	if err := validate(host); err != nil {
		return fmt.Errorf("validate host: %w", err)
	}
	if out != "" {
		// An orphaned guest from another revision could mask a failed build.
		for _, row := range rows[1:] {
			dest := filepath.Join(out, row[0]+".wasm")
			if _, err := os.Stat(dest); err == nil {
				return fmt.Errorf("use a fresh output directory: %s already exists", dest)
			} else if !os.IsNotExist(err) {
				return err
			}
		}
		if err := os.MkdirAll(out, 0700); err != nil {
			return err
		}
		if hostFile == "" {
			if err := os.WriteFile(filepath.Join(out, "host.wasm"), host, 0600); err != nil {
				return err
			}
		}
	}
	self, err := os.Executable()
	if err != nil {
		return err
	}
	for index, row := range rows[1:] {
		file := filepath.Join(dir, row[0]+".xbp")
		result, err := worker(self, file, host, out)
		if err != nil {
			fmt.Fprintf(os.Stderr, "%s: %v\n", row[0], err)
		}
		result.ID, result.Suite = row[0], row[1]
		report.Games = append(report.Games, result)
		fmt.Fprintf(os.Stderr, "%d/%d %s %s %s\n", index+1, len(rows)-1, row[0], result.XGoStatus, result.WasmStatus)
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	return enc.Encode(report)
}

// Use a fresh process per game so that caches and SPX globals cannot leak
// across projects. Stop pathological builds without dropping the row.
func worker(self, file string, host []byte, out string) (Game, error) {
	failed := Game{XGoStatus: "worker_error", WasmStatus: "not_run"}
	r, w, err := os.Pipe()
	if err != nil {
		return failed, err
	}
	defer r.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, self, "-worker", file, "-out", out)
	cmd.Env = append(os.Environ(), "GOMAXPROCS=2", "GOMEMLIMIT=768MiB")
	cmd.Stdin = bytes.NewReader(host)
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

// Resolve the full revision of the compiler built into this executable.
func compilerRevision(version string) (string, int64, error) {
	out, err := exec.Command("go", "mod", "download", "-json", compiler+"@"+version).Output()
	if err != nil {
		return "", 0, err
	}
	var module struct {
		Info   string
		Origin struct{ Hash string }
	}
	if json.Unmarshal(out, &module) != nil || !regexp.MustCompile(`^[0-9a-f]{40}$`).MatchString(module.Origin.Hash) {
		return "", 0, fmt.Errorf("unknown compiler revision for %s", version)
	}
	meta, err := os.ReadFile(module.Info)
	if err != nil {
		return "", 0, err
	}
	var info struct {
		Time    time.Time
		Version string
	}
	if json.Unmarshal(meta, &info) != nil || info.Version != version || info.Time.IsZero() {
		return "", 0, fmt.Errorf("missing compiler time for %s", version)
	}
	return module.Origin.Hash, info.Time.Unix(), nil
}
