// Package adapter compiles a complete XGo-generated game and its SPX event
// bindings as a linked guest. Sprite handlers and their script bodies remain in the guest.
package adapter

import (
	"bytes"
	"embed"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"go/ast"
	"go/constant"
	"go/parser"
	"go/token"
	"math"
	"strconv"
	"strings"
)

//go:embed *.go.txt
var library embed.FS

const spxPath = "github.com/goplus/spx/v4"

func files(names ...string) map[string][]byte {
	m := map[string][]byte{}
	for _, n := range names {
		f := n + ".go"
		data, err := library.ReadFile(f + ".txt")
		if err != nil {
			panic(err)
		}
		m[f] = data
	}
	return m
}

// Host builds the shared scene and Scratch value implementation.
func Host() ([]byte, error) {
	e := newCompiler()
	e.HostPath = "go2wasm.local/scene"
	return e.CompileHost(files("world", "values", "monitor", "random_offline"))
}

// HostSources builds the public scene package in the SPX application.
// Standalone scene tests have no SPX session and use a private source instead.
func HostSources() map[string][]byte {
	return files("world", "values", "monitor", "random")
}

// Sprites reads XGo sprite registration order from the generated entry.
func Sprites(src []byte) ([]string, error) {
	p, err := ParseProject(src)
	if err != nil {
		return nil, err
	}
	return p.Names, nil
}

// Project reuses the syntax tree from sprite discovery during script adaptation.
type Project struct {
	src   []byte
	file  *ast.File
	Names []string
}

func parseSource(src []byte) (*ast.File, error) {
	return parser.ParseFile(token.NewFileSet(), "main.go", src, parser.SkipObjectResolution)
}

// ParseProject reads sprite registration once. The caller must keep src immutable.
func ParseProject(src []byte) (*Project, error) {
	f, err := parseSource(src)
	if err != nil {
		return nil, err
	}
	names, err := spriteNames(f)
	if err != nil {
		return nil, err
	}
	return &Project{src, f, names}, nil
}

func spriteNames(f *ast.File) ([]string, error) {
	// Preserve XGo's object order, which differs from the project's z-order.
	for _, d := range f.Decls {
		fn, ok := d.(*ast.FuncDecl)
		if !ok || fn.Recv == nil || fn.Name.Name != "Main" {
			continue
		}
		a, ok := fn.Recv.List[0].Type.(*ast.StarExpr)
		if !ok {
			continue
		}
		recv, ok := a.X.(*ast.Ident)
		if !ok || recv.Name != "Game" {
			continue
		}
		refs := map[string]string{}
		for _, stmt := range fn.Body.List {
			if assign, ok := stmt.(*ast.AssignStmt); ok && len(assign.Rhs) == 1 {
				id, ok := assign.Lhs[0].(*ast.Ident)
				if !ok {
					continue
				}
				addr, ok := assign.Rhs[0].(*ast.UnaryExpr)
				if !ok || addr.Op != token.AND {
					continue
				}
				lit, ok := addr.X.(*ast.CompositeLit)
				if !ok {
					continue
				}
				if name, ok := lit.Type.(*ast.Ident); ok {
					refs[id.Name] = name.Name
				}
			}
			st, ok := stmt.(*ast.ExprStmt)
			if !ok {
				continue
			}
			call, ok := st.X.(*ast.CallExpr)
			if !ok || len(call.Args) == 0 {
				continue
			}
			sel, ok := call.Fun.(*ast.SelectorExpr)
			if !ok || sel.Sel.Name != "XGot_Game_Main" {
				continue
			}
			var names []string
			for _, arg := range call.Args[1:] {
				r, ok := arg.(*ast.Ident)
				if !ok || refs[r.Name] == "" {
					return nil, fmt.Errorf("unknown sprite registration")
				}
				names = append(names, refs[r.Name])
			}
			return names, nil
		}
	}
	return nil, fmt.Errorf("no XGo game entry")
}

// Compile links one game to its shared host and records the SPX sprite names.
func Compile(host, src []byte, names []string, scene *Scene) ([]byte, error) {
	return (&Project{src: src, Names: names}).Compile(host, scene)
}

// Compile uses the ordinary SDK when preparation is unavailable.
func (p *Project) Compile(host []byte, scene *Scene) ([]byte, error) {
	e := guestEngine()
	return compile(func(files map[string][]byte) ([]byte, error) {
		return e.CompileGuest(files, host)
	}, p, scene)
}

