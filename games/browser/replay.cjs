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

function inputFor(dir, id) {
  const file = dir && path.join(dir, id, 'input-replay.json')
  const mixed = id === '30746682' && sandWater()
  if (!mixed && !(file && fs.existsSync(file))) return null
  const data = mixed ? mixed.data : fs.readFileSync(file, 'utf8')
  const { format, version, fixedTimestep, frames } = JSON.parse(data)
  if (format !== 'spx-input-replay' || version !== 1 || !(fixedTimestep > 0) ||
      !Array.isArray(frames) || !frames.length || frames.some((f,i) => f.frame !== i)) {
    throw Error('Invalid SPX input replay for ' + id)
  }
  // Key P marks a capture in SPXBench. It alone is not gameplay.
  const first = frames.findIndex(({state}) => state.buttons || state.keysDown?.some(key => key !== 80))
  if (first < 0 || first >= frames.length - 2) return null
  const firstTick = mixed ? mixed.firstWater : first
  return { data, info: {
    kind: mixed ? 'sand-water' : 'recording', sha256: createHash('sha256').update(data).digest('hex'),
    firstTick, frames: frames.length, fixedTimestep
  } }
}

module.exports = { inputFor }
