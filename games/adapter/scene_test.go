package adapter

import (
	"archive/zip"
	"bytes"
	"go/parser"
	"go/token"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

type indexEntry struct {
	path, data string
	mode       os.FileMode
}

func sampleXBP(t *testing.T, entries ...indexEntry) string {
	t.Helper()
	name := filepath.Join(t.TempDir(), "input.xbp")
	f, err := os.Create(name)
	if err != nil {
		t.Fatal(err)
	}
	z := zip.NewWriter(f)
	for _, entry := range entries {
		h := &zip.FileHeader{Name: entry.path, Method: zip.Deflate}
		h.SetMode(entry.mode)
		w, err := z.CreateHeader(h)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = w.Write([]byte(entry.data)); err != nil {
			t.Fatal(err)
		}
	}
	if err = z.Close(); err != nil {
		t.Fatal(err)
	}
	if err = f.Close(); err != nil {
		t.Fatal(err)
	}
	return name
}

func TestReadScene(t *testing.T) {
	input := sampleXBP(t,
		indexEntry{"assets/index.json", "superseded", 0},
		indexEntry{"assets/index.json", `{"backdrops":[{"name":"first"},{"name":"last"}],"zorder":["B","A"]}`, 0},
		indexEntry{"assets/sprites/A/index.json", `{"costumes":[{"name":"old"}]}`, 0},
		indexEntry{"assets/sprites/B/index.json", `{"costumes":[]}`, 0},
		indexEntry{"assets/sprites/A/index.json", `{"costumes":[{"name":"cap"},{"name":"hat"}]}`, 0},
	)
	got, err := ReadScene(input, []string{"A", "B"})
	want := [][]string{{"first", "last"}, {"cap", "hat"}, {}}
	if err != nil || !reflect.DeepEqual(got.Costumes, want) || !reflect.DeepEqual(got.Order, []int{0, 1}) {
		t.Fatalf("ReadScene = %v, %v, want %v", got, err, want)
	}
}

func TestReadSceneRejectsBadInput(t *testing.T) {
	const stage = "assets/index.json"
	input := sampleXBP(t, indexEntry{stage, "{}", 0})
	for _, name := range []string{"", ".", "..", "../A", "A/B", `A\B`, "A:B", "A\x00B"} {
		if _, err := ReadScene(input, []string{name}); err == nil || !strings.Contains(err.Error(), "invalid sprite name") {
			t.Errorf("sprite %q: %v", name, err)
		}
	}
	if _, err := ReadScene(input, []string{"missing"}); err == nil {
		t.Fatal("accepted missing sprite index")
	}
	for _, entry := range []indexEntry{
		{stage, "{", 0},
		{stage, "{}", os.ModeSymlink},
		{stage, "{}" + strings.Repeat(" ", 2<<20), 0},
	} {
		if _, err := ReadScene(sampleXBP(t, entry), nil); err == nil {
			t.Errorf("accepted index of size %d with mode %v", len(entry.data), entry.mode)
		}
	}
}

func TestParsedProject(t *testing.T) {
	src := []byte(`package main
import "github.com/goplus/spx/v4"
//line Ball.spx:111
func (this *Game) Main(){s := &Ball{}; spx.XGot_Game_Main(this,s)}`)
	p, err := ParseProject(src)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(p.Names, []string{"Ball"}) {
		t.Fatal(p.Names)
	}
	got, err := p.adapt(new(bytes.Buffer), nil)
	if err != nil {
		t.Fatal(err)
	}
	want, err := adapt(src, new(bytes.Buffer))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) || !bytes.Contains(got, []byte("g2Main(this,s)")) {
		t.Fatalf("cached syntax changed source edits: %s", got)
	}
}

