package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"

	"github.com/go-wyvern/go2wasm/compiler"
)

// dependencies selects the same JS sources as the release runner. The compiler
// supplies its own standard library. All changes below are to in-memory copies,
// never to the Go module cache or the user's SPX checkout.
func dependencies(path string, full bool) (map[string]map[string][]byte, error) {
	const spx = "github.com/goplus/spx/v4"
	args := []string{"list", "-tags", "go2wasm_wide", "-mod=readonly", "-deps", "-json=ImportPath,Dir,GoFiles,EmbedFiles,Standard", spx, spx + "/pkg/scratchcompat"}
	if full {
		// Run in the games module so go list selects the pinned compiler
		// and includes its embedded sources and the generated type exports.
		args = append(args, "./webcompiler")
	}
	cmd := exec.Command("go", args...)
	if !full {
		cmd.Dir = path
	}
	cmd.Env = append(os.Environ(), "GOOS=js", "GOARCH=wasm", "CGO_ENABLED=0", "GOWORK=off", "GOFLAGS=")
	cmd.Stderr = os.Stderr
	raw, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("resolve SPX Web dependencies: %w", err)
	}

	packages := make(map[string]map[string][]byte)
	dec := json.NewDecoder(bytes.NewReader(raw))
	for dec.More() {
		var pkg struct {
			ImportPath, Dir     string
			GoFiles, EmbedFiles []string
			Standard            bool
		}
		if err := dec.Decode(&pkg); err != nil {
			return nil, err
		}
		if pkg.Standard {
			continue
		}
		if pkg.ImportPath == "github.com/visualfc/gid" {
			// Its wasm assembly reads the gc runtime's g register. Select
			// the upstream portable runtime.Stack implementation instead.
			pkg.GoFiles = []string{"gid.go", "gid_slow.go"}
		}
		files := make(map[string][]byte)
		for _, name := range pkg.GoFiles {
			source, err := os.ReadFile(filepath.Join(pkg.Dir, name))
			if err != nil {
				return nil, err
			}
			files[name] = source
		}
		for _, name := range pkg.EmbedFiles {
			data, err := os.ReadFile(filepath.Join(pkg.Dir, name))
			if err != nil {
				return nil, err
			}
			files[compiler.EmbedPrefix+filepath.ToSlash(name)] = data
		}
		packages[pkg.ImportPath] = files
	}

	if full {
		// gogen infers the integer ranges of the generated Go source from
		// its own host. The self-hosted Worker has 32-bit words, while the
		// desktop frontend and the Go js/wasm interpreter both use 64 bits.
		// Keep the same source for both players. Guest type checking still
		// enforces the narrower ABI after the SPX adapter has run.
		gogen := packages["github.com/goplus/gogen"]
		src := gogen["template.go"]
		for _, width := range []string{"32 << (^uint(0) >> 63)", "32 << (^uintptr(0) >> 63)"} {
			if bytes.Count(src, []byte(width)) != 1 {
				return nil, fmt.Errorf("unexpected gogen integer range expression %q", width)
			}
			src = bytes.Replace(src, []byte(width), []byte("64"), 1)
		}
		gogen["template.go"] = src
	}

	files := packages[spx]
	// The browser passes unpacked assets. Skip SPX's optional registration
	// of zip and remote HTTP zip URLs, which need a network client.
	const archive = `_ "github.com/goplus/spx/v4/fs/zip"`
	const bind = "func bindMonitor(g reflect.Value, targetName, val string, appearance ui.MonitorAppearance) (monitorBinding, error) {"
	if bytes.Count(files["game.go"], []byte(archive)) != 1 || bytes.Count(files["monitor.go"], []byte(bind)) != 1 {
		return nil, fmt.Errorf("unexpected SPX source layout, expected v4.0.4")
	}
	files["game.go"] = bytes.Replace(files["game.go"], []byte(archive), nil, 1)
	files["monitor.go"] = bytes.Replace(files["monitor.go"], []byte(bind), []byte(bind+`
	if b, ok := guestBinding(g, targetName, val, appearance); ok { return b, nil }`), 1)
	bridge, err := os.ReadFile(filepath.Join(path, "spx_bridge.go.txt"))
	if err != nil {
		return nil, err
	}
	files["go2wasm_bridge.go"] = bridge
	return packages, nil
}
