// Command native-original builds and measures Favorite Guests for an existing SPX Host.
package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/go-wyvern/go2wasm/compiler"
)

const controlPath = "github.com/goplus/spx/v4/cmd/ispx/go2wasm/control"

func main() {
	host := flag.String("host", "", "path to the go2wasm Host built by SPX")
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
		err = buildGuests(*host, *guestDir, *one)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func buildGuests(output, guestDir, one string) error {
	if output == "" || guestDir == "" {
		return fmt.Errorf("expected -host and -guests to build raw Guests")
	}
	host, err := os.ReadFile(output)
	if err != nil {
		return err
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
