//go:build !js || !wasm

package adapter

import "github.com/go-wyvern/go2wasm"

// Historical desktop profiles also target SDKs before the compiler split.
type engine = go2wasm.Engine

func newCompiler() *engine { return go2wasm.New() }
