package main

import inflection "github.com/jinzhu/inflection"

func Check() int {

	if inflection.Plural("person") == "people" && inflection.Singular("children") == "child" {
		return 1
	}
	return 0
}

func main() {
	if Check() != 1 {
		panic("unexpected result")
	}
}
