//go:build js && wasm

package main

import (
	"bytes"
	_ "embed"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"syscall/js"
	"time"

	"github.com/goplus/spx/v4"
)

// The same application host, shared runtime and table ABI are shipped
// inside every replacement. The project only needs its own game.wasm.
//
//go:embed host.wasm
var linkedHost []byte

type stage struct {
	spx.Game
	names           []string
	sprites         []*spx.SpriteImpl
	serial          []int
	state, penBytes []byte
	host, guest     js.Value
}
type actor struct {
	spx.SpriteImpl
	*stage
}

func (*actor) Main() {}

var current *stage

func buildGuest(host, wasm []byte) error {
	if len(host) > 0 && !bytes.Equal(host, linkedHost) {
		return fmt.Errorf("incompatible host.wasm")
	}
	web := js.Global().Get("WebAssembly")
	module := func(b []byte) js.Value {
		arr := js.Global().Get("Uint8Array").New(len(b))
		js.CopyBytesToJS(arr, b)
		return web.Get("Module").New(arr)
	}
	code := module(wasm)
	sections := web.Get("Module").Call("customSections", code, "spx.sprites")
	if sections.Length() != 1 {
		return fmt.Errorf("expected a linked SPX game.wasm")
	}
	buf := js.Global().Get("Uint8Array").New(sections.Index(0))
	if buf.Length() > 1<<20 {
		return fmt.Errorf("oversized sprite metadata")
	}
	raw := make([]byte, buf.Length())
	js.CopyBytesToGo(raw, buf)
	s := &stage{}
	if err := json.Unmarshal(raw, &s.names); err != nil {
		return err
	}
	instance := web.Get("Instance")
	s.host = instance.New(module(linkedHost)).Get("exports")
	s.guest = instance.New(code, map[string]any{"host": s.host}).Get("exports")
	for _, key := range []string{"memory", "__indirect_function_table"} {
		if s.host.Get(key).IsUndefined() || !s.host.Get(key).Equal(s.guest.Get(key)) {
			return fmt.Errorf("host/guest mismatch: %s", key)
		}
	}
	if s.guest.Get("main").Type() != js.TypeFunction {
		return fmt.Errorf("missing game entry")
	}
	current = s
	js.Global().Set("ispx_guest_updates", 0)
	js.Global().Set("ispx_guest_error", false)
	return nil
}
func closeGuest() {
	if g := current; g != nil {
		current = nil
		g.guest.Call("__go2wasm_close")
	}
}
func runGuest() error {
	if current == nil {
		return fmt.Errorf("game not built")
	}
	spx.XGot_Game_Main(current)
	return nil
}
func (g *stage) OnEngineStart() {
	for _, n := range g.names {
		g.Game.RegisterGuestSprite(n, &actor{})
	}
	g.Game.OnEngineStart()
}
func (g *stage) MainEntry() {
	g.OnMsg__0(func(name spx.MsgName, data any) {
		if name == "go2wasm.blocking" {
			defer reportRuntimePanic("SPX operation")
			data.(func())()
		}
	})
	g.OnStart(g.start)
}
func flag(v bool) int {
	if v {
		return 1
	}
	return 0
}

var rotation = []spx.RotationStyle{spx.Normal, spx.LeftRight, spx.None}

func (g *stage) start() {
	defer reportRuntimePanic("go2wasm")
	h := g.host
	g.sprites = []*spx.SpriteImpl{nil}
	h.Call("Configure", 0, 0, 0, 90, 1, 1, 2, g.BackdropIndex())
	for i, n := range g.names {
		p := g.GetTarget(n)
		if p == nil {
			panic("missing SPX sprite " + n)
		}
		g.sprites = append(g.sprites, p)
		r := 0
		for k, v := range rotation {
			if v == p.GuestRotation() {
				r = k
			}
		}
		h.Call("Configure", i+1, p.Xpos(), p.Ypos(), p.Heading(), p.Size(), flag(p.Visible()), r, p.CostumeIndex())
		w, height := p.GuestBounds()
		h.Call("Bounds", i+1, p.CostumeIndex(), w, height)
	}
	g.serial = make([]int, len(g.sprites))
	h.Call("SetHour", time.Now().Hour())
	g.guest.Call("main")
	g.guest.Call("__go2wasm_dispatch", 0, 0)
	g.sync()
	for {
		dt := g.WaitNextFrame()
		h.Call("Advance", dt)
		h.Call("Input", g.MouseX(), g.MouseY(), flag(g.MousePressed()))
		for k, v := range keys {
			h.Call("Key", k, flag(g.KeyPressed(v)))
		}
		for i := range h.Call("HitCount").Int() {
			slot := h.Call("HitField", i, 0).Int()
			if slot < 1 || slot >= len(g.sprites) || g.sprites[slot] == nil {
				continue
			}
			p := g.sprites[slot]
			first := spx.NewColor(h.Call("HitField", i, 1).Int())
			second := h.Call("HitField", i, 2).Int()
			var hit bool
			if second < 0 {
				hit = p.TouchingColor__0(first)
			} else {
				hit = p.TouchingColor__1(first, spx.NewColor(second))
			}
			h.Call("SetHit", i, flag(hit))
		}
		g.guest.Call("__go2wasm_dispatch", 1, dt)
		g.sync()
		js.Global().Set("ispx_guest_updates", h.Call("Updates"))
	}
}