func TestAdaptGeneratedLists(t *testing.T) {
	const literal = `"spx.XGot_Game_Main(this, s)"`
	src := []byte("package main\nimport \"github.com/goplus/spx/v4\"\ntype Ball struct{spx.SpriteImpl}\n//line Ball.spx:111\nfunc (this *Ball) f(){_= " + literal + "; spx.XGot_Game_Main(this,s);this.SetLayer__1(spx.Forward,9999999999);_=spx.NewList(109017817990);_=spx.NewList(" + strings.Repeat("1,2,", 600) + "3)}")
	var helpers bytes.Buffer
	got, err := adapt(src, &helpers)
	if err != nil {
		t.Fatal(err)
	}
	for _, x := range []string{literal, "g2Main(this,s)", "spx.Forward,2147483647", "float64(109017817990)"} {
		if !strings.Contains(string(got), x) {
			t.Fatalf("adapt did not preserve %q in %s", x, got)
		}
	}
	if !bytes.Contains(got, []byte("spx.NewLiteralList(")) || helpers.Len() != 0 {
		t.Fatal("large list was expanded into executable statements")
	}
	if _, err := parser.ParseFile(token.NewFileSet(), "main.go", string(got)+"\n"+helpers.String(), 0); err != nil {
		t.Fatal(err)
	}
}

func TestAdaptListAccess(t *testing.T) {
	const src = `package main
import "github.com/goplus/spx/v4"
import "github.com/goplus/spx/v4/pkg/scratchcompat"
type Game struct{ items, pool spx.List; ambiguous Other; n float64 }
type Other struct{ ambiguous int }
func (this *Game) f(i float64) {
 _ = this.pool.Contains(this.items.At(int(i)-1))
 _ = scratchcompat.Equal(this.items.At(spx.Last), "-12")
 _ = scratchcompat.Equal(this.items.At(0), "012")
 _ = scratchcompat.Equal(this.items.At(next()), "2")
 _ = this.pool.Contains(this.ambiguous.At(0))
 _ = scratchcompat.Equal(this.items.At(0), dynamic())
 _ = scratchcompat.Equal(this.items.At(0), this.n)
}`
	got, err := adaptWithFields([]byte(src), new(bytes.Buffer), func(map[[2]string]bool) {})
	want := strings.Replace(src, "this.pool.Contains(this.items.At(int(i)-1))", "this.pool.ContainsAt(&this.items,int(i)-1)", 1)
	want = strings.Replace(want, `scratchcompat.Equal(this.items.At(spx.Last), "-12")`, "scratchcompat.EqualAtInt(&this.items,spx.Last,-12)", 1)
	want = strings.Replace(want, `scratchcompat.Equal(this.items.At(0), this.n)`, "scratchcompat.EqualAtFloat(&this.items,0,this.n)", 1)
	if err != nil || string(got) != want {
		t.Fatalf("list access: %s, %v", got, err)
	}
}

func TestStartupTargetOrder(t *testing.T) {
	names := []string{"A", "B", "C", "D"}
	z := []any{"A", map[string]any{"type": "monitor"}, "D", "B", "D"}
	if got := targetOrder(names, z); !reflect.DeepEqual(got, []int{3, 1, 0, 2}) {
		t.Fatalf("target order %v", got)
	}
}

func TestAdaptProcedureStops(t *testing.T) {
	const src = `package main
import "github.com/goplus/spx/v4"
type A struct { spx.SpriteImpl }
type B struct{ spx.SpriteImpl }
func(this *A) f(x int){spx.Procedure(func(){this._xgodeco_f(x);return});return}
func(this *A) _xgodeco_f(x int){this.Stop(spx.ThisScript)}
func(this *B) f(x int){spx.Procedure(func(){this._xgodeco_f(x);return});return}
func(this *B) _xgodeco_f(x int){if x>0 {this.Stop(spx.ThisScript)}}
func(this *A) g(){spx.Procedure(func(){this._xgodeco_g(effect())})}
func(this *A) _xgodeco_g(x int){this.Stop(spx.ThisScript)}
func(this *B) Main(){this.Stop(spx.ThisScript)}
`
	got, err := adapt([]byte(src), new(bytes.Buffer))
	want := strings.Replace(src, "spx.Procedure(func(){this._xgodeco_f(x);return})", "_ = &this.SpriteImpl; return", 1)
	if err != nil || string(got) != want {
		t.Fatalf("adapt procedures: %s, %v", got, err)
	}
}

