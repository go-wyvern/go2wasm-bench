// Loaded only for a correctness replay. Leave the browser's render clock alone.
// Each page runs one engine and one game, so hooks live for just this replay.
window.installFixedReplay = function (input, workClock = 'fixed') {
  if (input.fixedTimestep !== 1 / 60 || !['fixed', 'host', 'virtual'].includes(workClock)) {
    throw Error('Expected 60 Hz SPX replay and a known work clock')
  }
  const names = new Map(), transforms = new Map(), counts = new Map()
  const frames = [], states = []
  const mix = fixedAudioClock(input.fixedTimestep)
  let clock, audio, updates = 0
  const active = tick => tick >= input.firstTick && tick <= input.frames - 2
  const digest = async data => {
    const hash = await crypto.subtle.digest('SHA-256', data)
    return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2,'0')).join('')
  }

  // SPX sets the logical delta in input_session.go. Timers, scripts and
  // tweens advance by one replay tick. A cooperative loop may need to
  // observe elapsed work inside that tick to reach its yield deadline.
  // A virtual work clock lets busy loops reach their deadline without
  // tying the number of script rounds to machine speed. Use the same
  // 100 ns quantum per clock read on both backends. Never turn back time.
  // SPX logic and audio still advance only in advance(), at 60 Hz.
  const epoch = 1700000000000000000n
  const tickTime = () => epoch + BigInt(Math.round(updates * 1e9 * input.fixedTimestep))
  let workTime = epoch
  const now = workClock === 'virtual' ? () => (workTime += 100n) : tickTime
  for (const key of ['instantiate','instantiateStreaming']) {
    const instantiate = WebAssembly[key]
    WebAssembly[key] = async function (module, imports, ...args) {
      const go = imports?.gojs || imports?.go
      const timer = imports?.['go2wasm.clock']
      let memory
      if (timer?.now) {
        if (workClock !== 'host') timer.now = now
        clock = 'go2wasm'
      }
      if (go?.['runtime.nanotime1']) clock = 'ixgo'
      if (workClock !== 'host' && go?.['runtime.nanotime1']) {
        go['runtime.nanotime1'] = sp => new DataView(memory.buffer).setBigInt64((sp>>>0)+8, now(), true)
        go['runtime.walltime'] = sp => {
          const view = new DataView(memory.buffer), t = now()
          view.setBigInt64((sp>>>0)+8, t / 1000000000n, true)
          view.setInt32((sp>>>0)+16, Number(t % 1000000000n), true)
        }
      }
      const result = await instantiate.call(WebAssembly, module, imports, ...args)
      if (go?.['runtime.nanotime1']) memory = (result.instance || result).exports.mem
      return result
    }
  }

  // Object handles vary by engine. Compare sprite type and creation order.
  const api = GdspxFuncs.prototype
  const setName = api.gdspx_sprite_set_type_name
  api.gdspx_sprite_set_type_name = function (lo, hi, type) {
    const key = lo + ':' + hi
    if (!names.has(key)) {
      const count = (counts.get(type) || 0) + 1
      counts.set(type, count)
      names.set(key, type + '#' + count)
    }
    return setName.call(this, lo, hi, type)
  }
  const batch = api.gdspx_sprite_batch_update_transforms
  api.gdspx_sprite_batch_update_transforms = function (buffer) {
    const {data, count} = buffer
    const a = new Float32Array(data.buffer, data.byteOffset, count)
    const end = 2 + a[0] * 9
    for (let i = 2; i < end; i += 9) transforms.set(a[i] + ':0', Array.from(a.subarray(i+1, i+9)))
    for (let i = end; i < a.length; i++) transforms.delete(a[i] + ':0')
    return batch.call(this, buffer)
  }

  function state(tick) {
    if (!active(tick)) return
    const physics = []
    for (const [id, name] of names) {
      const [lo, hi] = id.split(':').map(Number)
      const alive = api.gdspx_sprite_is_sprite_alive(lo, hi)
      physics.push(alive ? [name, true, api.gdspx_sprite_get_position(lo, hi),
        api.gdspx_sprite_get_velocity(lo, hi)] : [name, false])
    }
    const sprites = Array.from(transforms, ([id, values]) => {
      if (!names.has(id)) throw Error('Missing sprite name')
      return [names.get(id), values]
    })
    const byName = (a,b) => a[0].localeCompare(b[0])
    const data = JSON.stringify([sprites.sort(byName), physics.sort(byName)])
    states.push(digest(new TextEncoder().encode(data)).then(hash => [tick,hash]))
  }

  function draw(tick, gl) {
    if (!active(tick)) return
    // Read the finished framebuffer after all synchronous draw calls.
    frames.push(Promise.resolve().then(async () => {
      const pixels = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4)
      const webgl2 = gl.READ_FRAMEBUFFER !== undefined
      const target = webgl2 ? gl.READ_FRAMEBUFFER : gl.FRAMEBUFFER
      const binding = gl.getParameter(webgl2 ? gl.READ_FRAMEBUFFER_BINDING : gl.FRAMEBUFFER_BINDING)
      gl.bindFramebuffer(target, null)
      const read = webgl2 && gl.getParameter(gl.READ_BUFFER)
      const pack = webgl2 && gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING)
      try {
        if (webgl2) {
          gl.readBuffer(gl.BACK)
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
        }
        gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
      } finally {
        if (webgl2) {
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack)
          gl.readBuffer(read)
        }
        gl.bindFramebuffer(target, binding)
      }
      const words = new Uint32Array(pixels.buffer)
      return [tick, await digest(pixels), words.some(v => v !== words[0])]
    }))
  }

  return {
    advance() {
      audio = mix(++updates)
      if (workClock === 'virtual' && workTime < tickTime()) workTime = tickTime()
    }, state, draw,
    async result() {
      return {clock, workClock, audio, updates, frames:await Promise.all(frames), states:await Promise.all(states)}
    }
  }
}

// Godot plays samples via AudioBufferSourceNode. The browser normally fires
// "ended" on device time, which drifts during framebuffer readback. On the
// silent correctness page only, advance those sources on the replay clock.
// Godot still loads and decodes buffers, sets pitch, and handles completion,
// pause, restart and looping. No browser audio hooks are used for FPS.
function fixedAudioClock(step) {
  const active = new Map()
  let now = 0, started = 0, ended = 0
  window.AudioContext = class extends window.AudioContext {
    get currentTime() { return now }
    createBufferSource() {
      const node = super.createBufferSource()
      node.start = (when = 0, offset = 0, duration = Infinity) => {
        const length = node.loop ? Infinity : Math.max(0, node.buffer.duration - offset)
        active.set(node, {time: Math.max(when, now), left: Math.min(length, duration), stop: Infinity})
        started++
      }
      node.stop = (when = 0) => {
        const track = active.get(node)
        if (track) track.stop = when
      }
      return node
    }
  }
  return tick => {
    now = tick * step
    for (const [node, track] of Array.from(active)) {
      if (track.time < now) {
        track.left -= (now - track.time) * node.playbackRate.value
        track.time = now
      }
      if (track.left > 1e-9 && track.stop > now) continue
      active.delete(node)
      ended++
      node.dispatchEvent(new Event('ended'))
    }
    return {started, ended, active: active.size}
  }
}
