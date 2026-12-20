//go:build js && wasm

package main

import "github.com/goplus/spx/v4"

// Both the stage and individual sprites own SPX effects and sound settings.
type actionTarget interface {
	SetGraphicEffect(spx.EffectKind, float64)
	ChangeGraphicEffect(spx.EffectKind, float64)
	ClearGraphicEffects()
	Play__0(spx.SoundName)
	PlayAndWait(spx.SoundName)
	SetVolume(float64)
	SetSoundEffect(spx.SoundEffectKind, float64)
	ChangeSoundEffect(spx.SoundEffectKind, float64)
	ClearSoundEffects()
	HideVar(spx.PropertyName)
	ShowVar(spx.PropertyName)
	Ask(any)
}

// The guest IDs in adapter/api.go.txt differ from SPX's native enums.
var graphicEffects = [...]spx.EffectKind{
	spx.GhostEffect, spx.BrightnessEffect, spx.ColorEffect, spx.PixelateEffect, spx.WhirlEffect,
}
var soundEffects = [...]spx.SoundEffectKind{spx.SoundPitchEffect, spx.SoundPanEffect}

func (g *stage) actions(pens int) {
	drawn := 0
	n := g.host.Call("Actions").Int()
	defer g.host.Call("ClearActions")
	for i := range n {
		field := func(k int) float64 { return g.host.Call("Action", i, k).Float() }
		slot, op := int(field(0)), int(field(1))
		var sprite *spx.SpriteImpl
		var target actionTarget = &g.Game
		if slot != 0 {
			// A clone can disappear before its queued updates are delivered.
			if slot < 0 || slot >= len(g.sprites) || g.sprites[slot] == nil {
				continue
			}
			sprite = g.sprites[slot]
			target = sprite
		}
		x, y := field(2), field(3)
		text := func() string {
			buf := make([]byte, int(field(4)))
			for j := range buf {
				buf[j] = byte(field(5 + j))
			}
			return string(buf)
		}
		switch op {
		case 1:
			if sprite == nil {
				continue
			}
			switch int(x) {
			case 1:
				sprite.SetLayer__0(spx.Front)
			case 2:
				sprite.SetLayer__0(spx.Back)
			case 3:
				sprite.SetLayer__1(spx.Backward, int(y))
			case 4:
				sprite.SetLayer__1(spx.Forward, int(y))
			}
		case 2, 3:
			k := int(x)
			if k < 0 || k >= len(graphicEffects) {
				continue
			}
			if op == 2 {
				target.SetGraphicEffect(graphicEffects[k], y)
			} else {
				target.ChangeGraphicEffect(graphicEffects[k], y)
			}
		case 4:
			target.ClearGraphicEffects()
		case 5:
			target.Play__0(text())
		case 6:
			g.Game.StopAllSounds()
		case 7:
			target.SetVolume(x)
		case 8, 9:
			k := int(x) - 1
			if k < 0 || k >= len(soundEffects) {
				continue
			}
			if op == 8 {
				target.SetSoundEffect(soundEffects[k], y)
			} else {
				target.ChangeSoundEffect(soundEffects[k], y)
			}
		case 10:
			target.ClearSoundEffects()
		case 11, 12:
			setMonitorVisible(target, text(), op == 12)
		case 13:
			if sprite != nil {
				sprite.Say__0(text())
			}
		case 16:
			// A stamp observes effects at the call site, even if a later
			// command in this frame changes the sprite's transparency.
			g.drawPens(drawn, int(x), int(y))
			drawn = int(x)
		case 14, 15:
			// Run in a separate SPX coroutine. Only the requesting task
			// waits for the answer or sound, other scripts keep running.
			value := text()
			g.GuestAsync(func() {
				defer reportRuntimePanic("SPX operation")
				defer g.host.Call("Resume", int(x))
				if op == 15 {
					target.PlayAndWait(value)
					return
				}
				target.Ask(value)
				g.host.Call("ClearAnswer")
				for _, b := range []byte(g.Game.Answer()) {
					g.host.Call("PushAnswer", int(b))
				}
			})
		}
	}
	g.drawPens(drawn, pens, 0)
}

// Guest variables may have no reflected SPX monitor. Isolate that optional
// operation so it cannot discard later sound or dialogue commands.
func setMonitorVisible(target actionTarget, name string, visible bool) {
	defer func() { _ = recover() }()
	if visible {
		target.ShowVar(name)
	} else {
		target.HideVar(name)
	}
}
