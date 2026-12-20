package main

import difflib "github.com/pmezard/go-difflib/difflib"

func Check() int {
	m := difflib.NewMatcher([]string{"a", "b"}, []string{"a", "c"})
	if m.Ratio() == 0.5 {
		return 1
	}
	return 0
}

func main() {
	if Check() != 1 {
		panic("unexpected result")
	}
}
