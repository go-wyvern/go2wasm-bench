package adapter

import (
	"archive/zip"
	"bytes"
	"go/parser"
	"go/token"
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

func TestAdaptGeneratedLists(t *testing.T) {
	const literal = `"spx.XGot_Game_Main(this, s)"`
	src := []byte("package main\n//line Ball.spx:111\nfunc f(){_= " + literal + "; spx.XGot_Game_Main(this,s);this.SetLayer__1(3,9999999999);_=spx.NewList(109017817990);_=spx.NewList(" + strings.Repeat("1,2,", 600) + "3)}")
	var helpers bytes.Buffer
	got, err := adapt(src, &helpers)
	if err != nil {
		t.Fatal(err)
	}
	for _, x := range []string{literal, "g2Main(this,s)", "3,2147483647", "float64(109017817990)"} {
		if !strings.Contains(string(got), x) {
			t.Fatalf("adapt did not preserve %q in %s", x, got)
		}
	}
	if !strings.Contains(helpers.String(), "Part128") {
		t.Fatal("large list was not split")
	}
	if _, err := parser.ParseFile(token.NewFileSet(), "main.go", string(got)+"\n"+helpers.String(), 0); err != nil {
		t.Fatal(err)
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
func(this *A) f(x int){spx.Procedure(func(){this._xgodeco_f(x);return});return}
func(this *A) _xgodeco_f(x int){this.Stop(spx.ThisScript)}
func(this *B) f(x int){spx.Procedure(func(){this._xgodeco_f(x);return});return}
func(this *B) _xgodeco_f(x int){if x>0 {this.Stop(spx.ThisScript)}}
func(this *A) g(){spx.Procedure(func(){this._xgodeco_g(effect())})}
func(this *A) _xgodeco_g(x int){this.Stop(spx.ThisScript)}
func(this *B) Main(){this.Stop(spx.ThisScript)}
`
	got, err := adapt([]byte(src), new(bytes.Buffer))
	want := strings.Replace(src, "spx.Procedure(func(){this._xgodeco_f(x);return})", "return", 1)
	if err != nil || string(got) != want {
		t.Fatalf("adapt procedures: %s, %v", got, err)
	}
}