func guestEngine() *engine {
	e := newCompiler()
	e.Packages = map[string]map[string][]byte{"go2wasm.local/math": files("math"), spxPath: files("api", "visual"), spxPath + "/pkg/scratchcompat": files("compat", "selectors")}
	return e
}

func compile(build func(map[string][]byte) ([]byte, error), project *Project, scene *Scene) ([]byte, error) {
	names := project.Names
	if scene == nil || len(names)+1 != len(scene.Costumes) || len(names) != len(scene.Order) {
		return nil, fmt.Errorf("inconsistent sprite metadata")
	}
	var b bytes.Buffer
	fmt.Fprintf(&b, "package main\nimport %q\n", spxPath)
	fmt.Fprintf(&b, "func init(){spx.Project(%#v,%#v)}\n", append([]string{""}, names...), scene.Costumes)
	for _, n := range names {
		if !token.IsIdentifier(n) {
			return nil, fmt.Errorf("invalid sprite identifier %s", strconv.Quote(n))
		}
		fmt.Fprintf(&b, "func (s *%s) G2Register(id int){s.SpriteImpl.Bind(id,func(j int){copy:=*s;copy.G2Register(j)});snapshot:=*s;s.Main();if s.G2Cloned(){*s=snapshot}}\n", n)
	}
	// A typed entry avoids registering every promoted sprite method as an
	// interface callback. The generated script bodies stay intact.
	b.WriteString("func g2Main(g *Game")
	for i, n := range names {
		fmt.Fprintf(&b, ",s%d *%s", i, n)
	}
	b.WriteString("){g.Game.Bind(0,nil);spx.Begin()\n")
	for _, i := range scene.Order {
		fmt.Fprintf(&b, "s%d.G2Register(%d)\n", i, i+1)
	}
	// Reuse the parse in adapt to validate monitor fields before emitting
	// typed references. Project JSON must never be inserted as Go source.
	b.WriteString("g.MainEntry()\n")
	var watches [][2]string
	var helpers bytes.Buffer
	src, err := project.adapt(&helpers, func(fields map[[2]string]bool) {
		owners := map[string]string{"": "g"}
		for i, n := range names {
			owners[n] = fmt.Sprintf("s%d", i)
		}
		for _, key := range scene.Monitors {
			owner, ok := owners[key[0]]
			if !ok || !fields[key] {
				continue
			}
			fmt.Fprintf(&b, "spx.G2Watch(%d,&%s.%s)\n", len(watches), owner, key[1])
			watches = append(watches, key)
		}
	})
	b.WriteString("}\n")
	b.Write(helpers.Bytes())
	if err != nil {
		return nil, err
	}
	module, err := build(map[string][]byte{"main.go": src, "bindings.go": b.Bytes()})
	if err != nil {
		return nil, err
	}
	// The native SPX loader needs the prototype names before Game.Main runs.
	raw, err := json.Marshal(names)
	if err != nil {
		return nil, err
	}
	module = customSection(module, "spx.sprites", raw)
	if len(watches) > 0 {
		data, err := json.Marshal(watches)
		if err != nil {
			return nil, err
		}
		module = customSection(module, "spx.monitors", data)
	}
	return module, nil
}

func customSection(module []byte, name string, raw []byte) []byte {
	section := append(binary.AppendUvarint(nil, uint64(len(name))), name...)
	section = append(section, raw...)
	module = binary.AppendUvarint(append(module, 0), uint64(len(section)))
	return append(module, section...)
}

// Only specialize the concrete receiver shapes emitted by XGo. In particular,
// a field promoted by *Game can be hidden by a field or method on a sprite.
// An unknown embedding means we cannot prove where a selector resolves.
type receiverShape struct {
	base          string
	game, unknown bool
	members       map[string]string
}

func receiverName(fn *ast.FuncDecl) string {
	if fn.Recv != nil && len(fn.Recv.List) == 1 {
		t := fn.Recv.List[0].Type
		if ptr, ok := t.(*ast.StarExpr); ok {
			t = ptr.X
		}
		if id, ok := t.(*ast.Ident); ok {
			return id.Name
		}
	}
	return ""
}

