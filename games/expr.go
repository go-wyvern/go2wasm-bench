package main

import (
	"fmt"
	"go/ast"
	"go/token"
	"go/types"
	"strings"

	"github.com/goplus/ixgo"
)

// Arithmetic kernels are a separate microbenchmark. Preserve operators,
// constants and numeric conversions. Parameterize variable reads, field
// reads and scalar call results. Never pass this off as a game build.
func kernels(sp *ixgo.SourcePackage) ([]byte, int) {
	if sp == nil || sp.Info == nil {
		return nil, 0
	}
	var b strings.Builder
	b.WriteString("package main\nfunc main(){}\n")
	count := 0
	for _, file := range sp.Files {
		if sp.Context.FileSet.PositionFor(file.Pos(), false).Filename != "main.go" {
			continue
		}
		ast.Inspect(file, func(n ast.Node) bool {
			expr, ok := n.(*ast.BinaryExpr)
			if !ok {
				return true
			}
			if count >= 128 {
				return false
			}
			result := scalar(sp.Info.TypeOf(expr))
			if result == "" {
				return true
			}
			var params []string
			body, ok := arithmetic(expr, sp.Info, &params)
			if !ok || len(params) == 0 || len(params) > 16 {
				return true
			}
			fmt.Fprintf(&b, "func Expr%d(%s) %s {return %s}\n", count, strings.Join(params, ","), result, body)
			count++
			return false
		})
	}
	return []byte(b.String()), count
}

func scalar(t types.Type) string {
	b, ok := t.(*types.Basic)
	if !ok || b.Info()&types.IsUntyped != 0 || b.Info()&(types.IsInteger|types.IsFloat) == 0 {
		return ""
	}
	return b.Name()
}

func arithmetic(e ast.Expr, info *types.Info, params *[]string) (string, bool) {
	switch x := e.(type) {
	case *ast.BinaryExpr:
		switch x.Op {
		case token.ADD, token.SUB, token.MUL, token.QUO, token.REM, token.AND, token.OR, token.XOR, token.AND_NOT, token.SHL, token.SHR:
		default:
			return "", false
		}
		left, l := arithmetic(x.X, info, params)
		right, r := arithmetic(x.Y, info, params)
		return "(" + left + " " + x.Op.String() + " " + right + ")", l && r
	case *ast.UnaryExpr:
		if x.Op != token.SUB && x.Op != token.ADD && x.Op != token.XOR {
			return "", false
		}
		sub, ok := arithmetic(x.X, info, params)
		return "(" + x.Op.String() + sub + ")", ok
	case *ast.ParenExpr:
		return arithmetic(x.X, info, params)
	case *ast.BasicLit:
		return x.Value, x.Kind == token.INT || x.Kind == token.FLOAT
	case *ast.CallExpr:
		if info.Types[x.Fun].IsType() && len(x.Args) == 1 {
			typ := scalar(info.TypeOf(e))
			sub, ok := arithmetic(x.Args[0], info, params)
			return typ + "(" + sub + ")", ok && typ != ""
		}
	case *ast.Ident, *ast.SelectorExpr, *ast.IndexExpr:
	default:
		return "", false
	}
	typ := scalar(info.TypeOf(e))
	if typ == "" {
		return "", false
	}
	name := fmt.Sprintf("p%d", len(*params))
	*params = append(*params, name+" "+typ)
	return name, true
}
