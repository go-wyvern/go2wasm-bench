package main

import lru "github.com/hashicorp/golang-lru/v2/simplelru"

func Check() int {
	cache, err := lru.NewLRU[int, int](2, nil)
	if err != nil {
		return 0
	}
	cache.Add(1, 10)
	cache.Add(2, 20)
	cache.Get(1)
	cache.Add(3, 30)
	if cache.Contains(1) && !cache.Contains(2) && cache.Contains(3) {
		return 1
	}
	return 0
}

func main() {
	if Check() != 1 {
		panic("unexpected result")
	}
}
