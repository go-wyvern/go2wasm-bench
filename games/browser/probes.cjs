'use strict'

// Inject before initEngine binds the SPX 4.0.4 web callbacks. Read only the
// existing command streams on both players. Never read pixels during timing.
window.installProbe = function (id) {
  if (typeof GdspxFuncs === 'undefined') return null
  const api = GdspxFuncs.prototype
  let valid = true
  let count = 0

  // Native array storage is reusable. Inspect it synchronously and keep
  // neither the wrapper nor a view into it after the call.
  function observe(name, inspect) {
    const call = api[name]
    api[name] = function (...args) {
      if (valid) {
        try {
          inspect(...args)
        } catch {
          valid = false
        }
      }
      return call.apply(this, args)
    }
  }

  function floats({data, count}) {
    if (data.byteLength !== count * 4) throw Error('Invalid native array')
    return new Float32Array(data.buffer, data.byteOffset, count)
  }

  if (id === '30746682') {
    if (typeof api.gdspx_pen_batch_update_commands !== 'function') return null
    // pen.spx ends every render_frame by drawing the left border from
    // (-200,140) to (-200,-100). ixgo uses one path, go2wasm emits
    // individual line segments. Stroke state can span several batches.
    let x, y, down = false
    observe('gdspx_pen_batch_update_commands', buffer => {
      const a = floats(buffer)
      if (1 + 8 * a[0] !== a.length) throw Error('Invalid pen batch')
      for (let i = 1; i < a.length; i += 8) {
        const op = a[i]
        if (op === 1 || op === 6) { // Move or restore
          const u = a[i+3], v = a[i+4]
          if (op === 1 && down && x === -200 && y === 140 && u === -200 && v === -100) count++
          if (op === 6) down = !!a[i+5]
          x = u
          y = v
        } else if (op === 2 || op === 3) {
          down = op === 2
        }
      }
    })
  } else if (id === '329220332') {
    if (typeof api.gdspx_sprite_set_type_name !== 'function' ||
        typeof api.gdspx_sprite_batch_update_transforms !== 'function') return null
    // Characters.spx settles at x = -150 during the chase. A hit pushes
    // the player left by 10 per tick, then hides it on the results screen.
    let player, thumbnail, y, obscured = false
    observe('gdspx_sprite_set_type_name', (lo, hi, type) => {
      if (lo === player) { player = undefined; y = undefined }
      if (lo === thumbnail) { thumbnail = undefined; obscured = false }
      if (hi === 0 && type === 'Characters') player = lo
      if (hi === 0 && type === 'Thumbnail') thumbnail = lo
    })
    observe('gdspx_sprite_batch_update_transforms', buffer => {
      const a = floats(buffer)
      const end = 2 + a[0] * 9
      if (end + a[1] !== a.length) throw Error('Invalid transform batch')
      for (let i = 2; i < end; i += 9) {
        // Thumbnail.spx can cover a moving player with the title image.
        if (a[i] === thumbnail) obscured = !!a[i+8]
        if (a[i] === player) y = a[i+8] && Math.abs(a[i+1] + 150) < 6 ? a[i+2] : undefined
      }
      for (let i = end; i < a.length; i++) {
        if (a[i] === thumbnail) obscured = false
        if (a[i] === player) y = undefined
      }
    })
    // Count completed lane changes, ignoring intermediate animation steps.
    // The adapted input alternates between y = -100 and y = -22.5.
    return () => {
      if (!valid || obscured || !Number.isFinite(y)) {
        count = 0
        return null
      }
      if (count % 2 === 0 ? y > -35 : y < -85) count++
      return count
    }
  } else if (id === '257') {
    if (typeof api.gdspx_sprite_set_type_name !== 'function' ||
        typeof api.gdspx_sprite_batch_update_transforms !== 'function') return null
    // Game_Numbers.spx moves falling clones by -5. Ignore stationary
    // transforms and first sightings. Count each update with visible
    // downward motion once, even when several clones descend together.
    const numbers = new Map()
    let moved = false
    observe('gdspx_sprite_set_type_name', (lo, hi, type) => {
      if (hi === 0 && type === 'Game_Numbers') numbers.set(lo, null)
      else numbers.delete(lo)
    })
    observe('gdspx_sprite_batch_update_transforms', buffer => {
      const a = floats(buffer)
      const end = 2 + a[0] * 9
      if (end + a[1] !== a.length) throw Error('Invalid transform batch')
      for (let i = 2; i < end; i += 9) {
        const key = a[i], y = a[i+2]
        if (!numbers.has(key)) continue
        const prev = numbers.get(key)
        if (prev !== null && a[i+8] && prev - y === 5) moved = true
        numbers.set(key, a[i+8] ? y : null)
      }
      for (let i = end; i < a.length; i++) numbers.delete(a[i])
    })
    // Sample after every OnEngineUpdate. Further reads remain idempotent.
    return () => {
      if (moved) count++
      moved = false
      return valid ? count : null
    }
  } else {
    return null
  }
  return () => valid ? count : null
}
