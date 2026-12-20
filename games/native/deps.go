package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
)

// dependencies selects the same JS sources as the release runner. The compiler
// supplies its own standard library. All changes below are to in-memory copies,
// never to the Go module cache or the user's SPX checkout.
func dependencies(path string) (map[string]map[string][]byte, error) {
	const spx = "github.com/goplus/spx/v4"
	cmd := exec.Command("go", "list", "-mod=readonly", "-deps", "-json=ImportPath,Dir,GoFiles,Standard", spx)
	cmd.Dir = path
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
			ImportPath, Dir string
			GoFiles         []string
			Standard        bool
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
		packages[pkg.ImportPath] = files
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