func TestAdaptReceiverResolution(t *testing.T) {
	const header = `package main
import "github.com/goplus/spx/v4"
import "github.com/goplus/spx/v4/pkg/scratchcompat"
type Game struct{spx.Game; pool, items spx.List}
type Unit struct{spx.SpriteImpl; *Game}
type Custom struct{spx.SpriteImpl; *Game; items Values}
type Values struct{}
func (Values) At(i int) int {panic("observable callback")}
func (u *Custom) Stop(k int) {panic("custom stop")}
func (u *Custom) SetLayer__1(dir int, n int64) {if n!=9999999999 {panic("truncated")}}
`
	const untouched = `func (this *Custom) f(){spx.Procedure(func(){this._xgodeco_f()})}
func (this *Custom) _xgodeco_f(){this.Stop(spx.ThisScript)}
func (this *Custom) draw(){
	this.SetLayer__1(spx.Forward,9999999999)
	_ = this.pool.Contains(this.items.At(0))
	_ = scratchcompat.Equal(this.items.At(0),"1")
}
func (this *Unit) locals(other *Custom) {
	other.SetLayer__1(spx.Backward,9999999999)
	{this := other; this.SetLayer__1(spx.Forward,9999999999); _ = this.pool.Contains(this.items.At(0))}
}
func (this *Unit) callback(){
	_ = func(this *Custom)bool {return this.pool.Contains(this.items.At(0))}
}
func (this *Unit) aliases(){
	scratchcompat := custom()
	_ = scratchcompat.Equal(this.items.At(0),"1")
}
func (this *Unit) loops(list []*Custom){
	for _, this := range list { _ = this.pool.Contains(this.items.At(0)) }
}
type Unknown struct{ *Game; Values }
func (this *Unknown) inspect(){_ = this.pool.Contains(this.items.At(0))}
`
	const inherited = `func (this *Unit) inherited(){_ = this.pool.Contains(this.items.At(0))}`
	want := header + untouched + strings.Replace(inherited, "Contains(this.items.At(0))", "ContainsAt(&this.items,0)", 1)
	got, err := adapt([]byte(header+untouched+inherited), new(bytes.Buffer))
	if err != nil || string(got) != want {
		t.Fatalf("selectors changed: %s, %v", got, err)
	}
	other := strings.Replace(header+untouched+inherited, "github.com/goplus/spx/v4", "example.org/spx", 1)
	got, err = adapt([]byte(other), new(bytes.Buffer))
	if err != nil || string(got) != other {
		t.Fatalf("same package name: %s, %v", got, err)
	}
}

// Run the same program with and without source adaptation. The custom
// methods have observable effects despite spelling selectors like SPX.
func TestAdaptMethodEffects(t *testing.T) {
	const source = `package main
import "github.com/goplus/spx/v4"
type Game struct { spx.Game; pool, items spx.List }
type Unit struct { spx.SpriteImpl; *Game }
type Custom struct { spx.SpriteImpl; *Game; items Values }
type Values struct{}
var effects int
func (Values) At(i int) int {effects+=1; return i}
func (u *Custom) Stop(k int) {effects+=2}
func (u *Custom) SetLayer__1(dir int,n int64) {if n==9999999999 {effects+=4}}
func (this *Custom) f(){spx.Procedure(func(){this._xgodeco_f()})}
func (this *Custom) _xgodeco_f(){this.Stop(spx.ThisScript)}
func (this *Custom) draw(){
	this.SetLayer__1(spx.Forward,9999999999)
	_ = this.pool.Contains(this.items.At(0))
}
func (this *Unit) f(){spx.Procedure(func(){this._xgodeco_f()})}
func (this *Unit) _xgodeco_f(){this.Stop(spx.ThisScript)}
func (this *Unit) lookup(){
	this.f()
	if this.pool.Contains(this.items.At(0)){effects+=8}
}
func Probe() int {
	g:=&Game{pool:spx.NewList(5),items:spx.NewList(5)}
	u:=&Unit{Game:g}
	u.lookup()
	c:=&Custom{Game:g}
	c.f()
	c.draw()
	return effects
}
func main(){}
`
	adapted, err := adapt([]byte(source), new(bytes.Buffer))
	if err != nil {
		t.Fatal(err)
	}
	host, err := Host()
	if err != nil {
		t.Fatal(err)
	}
	for _, src := range [][]byte{[]byte(source), adapted} {
		e := guestEngine()
		wasm, err := e.CompileGuest(map[string][]byte{"main.go": src}, host)
		if err != nil {
			t.Fatal(err)
		}
		ctx := t.Context()
		h, err := e.NewHost(ctx, host)
		if err != nil {
			t.Fatal(err)
		}
		defer h.Close(ctx)
		g, err := h.Load(ctx, wasm)
		if err != nil {
			t.Fatal(err)
		}
		defer g.Close(ctx)
		if got, err := g.Call(ctx, "Probe"); err != nil || len(got) != 1 || got[0] != 15 {
			t.Fatalf("side effects: %v, %v", got, err)
		}
	}
}

