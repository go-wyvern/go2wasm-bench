package main

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"runtime/debug"
	"strings"
	"testing/fstest"
	"time"

	"github.com/go-wyvern/go2wasm/compiler"
	"github.com/goplus/ixgo"
	"github.com/goplus/ixgo/xgobuild"
	"github.com/goplus/spx/v4/pkg/ispx"
)

// The native timings are diagnostics. The paired browser Workers measure the
// acceptance comparison; the report keeps these separate from that browser data.
type corpusGame struct {
	ID               string  `json:"id"`
	Suite            string  `json:"suite"`
	SourceBytes      int     `json:"sourceBytes,omitempty"`
	DuplicateScripts int     `json:"duplicateScripts,omitempty"`
	XGoStatus        string  `json:"xgoStatus"`
	GoBytes          int     `json:"goBytes,omitempty"`
	GoSHA256         string  `json:"goSHA256,omitempty"`
	WasmStatus       string  `json:"wasmStatus"`
	WasmBytes        int     `json:"wasmBytes,omitempty"`
	WasmSHA256       string  `json:"wasmSHA256,omitempty"`
	NativeXGoMS      float64 `json:"xgoMS,omitempty"`
	NativeCompileMS  float64 `json:"compileMS,omitempty"`
	NativePrepareMS  float64 `json:"prepareMS,omitempty"`
	NativePreparedMS float64 `json:"preparedMS,omitempty"`
	NativeIXGoMS     float64 `json:"nativeIXGoMS,omitempty"`
	IXGoStatus       string  `json:"ixgoStatus,omitempty"`
}

type corpusReport struct {
	Go         string         `json:"go"`
	SPX        string         `json:"spx"`
	IXGo       string         `json:"ixgo"`
	Go2Wasm    string         `json:"go2wasm"`
	Platform   string         `json:"platform"`
	Games      []corpusGame   `json:"games"`
	Provenance map[string]any `json:"provenance"`
}

type projectScripts struct{ fstest.MapFS }

func (projectScripts) Join(parts ...string) string { return path.Join(parts...) }
func (projectScripts) Base(name string) string    { return path.Base(name) }
func (projectScripts) Abs(string) (string, error) { return "", errors.ErrUnsupported }

// Match the existing SPX project reader: only root script files are inputs,
// and the last archive entry wins when an archive repeats a script path.
func readProjectScripts(file string, row *corpusGame) (projectScripts, error) {
	scripts := projectScripts{make(fstest.MapFS)}
	z, err := zip.OpenReader(file)
	if err != nil {
		return scripts, err
	}
	defer z.Close()
	remaining := int64(16 << 20)
	for _, entry := range z.File {
		if !fs.ValidPath(entry.Name) || strings.ContainsAny(entry.Name, "/\\") {
			continue
		}
		switch path.Ext(entry.Name) {
		case ".spx", ".xgo", ".gop", ".go":
		default:
			continue
		}
		if !entry.Mode().IsRegular() || entry.UncompressedSize64 > uint64(remaining) {
			return scripts, fs.ErrInvalid
		}
		f, err := entry.Open()
		if err != nil {
			return scripts, err
		}
		data, err := io.ReadAll(io.LimitReader(f, remaining+1))
		f.Close()
		remaining -= int64(len(data))
		if err != nil || remaining < 0 {
			return scripts, fs.ErrInvalid
		}
		if old := scripts.MapFS[entry.Name]; old != nil {
			row.DuplicateScripts++
			row.SourceBytes -= len(old.Data)
		}
		scripts.MapFS[entry.Name] = &fstest.MapFile{Data: data}
		row.SourceBytes += len(data)
	}
	if row.SourceBytes == 0 {
		return scripts, fs.ErrInvalid
	}
	return scripts, nil
}

