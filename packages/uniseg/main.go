package main

import uniseg "github.com/rivo/uniseg"

func Check() int {

	if uniseg.GraphemeClusterCount("a\u0308🇨🇳") == 2 {
		return 1
	}
	return 0
}

func main() {
	if Check() != 1 {
		panic("unexpected result")
	}
}