// A method can declare a local named this, spx or scratchcompat, including
// inside an event closure. Decline optional rewrites for the whole method
// when a name can be shadowed. No extra parse or type check is necessary.
func shadowed(fn *ast.FuncDecl) bool {
	reserved := func(id *ast.Ident) bool {
		switch id.Name {
		case "this", "spx", "scratchcompat", "int", "float64":
			return true
		}
		return false
	}
	if fn.Body == nil {
		return true
	}
	for n := range ast.Preorder(fn) {
		if fn.Recv != nil && n == fn.Recv.List[0] {
			continue
		}
		var names []*ast.Ident
		switch x := n.(type) {
		case *ast.Field:
			names = x.Names
		case *ast.ValueSpec:
			names = x.Names
		case *ast.TypeSpec:
			if reserved(x.Name) {
				return true
			}
		case *ast.AssignStmt:
			if x.Tok == token.DEFINE {
				for _, e := range x.Lhs {
					if id, ok := e.(*ast.Ident); ok && reserved(id) {
						return true
					}
				}
			}
		case *ast.RangeStmt:
			if x.Tok == token.DEFINE {
				for _, e := range []ast.Expr{x.Key, x.Value} {
					if id, ok := e.(*ast.Ident); ok && reserved(id) {
						return true
					}
				}
			}
		}
		for _, id := range names {
			if reserved(id) {
				return true
			}
		}
	}
	return false
}

func (r *receiverShape) promotes(name string) bool {
	if r == nil || r.base == "" || r.unknown {
		return false
	}
	_, hidden := r.members[name]
	return !hidden
}

// XGo emits a Procedure wrapper around each Scratch custom block. When
// the entire decorated body is Stop(ThisScript), calling it is a no-op.
// Elide only the wrapper's call, preserving evaluation of caller arguments.
// Conditional stops and nested callbacks go through Procedure as usual.
func emptyProcedures(file *ast.File, text func(ast.Node) string, receivers map[*ast.FuncDecl]*receiverShape) map[*ast.CallExpr]bool {
	singleCall := func(body *ast.BlockStmt) *ast.CallExpr {
		if body == nil || len(body.List) == 0 || len(body.List) > 2 {
			return nil
		}
		if len(body.List) == 2 {
			if ret, ok := body.List[1].(*ast.ReturnStmt); !ok || len(ret.Results) != 0 {
				return nil
			}
		}
		if stmt, ok := body.List[0].(*ast.ExprStmt); ok {
			c, _ := stmt.X.(*ast.CallExpr)
			return c
		}
		return nil
	}
	methods := make(map[string]*ast.CallExpr)
	for _, decl := range file.Decls {
		f, ok := decl.(*ast.FuncDecl)
		if !ok || f.Recv == nil || f.Type.Results != nil {
			continue
		}
		recv := f.Recv.List[0]
		if receivers[f].promotes("Stop") {
			methods[text(recv.Type)+"."+f.Name.Name] = singleCall(f.Body)
		}
	}
	empty := make(map[*ast.CallExpr]bool)
	for name, wrapper := range methods {
		if wrapper == nil || text(wrapper.Fun) != "spx.Procedure" || len(wrapper.Args) != 1 {
			continue
		}
		closure, ok := wrapper.Args[0].(*ast.FuncLit)
		if !ok {
			continue
		}
		call := singleCall(closure.Body)
		recv, method, _ := strings.Cut(name, ".")
		if call == nil || text(call.Fun) != "this._xgodeco_"+method {
			continue
		}
		pure := true
		for _, arg := range call.Args {
			if _, ok := arg.(*ast.Ident); !ok {
				pure = false
			}
		}
		stop := methods[recv+"._xgodeco_"+method]
		if pure && stop != nil && text(stop.Fun) == "this.Stop" && len(stop.Args) == 1 && text(stop.Args[0]) == "spx.ThisScript" {
			empty[wrapper] = true
		}
	}
	return empty
}

