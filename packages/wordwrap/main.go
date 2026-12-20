package main

import wordwrap "github.com/mitchellh/go-wordwrap"

func Check() int {

	if wordwrap.WrapString("first second", 7) == "first\nsecond" {
		return 1
	}
	return 0
}

func main() {
	if Check() != 1 {
		panic("unexpected result")
	}
}
