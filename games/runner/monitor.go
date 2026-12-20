//go:build js && wasm

package main

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"math"
	"syscall/js"
)

// SPX normally reflects on Game and sprite structs. Those fields live in
// the guest, so use the slots generated from the same XGo declarations.
func (g *stage) loadMonitors(module, code js.Value) error {
	sections := module.Call("customSections", code, "spx.monitors")
	if sections.Length() == 0 {
		return nil
	}
	buf := jsTypeUint8Array.New(sections.Index(0))
	if sections.Length() != 1 || buf.Length() > 1<<20 {
		return errors.New("invalid SPX monitor metadata")
	}
	raw := make([]byte, buf.Length())
	js.CopyBytesToGo(raw, buf)
	var keys [][2]string
	if err := json.Unmarshal(raw, &keys); err != nil {
		return err
	}
	g.watches = make(map[[2]string]int, len(keys))
	for i, key := range keys {
		g.watches[key] = i
	}
	return nil
}

func (g *stage) GuestVariable(target, name string, list bool) (func() any, func(float64) bool) {
	slot, ok := g.watches[[2]string{target, name}]
	if !ok {
		return nil, nil
	}
	h := g.host
	read := func() any {
		if n := h.Call("WatchNumber", slot).Float(); !math.IsNaN(n) {
			return n
		}
		offset := h.Call("WatchText", slot).Int()
		size := h.Call("WatchSize").Int()
		if size <= 0 || size > 16<<20 {
			return ""
		}
		buf := make([]byte, size)
		js.CopyBytesToGo(buf, jsTypeUint8Array.New(h.Get("memory").Get("buffer"), offset, size))
		if list {
			return monitorList(buf)
		}
		return string(buf)
	}
	return read, func(n float64) bool { return h.Call("WatchSet", slot, n).Int() != 0 }
}

func monitorList(data []byte) []string {
	var items []string
	for len(data) >= 4 {
		n := binary.LittleEndian.Uint32(data)
		data = data[4:]
		if uint64(n) > uint64(len(data)) {
			return nil
		}
		items = append(items, string(data[:n]))
		data = data[n:]
	}
	return items
}
