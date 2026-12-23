'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')

// A reproducible load for 30746682. Give the splash time to finish,
// place sand, then alternate water and sand across the same area.
function sandWater() {
  const initial = { mouse: { x: 0, y: 0 }, buttons: 0, keysDown: [] }
  const frames = []
  let firstWater, down = false
  function hold(n, x, y, pressed = false) {
    for (let i = 0; i < n; i++) {
      const frame = frames.length
      const state = { mouse: { x: typeof x === 'function' ? x(i) : x, y }, buttons: +pressed, keysDown: [] }
      const tick = { frame, time: frame / 30, state }
      if (pressed !== down) tick.mouseEvents = [{ button: 1, pressed }]
      frames.push(tick)
      down = pressed
    }
  }
  hold(165, 0, 0)
  for (const x of [13, -43, 13, -43]) {
    hold(3, x, -115)
    hold(5, x, -115, true)
    hold(3, x, -115)
    hold(3, -80, 95)
    if (x === -43 && firstWater == null) firstWater = frames.length
    hold(72, i => Math.round(80 * Math.sin(i * Math.PI / 18)), 95, true)
    hold(3, 0, 95)
  }
  return { firstWater, data: JSON.stringify({ format: 'spx-input-replay', version: 1, fixedTimestep: 1 / 30, initial, frames }) }
}

// Preserve signed zero in pointer positions when serializing replay files.
const replayNumber = (_, v) => Object.is(v, -0) ? JSON.rawJSON('-0') : v

// Each change contains a tick, the full input state and that tick's events.
// Keep the recorder's cumulative clock and JSON encoding for stable digests.
function recording({ ticks, initial: start, changes }) {
  const fixedTimestep = 1 / 30
  let [x, y, buttons, keysDown] = start
  const initial = { buttons, keysDown, mouse: { x, y } }
  const frames = []
  let cursor = 0, time = 0
  for (let frame = 0; frame < ticks; frame++, time += fixedTimestep) {
    const tick = { frame }
    if (changes[cursor]?.[0] === frame) {
      let keys, mouse
      [, x, y, buttons, keysDown, keys, mouse] = changes[cursor++]
      if (keys.length) tick.keyEvents = keys.map(([key, down]) => ({ key, pressed: !!down }))
      if (mouse.length) tick.mouseEvents = mouse.map(([button, down]) => ({ button, pressed: !!down }))
    }
    const state = { buttons, keysDown: keysDown.length ? keysDown : null, mouse: { x, y } }
    frames.push({ ...tick, state, time })
  }
  if (cursor !== changes.length) throw Error('Invalid SPX replay tick order')
  return JSON.stringify({ fixedTimestep, format: 'spx-input-replay', frames, initial, version: 1 },
    replayNumber, 2) + '\n'
}

// SPX freezes on the final tick. Double the intervals between playable
// samples, then send the original EOF state and any closing events once.
// Holding the last pointer position avoids moving through intermediate
// controls that were never visited in the original input.
function replay60(source) {
  const frames = []
  for (const tick of source.frames) {
    const frame = frames.length
    frames.push({...tick, frame, time: frame / 60})
    if (tick.frame < source.frames.length - 2) {
      // Key and mouse edges belong only to the original sample.
      frames.push({frame: frame + 1, time: (frame + 1) / 60, state: tick.state})
    }
  }
  return {...source, fixedTimestep: 1 / 60, frames}
}

function inputFor(dir, id, bundled = false, hz = 30) {
  if (hz !== 30 && hz !== 60) throw Error('Expected 30 or 60 Hz for SPX replay')
  const file = dir && path.join(dir, id, 'input-replay.json')
  const local = file && fs.existsSync(file)
  const mixed = !local && id === '30746682' && sandWater()
  const packed = !local && bundled && require('./inputs.json')[id]
  let data
  if (mixed) data = mixed.data
  else if (packed) {
    // Retain the recording in the fixture. Cut playback before a known
    // results screen and hash the exact bytes submitted to SPX.
    const ticks = (packed.lastTick ?? packed.ticks - 2) + 2
    if (!Number.isSafeInteger(ticks) || ticks < 4 || ticks > packed.ticks) throw Error('Invalid replay end for ' + id)
    data = recording({...packed, ticks, changes: packed.changes.filter(c => c[0] < ticks)})
  }
  else if (local) data = fs.readFileSync(file, 'utf8')
  else return null
  let replay = JSON.parse(data)
  const { format, version, fixedTimestep, frames } = replay
  if (format !== 'spx-input-replay' || version !== 1 || !(fixedTimestep > 0) ||
      !Array.isArray(frames) || !frames.length || frames.some((f,i) => f.frame !== i)) {
    throw Error('Invalid SPX input replay for ' + id)
  }
  // Key P marks a capture in SPXBench. It alone is not gameplay.
  let first = frames.findIndex(({state}) => state.buttons || state.keysDown?.some(key => key !== 80))
  // Some recordings steer entirely by moving the pointer. A static cursor
  // and the capture key alone still count as no input.
  if (first < 0 && (local || packed)) {
    const start = frames[0].state.mouse
    first = frames.findIndex(({state}) => state.mouse.x !== start.x || state.mouse.y !== start.y)
  }
  if (first < 0 || first >= frames.length - 2) return null
  const firstTick = mixed ? mixed.firstWater : (packed?.firstTick ?? first)
  const confirmTick = packed?.confirmTick
  if (!Number.isSafeInteger(firstTick) || firstTick < first || firstTick >= frames.length - 2 ||
      (confirmTick != null && (!Number.isSafeInteger(confirmTick) || confirmTick < 1 || confirmTick >= firstTick))) {
    throw Error('Invalid measurement window for ' + id)
  }
  let scale = 1
  if (hz === 60 && fixedTimestep !== 1 / 60) {
    if (fixedTimestep !== 1 / 30) throw Error('Expected a 30 or 60 Hz input for ' + id)
    replay = replay60(replay)
    data = JSON.stringify(replay, replayNumber)
    scale = 2
  }
  const info = {
    kind: mixed ? 'sand-water' : packed?.kind || 'recording',
    sha256: createHash('sha256').update(data).digest('hex'),
    firstTick: firstTick * scale, frames: replay.frames.length, fixedTimestep: replay.fixedTimestep
  }
  if (packed?.description) info.description = packed.description
  if (confirmTick != null) info.confirmTick = confirmTick * scale
  // Work time is a harness option, never part of the SPX input bytes.
  if (packed?.workClock != null && !['host','virtual'].includes(packed.workClock)) {
    throw Error('Unknown replay work clock for ' + id)
  }
  return { data, info, workClock: packed?.workClock ?? 'fixed' }
}

module.exports = { inputFor }