// Use the actual guest scheduler. These tests depend on a script surviving
// synchronous broadcasts, script exits, and suspension across input frames.
func TestSharedImports(t *testing.T) {
	for _, tc := range []struct{ input, want string }{
		{`import "math"
var angle = math.Sin(math.Pi)`, `import "go2wasm.local/math"`},
		{`import "math"
var n = math.Cos(1) + math.Log(2)`, `import "math"`},
		{`import "fmt"
var msg = fmt.Sprintf("%v", 5)`, `import fmt "go2wasm.local/scene"`},
		{`import "fmt"
func f(){fmt.Println(fmt.Sprintf("%v", 5))}`, `import "fmt"`},
		{`import m "math"
var n = m.Sin(2)`, `import m "math"`},
	} {
		got, err := adapt([]byte("package main\n"+tc.input), new(bytes.Buffer))
		if err != nil || !strings.Contains(string(got), tc.want) {
			t.Fatalf("adapt(%s) = %s, %v, want %s", tc.input, got, err, tc.want)
		}
	}
}

func TestSceneEvents(t *testing.T) {
	host, err := Host()
	if err != nil {
		t.Fatal(err)
	}
	e := guestEngine()
	e.Packages[spxPath]["probe.go"] = []byte(`package spx
import host "go2wasm.local/scene"
func CheckStamps(p *SpriteImpl) {
	p.Stamp()
	p.Stamp()
	if host.Actions()!=1 || host.Action(0,2)!=2 || host.Pens()!=2 { panic("missing stamp") }
	p.a.Action(2,0,0,"")
	p.Stamp()
	p.a.Serial++
	p.Stamp()
	p.a.Serial--
	if host.Actions()!=4 || host.Action(2,2)!=3 || host.Action(3,2)!=4 { panic("stamp order") }
	host.ClearActions()
	host.ClearPens()
}
func CheckOverlap(p *SpriteImpl){
	a,b:=*p.a,*p.a
	b.X=70
	if !a.MayOverlap(&b){panic("custom shape culled")}
	host.SetPixelSensing(1)
	if a.MayOverlap(&b){panic("distant sprites")}
	b.Costume=1
	b.Heading=0
	b.Scale=2
	if !a.MayOverlap(&b){panic("rotated off-center costume culled")}
	b.Costume=200
	if !a.MayOverlap(&b){panic("missing bounds culled")}
}
func Listeners() int { return len(messages)+len(conditions) }
func CheckPen(p *SpriteImpl) {
	p.SetPenColor__0(HSB(50,100,100))
	p.SetPenColor__1(PenBrightness,95)
	p.SetPenColor__1(PenTransparency,75)
	if p.a.Ink!=0x00f2f2 || p.a.Alpha!=0.25 { panic("pen brightness changed hue") }
	p.SetPenColor__0(0xff00ff)
	p.ChangePenColor(PenBrightness,-50)
	if p.a.Ink!=0x800080 || p.a.Alpha!=1 { panic("pen color or opacity") }
	p.SetPenColor__1(PenTransparency,120)
	p.ChangePenColor(PenTransparency,-25)
	if p.a.Alpha!=0.25 { panic("pen transparency range") }
	p.ChangePenHue(10)
	if p.a.Alpha!=0.25 { panic("pen hue delta reset alpha") }
	p.SetPenHue(10)
	if p.a.Alpha!=1 { panic("pen hue did not reset alpha") }
	p.SetPenColor__0(0x000000)
	p.SetPenColor__1(PenBrightness,100)
	if p.a.Ink!=0xffffff { panic("gray became colored") }
}`)
	const tableHeader = `package main
import "github.com/goplus/spx/v4"
`
	table, err := adapt([]byte(tableHeader+`func table()spx.List{return spx.NewList(`+strings.Repeat("123,", 300)+`-2,1.25,-3.0,109017817990,"猫\x00\xff","")}`), new(bytes.Buffer))
	if err != nil {
		t.Fatal(err)
	}
	src := []byte(`package main
import "github.com/goplus/spx/v4"
import "github.com/goplus/spx/v4/pkg/scratchcompat"
` + strings.TrimPrefix(string(table), tableHeader) + `
var ball spx.SpriteImpl
var stage spx.Game
var clicks, rounds, completed, resumed, cloned int
var moves, joined, chain, level, observed int
func Observed() int { return observed }
func Moves() int { return moves }
func Joined() int { return joined }
func Chain() int { return chain }
func Resumed() int { return resumed }
func Clicks() int { return clicks }
func Rounds() int { return rounds }
func Completed() int { return completed }
func Cloned() int { return cloned }
func Listeners() int { return spx.Listeners() }
func Clone(slot int) {
	var clone spx.SpriteImpl
	clone.Bind(slot, nil)
	clone.OnCloned__0(func(){ cloned++; clone.Wait(0); cloned+=100 })
	clone.OnClick(func(){ clicks+=10 })
	clone.OnMsg__1("delete", func(){ clone.DeleteThisClone() })
}
func main() {
	a,b:=table(),table()
	a.Delete(spx.All)
	if b.Len()!=306 || b.At(299).Raw().(int)!=123 || b.At(300).Raw().(int)!=-2 ||
		b.At(301).Raw().(float64)!=1.25 || b.At(302).Raw().(float64)!=-3 ||
		b.At(303).Raw().(float64)!=109017817990 || b.At(304).String()!="猫\x00\xff" || b.At(305).String()!="" {panic("literal table")}
	values:=spx.NewList(1,1.0000000000000002,"1","01","",nil,-1)
	pool:=spx.NewList("",1)
	for _,i:=range []int{-9,spx.Last,0,1,2,3,4,5,6,10} {
		if scratchcompat.EqualAtFloat(&values,i,1)!=scratchcompat.Equal(values.At(i),float64(1)) {panic("float equality")}
		if pool.ContainsAt(&values,i)!=pool.Contains(values.At(i)) {panic("list inclusion")}
		if scratchcompat.EqualAtInt(&values,i,1)!=scratchcompat.Equal(values.At(i),"1") {panic("exact comparison")}
	}
	if !pool.ContainsAt(&values,1)||scratchcompat.EqualAtInt(&values,1,1) {panic("ULP tolerance")}
	single:=spx.NewList(-1)
	if !scratchcompat.EqualAtInt(&single,spx.Random,-1) {panic("random index")}
	values.Init(spx.NewValue(1))
	if pool.ContainsAt(&values,0)!=pool.Contains(values.At(0)) {panic("nested value")}
	spx.Project([]string{"","Ball"}, [][]string{nil, {"ball","offset","bee","full","8","ball","last","more"}})
	ball.Bind(1, Clone)
	stage.Bind(0,nil)
	spx.Begin()
	if ball.ResolveCostumeIndex("8")!=4 || ball.ResolveCostumeIndex("ball")!=0 ||
		ball.ResolveCostumeIndex("3")!=2 || ball.ResolveCostumeIndex("missing")!=-1 {
		panic("costume name precedence")
	}
	if spx.NewValue(1.0).String()!="1" || spx.NewValue(-7).String()!="-7" ||
		spx.NewValue("4").Int()!=4 || spx.NewValue("9").Float()!=9 || spx.NewValue("x").Int()!=0 {
		panic("number conversion")
	}
	spx.CheckPen(&ball)
	spx.CheckOverlap(&ball)
	spx.CheckStamps(&ball)
	ball.OnStart(func(){ ball.Wait(0); resumed++ })
	stage.OnStart(func(){ stage.Wait(0); resumed+=100 })
	stage.OnStart(func(){ stage.Stop(spx.OtherScriptsInGame); stage.Wait(0); resumed+=10 })
	ball.OnClick(func(){ clicks++; ball.Stop(spx.ThisScript) })
	ball.OnKey__0(spx.KeySpace, func(){ ball.BroadcastAndWait__0("loop") })
	ball.OnMsg__1("loop",func(){
		rounds++
		if rounds < 3 {
			ball.BroadcastAndWait__0("loop")
			rounds += 100 // Superseded invocations must never resume.
		}
	})
	ball.OnMsg__1("render",func(){ observed=level })
	ball.OnStart(func(){
		level=1
		ball.Broadcast__0("render")
		level++
		ball.Wait(0)
		level++
	})
	ball.OnMsg__1("destroy",func(){
		ball.Wait(0)
		moves++
	})
	ball.OnMsg__1("chain",func(){
		chain++
		if chain == 1 {
			ball.BroadcastAndWait__0("slow")
			chain += 100
		}
	})
	ball.OnMsg__1("slow",func(){
		ball.Broadcast__0("chain")
		ball.Wait(0)
		ball.Wait(0)
	})
	ball.OnStart(func(){
		// Repeated broadcasts in separate trees restart the same registration.
		ball.Broadcast__0("destroy")
		ball.Broadcast__0("destroy")
		// Restart a receiver while it is waiting on a nested broadcast.
		// Its caller can finish without waiting for the slow child.
		ball.BroadcastAndWait__0("chain")
		joined++
	})
	ball.OnStart(func(){
		// Read the position in the same turn, before the renderer executes.
		ball.SetCostume__2(1)
		ball.SetHeading(90)
		ball.SetXpos(1000)
		if ball.Xpos()!=253 { panic("right fence") }
		ball.SetXpos(-1000)
		if ball.Xpos()!=-228 { panic("left fence") }
		ball.SetCostume__2(2)
		ball.SetRotationStyle(spx.LeftRight)
		ball.SetSize(4)
		ball.SetXYpos(0,-200)
		if ball.Ypos()!=-184 { panic("bottom fence") }
		ball.SetCostume__2(3)
		ball.SetSize(10)
		if ball.Size()!=1.5 { panic("max size") }
		ball.SetCostume__2(0)
		ball.SetSize(0)
		if ball.Size()!=0.5 { panic("min size") }
		ball.SetSize(1)
		ball.SetXYpos(0,0)
		ball.SetHeading(-180)
		if ball.Heading() != 180 { panic("heading") }
		for i:=0;i<3;i++ {
			ball.Clone__0()
			if cloned!=i+1 { panic("missing clone startup") }
			ball.BroadcastAndWait__0("delete")
			completed++
		}
	})
}`)
	wasm, err := e.CompileGuest(map[string][]byte{"main.go": src}, host)
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	h, err := e.NewHost(ctx, host)
	if err != nil {
		t.Fatal(err)
	}
	defer h.Close(ctx)
	g, err := h.Load(ctx, wasm)
	if err != nil {
		t.Fatal(err)
	}
	defer g.Close(ctx)
	call := func(name string, args ...uint64) {
		t.Helper()
		if _, err := h.Call(ctx, name, args...); err != nil {
			t.Fatal(err)
		}
	}
	check := func(name string, want uint64) {
		t.Helper()
		if got, err := g.Call(ctx, name); err != nil || len(got) != 1 || got[0] != want {
			t.Errorf("%s = %v, %v, want %d", name, got, err, want)
		}
	}
	for i := range 2 {
		call("Configure", uint64(i), 0, 0, 0, math.Float64bits(1), 1, 0, 0)
	}
	for i, b := range [][4]float64{
		{10, 10, 0, 0},
		{27.5, 27, -12.25, 31}, // Off-center, 2x bitmap.
		{10, 6, -1, 1},
		{480, 360, 0, 0},
	} {
		call("Bounds", 1, uint64(i), math.Float64bits(b[0]), math.Float64bits(b[1]), math.Float64bits(b[2]), math.Float64bits(b[3]), 0)
	}
	if _, err := g.Call(ctx, "main"); err != nil {
		t.Fatal(err)
	}
	if err := g.Dispatch(ctx, 0, 0); err != nil {
		t.Fatal(err)
	}
	check("Completed", 3)
	check("Listeners", 7)
	check("Observed", 2)
	check("Joined", 1)
	check("Chain", 1)
	frame := func(x float64, down uint64) {
		t.Helper()
		call("Input", math.Float64bits(x), 0, down)
		if err := g.Dispatch(ctx, 1, 1.0/60); err != nil {
			t.Fatal(err)
		}
	}
	call("Key", 32, 1)
	frame(30, 1)
	check("Resumed", 11) // Only the other stage script was cancelled.
	check("Moves", 1)
	check("Chain", 2)
	check("Rounds", 1)
	frame(0, 1) // Dragging from outside does not click the sprite.
	check("Clicks", 0)
	check("Rounds", 2)
	frame(0, 0)
	check("Rounds", 3)
	frame(0, 1)
	frame(0, 1)
	check("Clicks", 1)
	frame(0, 0)
	frame(0, 1)
	check("Clicks", 2)
	check("Rounds", 3)
	check("Chain", 2)
	check("Cloned", 3) // Deleted clone scripts must not resume on reused slots.
}

