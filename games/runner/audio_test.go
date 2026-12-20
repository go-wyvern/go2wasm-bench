package main

import (
	"slices"
	"testing"
)

type audioProbe struct {
	t                 *testing.T
	channel           int64
	active            int64
	silent, destroyed bool
	loads             []string
}

func (p *audioProbe) CreateAudio() int64 { return p.channel }
func (p *audioProbe) SetVolume(ch int64, volume float64) {
	if ch != p.channel || volume != 0 {
		p.t.Fatal("changed project volume")
	}
	p.silent = true
}
func (p *audioProbe) PlayWithAttenuation(ch int64, file string, owner int64, attenuation, distance float64) int64 {
	if ch != p.channel || p.active != 0 || !p.silent || p.destroyed || owner != 0 {
		p.t.Fatal("preload must be silent and isolated")
	}
	p.loads = append(p.loads, file)
	if file != "missing.mp3" {
		p.active = int64(len(p.loads) + 100)
	}
	return p.active
}
func (p *audioProbe) Stop(id int64) {
	if id == 0 || id != p.active {
		p.t.Fatal("wrong playback ID")
	}
	p.active = 0
}
func (p *audioProbe) DestroyAudio(ch int64) {
	if ch == 0 || ch != p.channel || p.active != 0 || p.destroyed {
		p.t.Fatal("channel lifetime")
	}
	p.destroyed = true
}

func TestPreloadAudio(t *testing.T) {
	p := &audioProbe{t: t, channel: 7}
	preloadAudio(p, nil)
	if p.destroyed || p.silent {
		t.Fatal("allocated unused channel")
	}
	preloadAudio(p, []string{"a.mp3", "missing.mp3", "a.mp3", "b.mp3"})
	if !p.destroyed || !slices.Equal(p.loads, []string{"a.mp3", "missing.mp3", "b.mp3"}) {
		t.Fatal(p)
	}
	p = &audioProbe{t: t}
	preloadAudio(p, []string{"a.mp3"})
	if p.silent || p.destroyed || len(p.loads) != 0 {
		t.Fatal("used unavailable channel")
	}
}