// Materialize large literal tables from a Wasm data segment. Each item
// carries its Scratch type and a bounded run length. Use the same int-to-
// float widening as the source path and retain ordinary Go expressions for
// literals we cannot represent in this format.
func literalTable(args []ast.Expr) (string, bool) {
	data := binary.LittleEndian.AppendUint32(nil, uint32(len(args)))
	var last int
	for i, arg := range args {
		negative := false
		if u, ok := arg.(*ast.UnaryExpr); ok && u.Op == token.SUB {
			negative, arg = true, u.X
		}
		v, ok := arg.(*ast.BasicLit)
		if !ok {
			return "", false
		}
		start := len(data)
		data = append(data, 1)
		switch v.Kind {
		case token.STRING:
			value, err := strconv.Unquote(v.Value)
			if negative || err != nil {
				return "", false
			}
			data = binary.LittleEndian.AppendUint32(append(data, 's'), uint32(len(value)))
			data = append(data, value...)
		case token.INT, token.FLOAT:
			num := constant.MakeFromLiteral(v.Value, v.Kind, 0)
			if num.Kind() == constant.Unknown {
				return "", false
			}
			if negative {
				num = constant.UnaryOp(token.SUB, num, 0)
			}
			if v.Kind == token.INT && constant.BitLen(num) <= 31 {
				n, _ := constant.Int64Val(num)
				data = binary.LittleEndian.AppendUint32(append(data, 'i'), uint32(n))
			} else {
				n, _ := constant.Float64Val(num)
				if math.IsInf(n, 0) {
					return "", false
				}
				data = binary.LittleEndian.AppendUint64(append(data, 'f'), math.Float64bits(n))
			}
		default:
			return "", false
		}
		if i > 0 && data[last] < 255 && bytes.Equal(data[last+1:start], data[start+1:]) {
			data[last]++
			data = data[:start]
		} else {
			last = start
		}
	}
	return string(data), true
}

// Go positions can include XGo //line directives.
func adapt(src []byte, helpers *bytes.Buffer) ([]byte, error) {
	return adaptWithFields(src, helpers, nil)
}
func adaptWithFields(src []byte, helpers *bytes.Buffer, bind func(map[[2]string]bool)) ([]byte, error) {
	return (&Project{src: src}).adapt(helpers, bind)
}

