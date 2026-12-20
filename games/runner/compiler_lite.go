//go:build js && wasm && ispx_lite

package main

import (
	"errors"
	"testing/fstest"
)

func compilerMode() bool { return false }

func compileSources(fstest.MapFS) ([]byte, error) {
	return nil, errors.New("ispx-lite requires a precompiled game.wasm")
}