var keys = map[int]spx.Key{
	32: spx.KeySpace, 37: spx.KeyLeft, 38: spx.KeyUp, 39: spx.KeyRight, 40: spx.KeyDown,
	49: spx.Key1, 50: spx.Key2, 51: spx.Key3, 53: spx.Key5, 57: spx.Key9, 33: spx.KeyExclam, 61: spx.KeyEqual,
	65: spx.KeyA, 67: spx.KeyC, 68: spx.KeyD, 69: spx.KeyE, 72: spx.KeyH, 73: spx.KeyI,
	75: spx.KeyK, 77: spx.KeyM, 78: spx.KeyN, 80: spx.KeyP, 81: spx.KeyQ, 82: spx.KeyR,
	83: spx.KeyS, 84: spx.KeyT, 87: spx.KeyW, 88: spx.KeyX, 90: spx.KeyZ,
}

// A real SPX coroutine owns all mutations. A suspended Wasm event never
// retains the engine lock or reenters Godot from a JavaScript callback.
func (g *stage) sync() {
	h := g.host
	n := h.Call("Count").Int()
	g.state = g.records(g.state, "Snapshot", n, 10)
	if i := int(number(g.state, 7)); i != g.BackdropIndex() {
		g.SetBackdrop__2(i)
	}
	for i := 1; i < n; i++ {
		if i >= len(g.sprites) {
			g.sprites = append(g.sprites, nil)
			g.serial = append(g.serial, 0)
		}
		f := func(k int) float64 { return number(g.state, i*10+k) }
		proto, serial := int(f(0)), int(f(9))
		p := g.sprites[i]
		if p != nil && (proto < 0 || g.serial[i] != serial) {
			p.DeleteThisClone()
			g.sprites[i] = nil
			p = nil
		}
		if proto < 0 {
			continue
		}
		if p == nil {
			parent := int(f(8))
			if parent >= len(g.sprites) || g.sprites[parent] == nil {
				continue
			}
			p = g.sprites[parent].GuestClone()
			if p == nil {
				continue
			}
			g.sprites[i] = p
			g.serial[i] = serial
		}
		if c := int(f(7)); p.CostumeIndex() != c {
			p.SetCostume__2(c)
			w, height := p.GuestBounds()
			h.Call("Bounds", proto, c, w, height)
		}
		if x, y := f(1), f(2); x != p.Xpos() || y != p.Ypos() {
			p.SetXYpos(x, y)
		}
		if heading := f(3); heading != p.Heading() {
			p.SetHeading(heading)
		}
		if size := f(4); size != p.Size() {
			p.SetSize(size)
		}
		if v := f(5) != 0; v != p.Visible() {
			if v {
				p.Show()
			} else {
				p.Hide()
			}
		}
		if r := rotation[int(f(6))]; r != p.GuestRotation() {
			p.SetRotationStyle(r)
		}
	}
	g.actions()
	pens := h.Call("Pens").Int()
	g.penBytes = g.records(g.penBytes, "PenData", pens, 9)
	for i := range pens {
		field := func(k int) float64 { return number(g.penBytes, i*9+k) }
		if field(0) == 0 {
			g.Game.EraseAll()
			continue
		}
		p := g.sprites[int(field(8))]
		if p == nil {
			continue
		}
		if field(0) == 2 {
			x, y := p.Xpos(), p.Ypos()
			p.SetXYpos(field(1), field(2))
			p.Stamp()
			p.SetXYpos(x, y)
		} else {
			color := spx.NewColor(int(field(6)))
			color.X_3 = field(7)
			p.GuestStroke(field(1), field(2), field(3), field(4), field(5), color)
		}
	}
	h.Call("ClearPens")
}

// Copy each array only once. Reacquire the JS view after Snapshot, as
// allocations in the host may have grown its WebAssembly.Memory.
func (g *stage) records(dst []byte, method string, n, stride int) []byte {
	if n == 0 {
		return dst[:0]
	}
	if n < 0 || n > 65536 {
		panic("invalid SPX record count")
	}
	length := n * stride * 8
	offset := g.host.Call(method).Int()
	if cap(dst) < length {
		dst = make([]byte, length)
	} else {
		dst = dst[:length]
	}
	view := js.Global().Get("Uint8Array").New(g.host.Get("memory").Get("buffer"), offset, length)
	js.CopyBytesToGo(dst, view)
	return dst
}
func number(data []byte, index int) float64 {
	return math.Float64frombits(binary.LittleEndian.Uint64(data[8*index:]))
}