func buildCIGame(file, hostFile, output string) (row corpusGame, err error) {
	row.XGoStatus, row.WasmStatus = "not_run", "not_run"
	scripts, err := readProjectScripts(file, &row)
	if err != nil {
		row.XGoStatus = "invalid_xbp"
		return row, err
	}
	ctx := ispx.NewContext(ixgo.SupportMultipleInterp | ixgo.EnableCachedReg | xgobuild.StaticLoad)
	if err := ispx.Init(ctx); err != nil {
		row.XGoStatus = "init_error"
		return row, err
	}
	started := time.Now()
	source, err := xgobuild.BuildFSDir(ctx, scripts, ".")
	row.NativeXGoMS = millisecondsSince(started)
	if err != nil {
		row.XGoStatus = "compile_error"
		return row, err
	}
	row.XGoStatus, row.GoBytes, row.GoSHA256 = "ok", len(source), digest(source)
	name := strings.TrimSuffix(filepath.Base(file), ".xbp")
	if err := os.WriteFile(filepath.Join(output, name+".go"), source, 0644); err != nil {
		row.WasmStatus = "write_error"
		return row, err
	}

	// This exactly matches SPX's Go -> interp boundary: LoadFile + NewInterp.
	// XGo generation, context setup, and execution are outside the measurement.
	started = time.Now()
	pkg, err := ctx.LoadFile("main.go", source)
	if err == nil {
		interp, interpErr := ctx.NewInterp(pkg)
		err = interpErr
		row.NativeIXGoMS = millisecondsSince(started)
		if interpErr == nil {
			interp.UnsafeRelease()
		}
	}
	if err != nil {
		row.IXGoStatus = "compile_error"
		return row, err
	}
	row.IXGoStatus = "ok"
	host, err := os.ReadFile(hostFile)
	if err != nil {
		return row, err
	}
	files := map[string][]byte{"xgo_autogen.go": source, "go2wasm_entry.go": GuestEntry()}
	started = time.Now()
	cold, err := compiler.New().CompileGuest(files, host)
	row.NativeCompileMS = millisecondsSince(started)
	if err != nil {
		row.WasmStatus = "compile_error"
		return row, err
	}
	started = time.Now()
	prepared, err := compiler.New().PrepareGuests(host)
	row.NativePrepareMS = millisecondsSince(started)
	if err != nil {
		row.WasmStatus = "prepare_error"
		return row, err
	}
	started = time.Now()
	wasm, err := prepared(files)
	row.NativePreparedMS = millisecondsSince(started)
	if err != nil {
		row.WasmStatus = "compile_error"
		return row, err
	}
	if !bytes.Equal(wasm, cold) {
		row.WasmStatus = "nondeterministic_wasm"
		return row, fmt.Errorf("cold and prepared Guest Wasm differ")
	}
	if err := os.WriteFile(filepath.Join(output, name+".wasm"), wasm, 0644); err != nil {
		row.WasmStatus = "write_error"
		return row, err
	}
	row.WasmStatus, row.WasmBytes, row.WasmSHA256 = "ok", len(wasm), digest(wasm)
	return row, nil
}

func writeCIWorker(file, host, output string) error {
	result := os.NewFile(3, "result")
	defer result.Close()
	row, err := buildCIGame(file, host, output)
	if err != nil {
		fmt.Fprintln(os.Stderr, filepath.Base(file)+":", err)
	}
	// Failed rows still reach the parent and its archived report.
	return json.NewEncoder(result).Encode(row)
}

func corpusWorker(self, file, host, output string) (corpusGame, error) {
	r, w, err := os.Pipe()
	if err != nil {
		return corpusGame{}, err
	}
	defer r.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, self, "-ci-worker", file, "-ci-host", host, "-report-dir", output)
	cmd.Env = append(os.Environ(), "GOMAXPROCS=2")
	cmd.Stderr = os.Stderr
	cmd.ExtraFiles = []*os.File{w}
	if err := cmd.Start(); err != nil {
		w.Close()
		return corpusGame{}, err
	}
	w.Close()
	var row corpusGame
	decodeErr := json.NewDecoder(io.LimitReader(r, 1<<20)).Decode(&row)
	if err := cmd.Wait(); err != nil {
		return corpusGame{XGoStatus: "worker_error", WasmStatus: "not_run"}, err
	}
	return row, decodeErr
}