func (p *Project) adapt(helpers *bytes.Buffer, bind func(map[[2]string]bool)) ([]byte, error) {
	src, file := p.src, p.file
	if file == nil {
		var err error
		file, err = parseSource(src)
		if err != nil {
			return nil, err
		}
	}
	// The token's file-relative offset is independent of XGo //line directives.
	physical := func(pos token.Pos) int { return int(pos - file.FileStart) }
	text := func(n ast.Node) string {
		return string(src[physical(n.Pos()):physical(n.End())])
	}
	type edit struct {
		start, end int
		value      string
	}
	// Only specialize XGo fields which are unambiguously SPX lists, including
	// fields promoted from Game. A user-defined At method can do other work.
	shapes := map[string]*receiverShape{}
	spxImported, compatImported := false, false
	for _, imp := range file.Imports {
		if imp.Name != nil {
			continue
		}
		switch imp.Path.Value {
		case strconv.Quote(spxPath):
			spxImported = true
		case strconv.Quote(spxPath + "/pkg/scratchcompat"):
			compatImported = true
		}
	}
	if spxImported {
		fields := map[[2]string]bool{}
		for _, d := range file.Decls {
			decl, ok := d.(*ast.GenDecl)
			if !ok || decl.Tok != token.TYPE {
				continue
			}
			for _, item := range decl.Specs {
				spec := item.(*ast.TypeSpec)
				st, ok := spec.Type.(*ast.StructType)
				if !ok {
					continue
				}
				owner := spec.Name.Name
				shape := &receiverShape{members: make(map[string]string)}
				shapes[owner] = shape
				if owner == "Game" {
					owner = ""
				}
				for _, field := range st.Fields.List {
					kind := text(field.Type)
					if len(field.Names) == 0 {
						switch kind {
						case "spx.Game", "spx.SpriteImpl":
							shape.base = strings.TrimPrefix(kind, "spx.")
						case "*Game":
							shape.game = true
						default:
							shape.unknown = true
						}
					}
					for _, id := range field.Names {
						shape.members[id.Name] = kind
					}
					switch kind {
					case "int", "float64", "string", "spx.Value", "spx.List":
						for _, id := range field.Names {
							if id.Name != "_" {
								fields[[2]string{owner, id.Name}] = true
							}
						}
					}
				}
			}
		}
		if bind != nil {
			bind(fields)
		}
	}
	receivers := map[*ast.FuncDecl]*receiverShape{}
	skip := map[*ast.FuncDecl]bool{}
	for _, decl := range file.Decls {
		fn, ok := decl.(*ast.FuncDecl)
		if !ok {
			continue
		}
		r := shapes[receiverName(fn)]
		if r != nil {
			r.members[fn.Name.Name] = ""
		}
		if shadowed(fn) {
			skip[fn] = true
			continue
		}
		if r == nil || fn.Recv == nil {
			continue
		}
		names := fn.Recv.List[0].Names
		if len(names) == 1 && names[0].Name == "this" {
			receivers[fn] = r
		}
	}
	empty := emptyProcedures(file, text, receivers)
	var edits []edit
	change := func(n ast.Node, x string) {
		edits = append(edits, edit{physical(n.Pos()), physical(n.End()), x})
	}
	// Prefer the scene's existing Go implementations for XGo's small set of
	// math and formatting calls. Keep other imports on the full SDK path.
	for _, imp := range file.Imports {
		if imp.Name != nil || (imp.Path.Value != `"fmt"` && imp.Path.Value != `"math"`) {
			continue
		}
		pkg := strings.Trim(imp.Path.Value, `"`)
		ok := true
		ast.Inspect(file, func(n ast.Node) bool {
			if sel, yes := n.(*ast.SelectorExpr); yes {
				if id, yes := sel.X.(*ast.Ident); yes && id.Name == pkg {
					switch pkg + "." + sel.Sel.Name {
					case "fmt.Sprintf", "math.Pi", "math.Sin", "math.Cos", "math.Abs", "math.Floor",
						"math.Ceil", "math.Sqrt", "math.Exp", "math.Tan", "math.Asin", "math.Atan":
					default:
						ok = false
					}
				}
			}
			return ok
		})
		if ok {
			if pkg == "fmt" {
				change(imp, `fmt "go2wasm.local/scene"`)
			} else {
				change(imp, `"go2wasm.local/math"`)
			}
		}
	}
	ast.PreorderStack(file, nil, func(n ast.Node, stack []ast.Node) bool {
		if f, ok := n.(*ast.FuncDecl); ok && skip[f] {
			return false
		}
		c, ok := n.(*ast.CallExpr)
		if !ok || len(c.Args) == 0 {
			return true
		}
		sel, ok := c.Fun.(*ast.SelectorExpr)
		if !ok {
			return true
		}
		owner, _ := stack[1].(*ast.FuncDecl)
		receiver := receivers[owner]
		fieldOf := func(n ast.Expr, kind string) bool {
			field, ok := n.(*ast.SelectorExpr)
			if !ok || receiver == nil || text(field.X) != "this" {
				return false
			}
			t, declared := receiver.members[field.Sel.Name]
			if !declared && receiver.game && !receiver.unknown && shapes["Game"] != nil {
				t = shapes["Game"].members[field.Sel.Name]
			}
			return t == kind
		}
		// Avoid round-tripping a boxed Value through the guest just to compare
		// it in the host. Evaluate the original index exactly once.
		if at, ok := c.Args[0].(*ast.CallExpr); ok && len(at.Args) == 1 && (sel.Sel.Name == "Equal" || sel.Sel.Name == "Contains") {
			if get, ok := at.Fun.(*ast.SelectorExpr); ok && get.Sel.Name == "At" && fieldOf(get.X, "spx.List") && simpleListIndex(at.Args[0]) {
				if sel.Sel.Name == "Contains" && len(c.Args) == 1 && fieldOf(sel.X, "spx.List") {
					change(c, text(sel.X)+".ContainsAt(&"+text(get.X)+","+text(at.Args[0])+")")
					return false
				}
				if compatImported && text(sel) == "scratchcompat.Equal" && len(c.Args) == 2 {
					if fieldOf(c.Args[1], "float64") {
						change(c, "scratchcompat.EqualAtFloat(&"+text(get.X)+","+text(at.Args[0])+","+text(c.Args[1])+")")
						return false
					}
					if lit, ok := c.Args[1].(*ast.BasicLit); ok && lit.Kind == token.STRING {
						s, _ := strconv.Unquote(lit.Value)
						if i, err := strconv.ParseInt(s, 10, 32); err == nil && strconv.FormatInt(i, 10) == s {
							change(c, "scratchcompat.EqualAtInt(&"+text(get.X)+","+text(at.Args[0])+","+s+")")
							return false
						}
					}
				}
			}
		}
		if !spxImported {
			return true
		}
		switch text(sel) {
		case "spx.Procedure":
			if empty[c] {
				// Preserve the promoted method selector’s nil receiver check.
				change(c, "_ = &this."+receiver.base+"; return")
				return false
			}
		case "spx.XGot_Game_Main":
			change(sel, "g2Main")
		case "scratchcompat.ResolveCostumeIndex", "scratchcompat.SetVolume", "scratchcompat.ResolveBackdropIndex":
			if a := text(c.Args[0]); compatImported && receiver != nil && (a == "this" || a == "this.Game") {
				change(c.Args[0], a+".G2Base()")
			}
		case "spx.NewList":
			// Large XBP lists otherwise become a huge single Wasm function
			// with thousands of live boxed arguments. Keep literal runs compact.
			if len(c.Args) >= 32 {
				if data, ok := literalTable(c.Args); ok {
					change(c, "spx.NewLiteralList("+strconv.Quote(data)+")")
					return false
				}
			}
			var args []string
			for _, arg := range c.Args {
				expr := arg
				if u, ok := expr.(*ast.UnaryExpr); ok && u.Op == token.SUB {
					expr = u.X
				}
				v, ok := expr.(*ast.BasicLit)
				if !ok {
					return true
				}
				x := text(arg)
				if v.Kind == token.INT && constant.BitLen(constant.MakeFromLiteral(v.Value, token.INT, 0)) > 31 {
					x = "float64(" + x + ")"
				}
				args = append(args, x)
			}
			if len(args) <= 128 {
				for i, x := range args {
					if x != text(c.Args[i]) {
						change(c.Args[i], x)
					}
				}
				return false
			}
			name := fmt.Sprintf("g2List%d", int(c.Pos()))
			fmt.Fprintf(helpers, "func %s() spx.List{ xs:=make([]any,0,%d)\n", name, len(args))
			// Chunk distinct literals to stay well below V8's per-function
			// limit on locals, even for large nonrepeating numeric tables.
			var chunks bytes.Buffer
			chunkStart := -1
			for i := 0; i < len(args); {
				if len(args) > 512 && (chunkStart < 0 || i-chunkStart >= 128) {
					if chunkStart >= 0 {
						chunks.WriteString("return xs}\n")
					}
					chunkStart = i
					fmt.Fprintf(helpers, "xs=%sPart%d(xs)\n", name, i)
					fmt.Fprintf(&chunks, "func %sPart%d(xs []any)[]any{\n", name, i)
				}
				dst := helpers
				if chunkStart >= 0 {
					dst = &chunks
				}

				end := i + 1
				for end < len(args) && args[end] == args[i] {
					end++
				}
				if end-i > 2 {
					fmt.Fprintf(dst, "for i:=0;i<%d;i++{xs=append(xs,%s)}\n", end-i, args[i])
				} else {
					for j := i; j < end; j++ {
						fmt.Fprintf(dst, "xs=append(xs,%s)\n", args[j])
					}
				}
				i = end
			}
			helpers.WriteString("return spx.NewList(xs...)}\n")
			if chunkStart >= 0 {
				chunks.WriteString("return xs}\n")
				helpers.Write(chunks.Bytes())
			}
			change(c, name+"()")
			return false
		default:
			if sel.Sel.Name == "SetLayer__1" && text(sel.X) == "this" && receiver.promotes("SetLayer__1") && len(c.Args) == 2 {
				if direction := text(c.Args[0]); direction != "spx.Forward" && direction != "spx.Backward" {
					return true
				}
				if v, ok := c.Args[1].(*ast.BasicLit); ok && v.Kind == token.INT && constant.BitLen(constant.MakeFromLiteral(v.Value, token.INT, 0)) > 31 {
					change(v, "2147483647")
				}
			}
		}
		return true
	})
	var out bytes.Buffer
	offset := 0
	for _, e := range edits {
		if e.start < offset {
			return nil, fmt.Errorf("overlapping SPX source edits")
		}
		out.Write(src[offset:e.start])
		out.WriteString(e.value)
		offset = e.end
	}
	out.Write(src[offset:])
	return out.Bytes(), nil
}

// Keep calls with side effects and nested rewrites on the general path.
func simpleListIndex(expr ast.Expr) bool {
	switch n := expr.(type) {
	case *ast.BasicLit, *ast.Ident:
		return true
	case *ast.SelectorExpr:
		return simpleListIndex(n.X)
	case *ast.ParenExpr:
		return simpleListIndex(n.X)
	case *ast.BinaryExpr:
		return simpleListIndex(n.X) && simpleListIndex(n.Y)
	case *ast.UnaryExpr:
		return n.Op != token.ARROW && simpleListIndex(n.X)
	case *ast.CallExpr:
		id, ok := n.Fun.(*ast.Ident)
		return ok && id.Name == "int" && len(n.Args) == 1 && simpleListIndex(n.Args[0])
	}
	return false
}
