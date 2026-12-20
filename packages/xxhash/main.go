package main

import xxhash "github.com/cespare/xxhash/v2"

func Check() int {

	if xxhash.Sum64String("") == 0xef46db3751d8e999 {
		return 1
	}
	return 0
}

func main() {
	if Check() != 1 {
		panic("unexpected result")
	}
}
