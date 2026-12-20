package main

import (
	"testing"

	"github.com/go-wyvern/go2wasm"
	"github.com/go-wyvern/go2wasm-bench/games/adapter"
)

// Use the pinned SPX implementation as the reference. Rewind the same
// session and interleave scene and SPX draws, including a random list item.
// No extra hook is present in the production scene ABI.
func TestSceneRandomStream(t *testing.T) {
	deps, err := dependencies("../runner", false)
	if err != nil {
		t.Fatal(err)
	}
	const spx = "github.com/goplus/spx/v4"
	deps[spx]["test_session.go"] = []byte(`package spx
func BeginTestReplay() { setDeterministicRandomSeed(defaultInputSessionRandomSeed) }`)
	deps["go2wasm.local/scene"] = adapter.HostSources()
	e := go2wasm.New()
	e.Packages = deps
	module, err := e.Compile("main.go", []byte(`package main
import (
	spx "github.com/goplus/spx/v4"
	"github.com/goplus/spx/v4/pkg/scratchcompat"
	scene "go2wasm.local/scene"
)
func main() {
	original := spx.NewList(1,2,3,4,5,6,7)
	list := scene.NewList(1,2,3,4,5,6,7)
	for i:=0; i<3; i++ {
		start := func() {
			if i==0 { spx.BeginTestReplay() } else { spx.SetRandomSeed(int64(i+17)) }
		}
		start()
		number := scratchcompat.Rand(9,2)
		index := original.At(spx.Random).Int()
		fraction := scratchcompat.Rand("1.0",10)
		next := spx.Rand__1(0,1)
		start()
		if scene.RandomRange(2,2)!=2 { panic("constant range") }
		if scene.RandomRange(scene.NewValue(9),2)!=number { panic("integer range") }
		if list.At(spx.Random).Int()!=index { panic("random list") }
		if scene.RandomRange(scene.NewValue("1.0"),10)!=fraction { panic("continuous range") }
		if spx.Rand__1(0,1)!=next { panic("stream position") }
	}
}`))
	if err != nil {
		t.Fatal(err)
	}
	if err := e.Run(module); err != nil {
		t.Fatal(err)
	}
}
