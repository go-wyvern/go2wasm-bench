package adapter

import "github.com/go-wyvern/go2wasm/compiler"

// Keep the native execution engine out of the browser dependency graph.
type engine = compiler.Engine

func newCompiler() *engine { return compiler.New() }
