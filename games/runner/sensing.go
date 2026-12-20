//go:build js && wasm

package main

import (
	"fmt"
	"syscall/js"

	"github.com/goplus/spx/v4"
)

const actorMethod = "__go2wasm_method.Actor."

// A script may move and sense several times within one frame. Dispatch the
// corresponding guest imports synchronously, while the script is stopped in
// the call. All other imports use the shared application host unchanged.
func (g *stage) imports() js.Value {
	imports := jsTypeObject.Call("assign", jsTypeObject.New(), g.host)
	clock := js.Global().Get("performance")
	imports.Set("LoopMillis", clock.Get("now").Call("bind", clock))
	for _, method := range []string{"Pixel", "Hit", "ClickHit", "Overlap", "TouchEdge"} {
		callback := js.FuncOf(func(_ js.Value, args []js.Value) (result any) {
			// Report errors back in the SPX coroutine after dispatch instead
			// of letting a panic escape a syscall/js callback.
			defer func() {
				if err := recover(); err != nil {
					g.sensorErr = fmt.Errorf("sensing %s: %v", method, err)
					result = 0
				}
			}()
			return flag(g.sensorErr == nil && g.sense(method, args))
		})
		g.sensors = append(g.sensors, callback)
		imports.Set(actorMethod+method, callback)
	}
	return imports
}

func (g *stage) releaseSensors() {
	for _, callback := range g.sensors {
		callback.Release()
	}
	g.sensors = nil
}

// QueryState writes a single record in the shared host, including the slot
// and generation. Never use a previous clone occupying the same slot.
// Only the normal frame sync creates and destroys SPX coroutines and sprites.
func (g *stage) sensorSprite(actor js.Value) *spx.SpriteImpl {
	offset := g.host.Call(actorMethod+"QueryState", actor).Int()
	view := jsTypeUint8Array.New(g.host.Get("memory").Get("buffer"), offset, len(g.query))
	js.CopyBytesToGo(g.query[:], view)
	i := int(number(g.query[:], 8))
	if i < 1 || i >= len(g.sprites) || g.sprites[i] == nil ||
		int(number(g.query[:], 0)) < 0 || g.serial[i] != int(number(g.query[:], 9)) {
		return nil
	}
	p := g.sprites[i]
	applyPose(p, g.query[:])
	return p
}

func (g *stage) sense(method string, args []js.Value) bool {
	p := g.sensorSprite(args[0])
	if method == "ClickHit" {
		if int(number(g.query[:], 8)) == 0 {
			return g.clickStage
		}
		return p != nil && p == g.clickTarget
	}
	if p == nil {
		// A clone can query the edge within onCloned before sync creates
		// its SPX sprite. A loop that moves until it hits the edge may
		// never yield to sync, so inspect its pose using the prototype.
		proto := int(number(g.query[:], 0))
		if method == "TouchEdge" && proto > 0 && proto < len(g.sprites) && g.sprites[proto] != nil {
			f := func(i int) float64 { return number(g.query[:], i) }
			return g.sprites[proto].GuestEdgeAt(spx.GuestStamp{X: f(1), Y: f(2), Heading: f(3), Size: f(4), Rotation: rotation[int(f(6))], Costume: int(f(7))})
		}
		return false
	}
	switch method {
	case "Pixel":
		first := spx.NewColor(args[1].Int())
		if second := args[2].Int(); second >= 0 {
			return p.TouchingColor__1(first, spx.NewColor(second))
		}
		return p.TouchingColor__0(first)
	case "TouchEdge":
		return p.Touching__2(spx.Edge)
	case "Hit":
		return p.Touching__2(spx.Mouse)
	case "Overlap":
		other := g.sensorSprite(args[1])
		return other != nil && p.GuestOverlap(other)
	}
	return false
}
