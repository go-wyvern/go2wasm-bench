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
	"github.com/goplus/spx/v4/internal/core/clock"
	"github.com/goplus/spx/v4/internal/engine"
)

// The same application host, shared runtime and table ABI are shipped
// inside every replacement. The project only needs its own game.wasm.
//
//go:embed host.wasm
var linkedHost []byte

// Reuse machine code, but create a new heap and function table for each game.
var hostModule js.Value

type stage struct {
	spx.Game
	watches               map[[2]string]int
	names                 []string
	sprites               []*spx.SpriteImpl
	serial                []int
	state, penBytes       []byte
	stamps                []spx.GuestStamp
	host, guest           js.Value
	sensors               []js.Func
	query                 [10 * 8]byte
	sensorErr             error
	pressed               [256]bool
	clickTarget           *spx.SpriteImpl
	clickStage, mouseDown bool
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
	if err := s.loadMonitors(web.Get("Module"), code); err != nil {
		return err
	}
	instance := web.Get("Instance")
	if hostModule.IsUndefined() {
		hostModule = module(linkedHost)
	}
	s.host = instance.New(hostModule).Get("exports")
	defer func() {
		if current != s {
			s.releaseSensors()
		}
	}()
	s.guest = instance.New(code, map[string]any{"host": s.imports()}).Get("exports")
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
		defer g.releaseSensors()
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
	w, hgt := g.GuestWorldSize()
	h.Call("SetWorldSize", w, hgt)
	h.Call("SetPixelSensing", flag(g.GuestPixelSensing()))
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
		p.GuestCostumes(func(index int, w, height, ox, oy, faceRight float64) {
			h.Call("Bounds", i+1, index, w, height, ox, oy, faceRight)
		})
	}
	g.serial = make([]int, len(g.sprites))
	// Startup includes audio preparation. The first game update has not run.
	if files := g.GuestMP3Files(); len(files) != 0 {
		preloadAudio(&engine.Managers().AudioMgr, files)
	}
	h.Call("SetHour", time.Now().Hour())
	// SPX accumulates logical time with compensation. Re-summing deltas
	// in the guest can move an exact wait deadline into the next update.
	h.Call("SetLevelTime", clock.TimeSinceLevelLoad())
	g.input()
	g.guest.Call("main")
	loopBudgetMS := g.GuestLoopBudgetMS()
	performance := js.Global().Get("performance")
	dispatch := func(id int, dt float64) {
		carry := h.Call("BeginFrame", performance.Call("now").Float()+loopBudgetMS).Int()
		g.guest.Call("__go2wasm_dispatch", id, dt)
		if carry != 0 {
			g.guest.Call("__go2wasm_dispatch", carry, 0)
		}
		for {
			round := h.Call("NextRound", performance.Call("now")).Int()
			if round == 0 {
				break
			}
			g.guest.Call("__go2wasm_dispatch", round, 0)
		}
		g.sync()
	}
	dispatch(0, 0)
	for {
		dt := g.WaitNextFrame()
		h.Call("SetLevelTime", clock.TimeSinceLevelLoad())
		g.input()
		dispatch(1, dt)
		js.Global().Set("ispx_guest_updates", h.Call("Updates"))
	}
}

func (g *stage) input() {
	x, y, down := g.MouseX(), g.MouseY(), g.MousePressed()
	// Resolve once on the input edge, before any handler moves or hides a sprite.
	g.clickTarget, g.clickStage = nil, false
	if down && !g.mouseDown {
		g.clickTarget, g.clickStage = g.GuestClickTarget(x, y)
	}
	g.mouseDown = down
	g.host.Call("Input", x, y, flag(down))
	// Keys persist in the host, so forward transitions only. Runtime
	// KeyFromString calls can use letters and digits absent from the API constants.
	for code, key := range keys {
		if down := g.KeyPressed(key); down != g.pressed[code] {
			g.host.Call("Key", code, flag(down))
			g.pressed[code] = down
		}
	}
}

var keys = func() map[int]spx.Key {
	m := map[int]spx.Key{
		32: spx.KeySpace, 37: spx.KeyLeft, 38: spx.KeyUp, 39: spx.KeyRight, 40: spx.KeyDown,
		33: spx.KeyExclam, 61: spx.KeyEqual,
	}
	for k := spx.Key0; k <= spx.Key9; k++ {
		m[int(k)] = k
	}
	for k := spx.KeyA; k <= spx.KeyZ; k++ {
		m[int(k)] = k
	}
	return m
}()

// Only frame sync delivers blocking operations or changes clone lifetimes.
// Guest queries can synchronously update the pose of an existing sprite.
func (g *stage) sync() {
	if g.sensorErr != nil {
		panic(g.sensorErr)
	}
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
			// A parent can be deleted, or its slot reused, before the first
			// frame containing its child. Keep the child's original type.
			if parent <= 0 || parent >= n || parent >= len(g.sprites) ||
				g.sprites[parent] == nil || int(number(g.state, parent*10)) != proto ||
				g.serial[parent] != int(number(g.state, parent*10+9)) {
				parent = proto
			}
			if parent <= 0 || parent >= len(g.sprites) || g.sprites[parent] == nil {
				continue
			}
			p = g.sprites[parent].GuestClone()
			if p == nil {
				continue
			}
			g.sprites[i] = p
			g.serial[i] = serial
		}
		applyPose(p, g.state[i*80:])
	}
	pens := h.Call("Pens").Int()
	g.penBytes = g.records(g.penBytes, "PenData", pens, 9)
	g.actions(pens)
	h.Call("ClearPens")
}

func (g *stage) drawPens(start, end, stampSerial int) {
	for i := start; i < end; i++ {
		field := func(k int) float64 { return number(g.penBytes, i*9+k) }
		if field(0) == 0 {
			g.Game.EraseAll()
			continue
		}
		slot := int(field(8))
		p := g.sprites[slot]
		if field(0) == 2 {
			// For a retired clone, temporarily use its prototype to draw
			// the captured costume. Never stamp a recycled slot's sprite.
			if p == nil || g.serial[slot] != stampSerial {
				slot = int(field(7))
				p = g.sprites[slot]
			}
			if p != nil {
				// The surrounding action group fixes clone identity and
				// effect state. Keep raw pen order, including erases.
				source := field(8)
				g.stamps = g.stamps[:0]
				for {
					g.stamps = append(g.stamps, spx.GuestStamp{X: field(1), Y: field(2), Heading: field(3), Size: field(4), Rotation: rotation[int(field(5))], Costume: int(field(6))})
					if i+1 == end || number(g.penBytes, (i+1)*9) != 2 || number(g.penBytes, (i+1)*9+8) != source {
						break
					}
					i++
				}
				p.GuestStamps(g.stamps)
				applyPose(p, g.state[slot*80:])
			}
		} else if p != nil {
			color := spx.NewColor(int(field(6)))
			color.X_3 = field(7)
			p.GuestStroke(field(1), field(2), field(3), field(4), field(5), color)
		}
	}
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

// Keep the pose used by synchronous sensing and frame publication identical.
func applyPose(p *spx.SpriteImpl, state []byte) {
	f := func(k int) float64 { return number(state, k) }
	if c := int(f(7)); p.CostumeIndex() != c {
		p.SetCostume__2(c)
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
	// SPX clamps the position against the transformed costume bounds.
	if x, y := f(1), f(2); x != p.Xpos() || y != p.Ypos() {
		p.SetXYpos(x, y)
	}
}