func TestScriptCadence(t *testing.T) {
	host, err := Host()
	if err != nil {
		t.Fatal(err)
	}
	e := guestEngine()
	code, err := e.CompileGuest(map[string][]byte{"main.go": []byte(`package main
import "github.com/goplus/spx/v4"
var game spx.Game
var steps, keys, waited, pulses, count, observed, warped, batch, yielded int
func Batch() int { return batch }
func Yielded() int { return yielded }
var elapsed float64
var fired, checks, early int
var firstTick float64
var tracked, sampled float64
func TimerFired() int { return fired }
func TimerChecks() int { return checks }
func Early() int { return early }
func FirstTick() float64 { return firstTick }
func Steps() int { return steps }
func Keys() int { return keys }
func Waited() int { return waited }
func Pulses() int { return pulses }
func Elapsed() float64 { return elapsed }
func Count() int { return count }
func Observed() int { return observed }
func Warped() int { return warped }
func main(){
 spx.Project([]string{""},[][]string{nil})
 game.Bind(0,nil)
 spx.Begin()
 game.OnStart(func(){
  // A nonvisual calculation can finish before another engine tick.
  spx.Repeat(3, func(){count++})
  spx.RepeatUntil(func()bool{return count >= 5},func(){count++})
  spx.Warp(func(){spx.Repeat(5,func(){warped++; game.Step__0(1)})})
  spx.Forever(func(){steps++;game.Step__0(1)})
 })
 game.OnStart(func(){spx.WaitUntil(func()bool{return count >= 4}); observed=count})
 game.OnStart(func(){for {elapsed+=game.WaitNextFrame(); pulses++}})
 game.OnStart(func(){game.Wait(0.5);waited++})
 game.OnStart(func(){
  game.ResetTimer()
  for i:=0;;i++ {
   // After the first edge, track the timer with a reset every tick.
   if i==1 { firstTick=game.Timer() }
   if i>=5 { game.ResetTimer() }
   tracked=game.Timer()
   game.WaitNextFrame()
  }
 })
 game.OnCond(func() bool {
  // Check both the frozen clock and the pre-resume script state.
  if game.Timer()!=tracked { early++ }
  sampled=game.Timer()
  return sampled>0.01
 },func(){
  fired++
  if game.Timer()>sampled {checks++}
 })
 game.OnKey__0(spx.KeySpace,func(){
  keys++
  // An XGo for loop can finish a drawing batch even after a redraw.
  for i:=0;i<64;i++ { batch++; game.Step__0(1); spx.Sched() }
  spx.SchedNow()
  yielded++
 })
}`)}, host)
	if err != nil {
		t.Fatal(err)
	}
	for _, hz := range []int{30, 60, 90, 120} {
		ctx := t.Context()
		h, err := e.NewHost(ctx, host)
		if err != nil {
			t.Fatal(err)
		}
		call := func(name string, args ...uint64) uint32 {
			t.Helper()
			v, err := h.Call(ctx, name, args...)
			if err != nil {
				t.Fatal(err)
			}
			if len(v) == 1 {
				return uint32(v[0])
			}
			return 0
		}
		call("Configure", 0, 0, 0, 0, math.Float64bits(1), 1, 0, 0)
		guest, err := h.Load(ctx, code)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = guest.Call(ctx, "main"); err != nil {
			t.Fatal(err)
		}
		emit := func(id uint32, dt float64) {
			t.Helper()
			if err := guest.Dispatch(ctx, id, dt); err != nil {
				t.Fatal(err)
			}
		}
		dispatch := func(id uint32, dt float64) {
			t.Helper()
			carry := call("BeginFrame", math.Float64bits(25))
			emit(id, dt)
			if carry != 0 {
				emit(carry, 0)
			}
			for i := 0; ; i++ {
				round := call("NextRound", math.Float64bits(0))
				if round == 0 {
					return
				}
				if i > 10 {
					t.Fatal("unbounded script rounds")
				}
				emit(round, 0)
			}
		}
		check := func(name string, want int) {
			t.Helper()
			v, err := guest.Call(ctx, name)
			if err != nil || len(v) != 1 || v[0] != uint64(want) {
				t.Fatalf("%d Hz %s=%v err=%v want %d", hz, name, v, err, want)
			}
		}
		// A late-starting script receives the same level clock as the engine.
		const levelStart = 10.25
		call("SetLevelTime", math.Float64bits(levelStart))
		dispatch(0, 0)
		check("Count", 5)
		check("Observed", 4)
		check("Warped", 5)
		check("Steps", 1)
		check("Pulses", 0)
		for i := range hz {
			if i == 0 {
				call("Key", 32, 1)
			} else if i == 1 {
				call("Key", 32, 0)
			}
			dt := 1 / float64(hz)
			call("SetLevelTime", math.Float64bits(levelStart+float64(i+1)/float64(hz)))
			dispatch(1, dt)
			if i == 0 {
				check("Batch", 64)
				check("Yielded", 1)
			}
			if i+1 < hz/2 {
				check("Waited", 0)
			} else if i+1 == hz/2 {
				check("Waited", 1)
			}
		}
		check("Steps", hz+1)
		check("Pulses", hz)
		check("Keys", 1)
		check("Early", 0)
		check("TimerFired", 1)
		check("TimerChecks", 1)
		if v, err := guest.Call(ctx, "FirstTick"); err != nil || len(v) != 1 || math.Float64frombits(v[0]) != float64(1000/hz)/1000 {
			t.Fatalf("%d Hz timer did not truncate to milliseconds: %v, %v", hz, v, err)
		}
		if v, err := guest.Call(ctx, "Elapsed"); err != nil || len(v) != 1 || math.Abs(math.Float64frombits(v[0])-1) > 1e-9 {
			t.Fatalf("elapsed payloads %v, %v", v, err)
		}
		if n := call("Updates"); n != uint32(hz) {
			t.Fatalf("updates %d, want %d", n, hz)
		}
		// Work that yielded before a later redraw must not be lost. An
		// exhausted time budget likewise defers the next round one frame.
		for _, redraw := range []bool{false, true} {
			call("BeginFrame", math.Float64bits(25))
			id := call("LoopEvent", math.Float64bits(5))
			now := 25.
			if redraw {
				call("Redraw")
				now = 10
			}
			if id < 2 || call("NextRound", math.Float64bits(now)) != 0 || call("BeginFrame", math.Float64bits(50)) != id {
				t.Fatal("loop lost or resumed ahead of next frame")
			}
		}
		if err = guest.Close(ctx); err != nil {
			t.Fatal(err)
		}
		if err = h.Close(ctx); err != nil {
			t.Fatal(err)
		}
	}
}