func buildCICorpus(hostFile, archives, manifest, output, one string) error {
	if archives == "" || output == "" {
		return fmt.Errorf("-ci-host requires -xbp and -report-dir")
	}
	f, err := os.Open(manifest)
	if err != nil {
		return err
	}
	rows, err := csv.NewReader(f).ReadAll()
	f.Close()
	if err != nil {
		return err
	}
	if len(rows) < 2 || len(rows[0]) < 2 || rows[0][0] != "id" || rows[0][1] != "suite" {
		return fmt.Errorf("expected id,suite Favorite corpus manifest")
	}
	host, err := os.ReadFile(hostFile)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(output, 0755); err != nil {
		return err
	}
	report := corpusReport{Go: runtime.Version(), Platform: runtime.GOOS + "/" + runtime.GOARCH,
		Provenance: map[string]any{"architecture": "original-spx-host-guest-v1", "host": map[string]any{"sha256": digest(host), "bytes": len(host)},
			"nativeCompileTimingScope": "fresh process per game; cold CompileGuest, PrepareGuests, prepared compile, and ixgo LoadFile+NewInterp measured separately; browser Workers provide acceptance timings"}}
	info, ok := debug.ReadBuildInfo()
	if !ok {
		return fmt.Errorf("missing native build information")
	}
	for _, dep := range info.Deps {
		switch dep.Path {
		case "github.com/go-wyvern/go2wasm":
			if dep.Replace == nil {
				return fmt.Errorf("CI corpus must use the explicitly selected go2wasm checkout")
			}
			report.Go2Wasm = "local"
		case "github.com/goplus/ixgo":
			report.IXGo = dep.Version
		case "github.com/goplus/spx/v4":
			report.SPX = dep.Version
		}
	}
	if report.Go2Wasm != "local" || report.IXGo == "" || report.SPX == "" {
		return fmt.Errorf("missing selected compiler or reference dependency versions")
	}
	self, err := os.Executable()
	if err != nil {
		return err
	}
	seen, failures := make(map[string]bool), 0
	for _, entry := range rows[1:] {
		if len(entry) < 2 || !regexp.MustCompile(`^[0-9]{1,16}$`).MatchString(entry[0]) || entry[1] != "favorite" || seen[entry[0]] {
			return fmt.Errorf("invalid or duplicate Favorite manifest entry")
		}
		seen[entry[0]] = true
		if one != "" && entry[0] != one {
			continue
		}
		for _, suffix := range []string{".go", ".wasm"} {
			if _, err := os.Stat(filepath.Join(output, entry[0]+suffix)); !os.IsNotExist(err) {
				return fmt.Errorf("use a fresh Guest output directory: %s%s already exists", entry[0], suffix)
			}
		}
		row, err := corpusWorker(self, filepath.Join(archives, entry[0]+".xbp"), hostFile, output)
		if err != nil {
			fmt.Fprintln(os.Stderr, entry[0]+":", err)
			row.XGoStatus, row.WasmStatus = "worker_error", "not_run"
		}
		row.ID, row.Suite = entry[0], entry[1]
		if row.WasmStatus != "ok" || row.IXGoStatus != "ok" {
			failures++
		}
		report.Games = append(report.Games, row)
		fmt.Fprintf(os.Stderr, "%d/%d original %s XGo=%s Wasm=%s ixgo=%s\n", len(report.Games), len(rows)-1, row.ID, row.XGoStatus, row.WasmStatus, row.IXGoStatus)
	}
	if len(report.Games) == 0 {
		return fmt.Errorf("no Favorite games selected")
	}
	if err := json.NewEncoder(os.Stdout).Encode(report); err != nil {
		return err
	}
	if failures != 0 {
		return fmt.Errorf("%d/%d Favorite builds failed (all rows retained)", failures, len(report.Games))
	}
	return nil
}

func digest(data []byte) string { return fmt.Sprintf("%x", sha256.Sum256(data)) }
func millisecondsSince(started time.Time) float64 {
	return float64(time.Since(started)) / float64(time.Millisecond)
}
