package main

import snappy "github.com/golang/snappy"

func Check() int {
	in := []byte("one two one two one two")
	out, err := snappy.Decode(nil, snappy.Encode(nil, in))
	if err == nil && string(out) == string(in) {
		return 1
	}
	return 0
}

func main() {
	if Check() != 1 {
		panic("unexpected result")
	}
}
