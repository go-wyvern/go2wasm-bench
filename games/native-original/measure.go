package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/go-wyvern/go2wasm/compiler"
)

type guestMeasurement struct {
	ID         string  `json:"id"`
	GoBytes    int     `json:"goBytes"`
	GoSHA256   string  `json:"goSHA256"`
	WasmBytes  int     `json:"wasmBytes"`
	WasmSHA256 string  `json:"wasmSHA256,omitempty"`
	ColdMS     float64 `json:"compileMS"`
	PreparedMS float64 `json:"preparedMS"`
	Ratio      float64 `json:"ratio"`
	SizePass   bool    `json:"sizePass"`
	Error      string  `json:"error,omitempty"`
}

type guestReport struct {
	Protocol   string             `json:"protocol"`
	HostPath   string             `json:"hostPath"`
	HostBytes  int                `json:"hostBytes"`
	HostSHA256 string             `json:"hostSHA256"`
	PrepareMS  float64            `json:"prepareMS"`
	MeasuredAt time.Time          `json:"measuredAt"`
	Games      []guestMeasurement `json:"games"`
}

func measureGuests(hostPath, sources, output, one string, checkSize bool) error {
	if sources == "" || output == "" {
		return fmt.Errorf("-measure-host requires -guests and -report-dir")
	}
	host, err := os.ReadFile(hostPath)
	if err != nil {
		return err
	}
	paths, err := filepath.Glob(filepath.Join(sources, "*.go"))
	if err != nil {
		return err
	}
	if err := os.MkdirAll(output, 0755); err != nil {
		return err
	}
	report := guestReport{Protocol: "original-packages-native-guest-v1", HostPath: hostPath,
		HostBytes: len(host), HostSHA256: fmt.Sprintf("%x", sha256.Sum256(host)), MeasuredAt: time.Now()}
	started := time.Now()
	prepared, err := compiler.New().PrepareGuests(host)
	report.PrepareMS = float64(time.Since(started)) / float64(time.Millisecond)
	if err != nil {
		return err
	}
	failures, tooLarge := 0, 0
	for _, path := range paths {
		id := strings.TrimSuffix(filepath.Base(path), ".go")
		if one != "" && id != one {
			continue
		}
		source, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		row := guestMeasurement{ID: id, GoBytes: len(source), GoSHA256: fmt.Sprintf("%x", sha256.Sum256(source))}
		// Keep the exact generated input and its denominator. The protocol
		// entry is a distinct file, accounted for in the emitted Wasm bytes.
		files := map[string][]byte{"xgo_autogen.go": source, "go2wasm_entry.go": GuestEntry()}
		started = time.Now()
		cold, coldErr := compiler.New().CompileGuest(files, host)
		row.ColdMS = float64(time.Since(started)) / float64(time.Millisecond)
		started = time.Now()
		wasm, err := prepared(files)
		row.PreparedMS = float64(time.Since(started)) / float64(time.Millisecond)
		switch {
		case coldErr != nil:
			row.Error = "cold: " + coldErr.Error()
		case err != nil:
			row.Error = "prepared: " + err.Error()
		case !bytes.Equal(cold, wasm):
			row.Error = "cold and prepared compilers produced different Wasm"
		default:
			row.WasmBytes = len(wasm)
			row.WasmSHA256 = fmt.Sprintf("%x", sha256.Sum256(wasm))
			if len(source) != 0 {
				row.Ratio = float64(len(wasm)) / float64(len(source))
			}
			row.SizePass = len(wasm) <= 5*len(source)
			if err := os.WriteFile(filepath.Join(output, id+".wasm"), wasm, 0644); err != nil {
				return err
			}
		}
		if row.Error != "" {
			failures++
		} else if !row.SizePass {
			tooLarge++
		}
		report.Games = append(report.Games, row)
		data, err := json.MarshalIndent(report, "", "  ")
		if err != nil {
			return err
		}
		name := filepath.Join(output, "report.json")
		if err := os.WriteFile(name+".tmp", append(data, '\n'), 0644); err != nil {
			return err
		}
		if err := os.Rename(name+".tmp", name); err != nil {
			return err
		}
		fmt.Printf("%s go=%d wasm=%d ratio=%.2f cold=%.2fms prepared=%.2fms error=%s\n",
			id, row.GoBytes, row.WasmBytes, row.Ratio, row.ColdMS, row.PreparedMS, row.Error)
	}
	if len(report.Games) == 0 {
		return fmt.Errorf("no generated Go game sources selected")
	}
	if failures != 0 || checkSize && tooLarge != 0 {
		return fmt.Errorf("%d/%d compile failures, %d/%d Guests exceed 5x source size", failures, len(report.Games), tooLarge, len(report.Games))
	}
	return nil
}
