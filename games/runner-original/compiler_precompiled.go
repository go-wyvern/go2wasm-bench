//go:build js && wasm && ispx_precompiled

package main

import (
	"errors"
	"testing/fstest"
)

func compileSources(fstest.MapFS) ([]byte, error) {
	return nil, errors.New("this player was built for precompiled game.wasm modules")
}
