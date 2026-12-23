'use strict'

const { inputFor } = require('./replay.cjs')
const { chromium } = require('playwright-core')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { once } = require('node:events')
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')

const { parseArgs } = require('node:util')
const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  'fixed-check': { type: 'boolean' },
  'replay-dir': { type: 'string' }, 'guest-dir': { type: 'string' },
  source: { type: 'boolean' }, native: { type: 'boolean' }, hz: { type: 'string' }, pointer: { type: 'boolean' }, idle: { type: 'boolean' }, auto: { type: 'boolean' }, 'capture-dir': {type:'string'}
} })
const [runtime, corpus, output, one] = positionals
const replayDir = values['replay-dir']
if (values.pointer && one !== '30746682') throw Error('Diagnostic options require 30746682')
if ([replayDir, values.idle, values.auto, values.pointer].filter(Boolean).length > 1 ||
    (replayDir && !fs.statSync(replayDir).isDirectory())) {
  throw Error('Use --auto, --replay-dir TESTDATA or --idle')
}
const captureDir = values['capture-dir']
if (captureDir && !replayDir && !values.auto) throw Error('--capture-dir requires --replay-dir or --auto')
const useReplay = !values.idle && !values.pointer
const hz = Number(values.hz || 60)
if (values['fixed-check'] && (!values.auto || hz !== 60 || captureDir || values.source)) {
  throw Error('--fixed-check requires automatic 60 Hz playback')
}
if (![30,60].includes(hz) || (values.hz && !useReplay)) throw Error('--hz requires a 30 or 60 Hz replay')
const guestDir = values['guest-dir']
if (!runtime || !corpus || !output || positionals.length > 4) {
  throw new Error('Usage: node measure.cjs WEB_DIR XBP_DIR REPORT.json [favorite-id] [--guest-dir DIR [--native] | --native --source] [--auto | --replay-dir TESTDATA | --idle | --pointer] [--hz 30|60] [--capture-dir NEW_DIR]')
}
const headless = process.env.SPX_HEADED !== '1'
const chrome = process.env.CHROME_PATH || (process.platform === 'linux' ? '/usr/bin/google-chrome' :
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
const manifest = process.env.SPX_MANIFEST || path.resolve(__dirname, '../../corpus/manifest.csv')
if (!path.isAbsolute(manifest)) throw Error('SPX_MANIFEST must be an absolute path')
const chosen = fs.readFileSync(manifest, 'utf8')
  .trim().split(/\r?\n/).slice(1).map(s => s.split(','))
  .filter(([id, group]) => group === 'favorite' && (!one || one === id)).map(([id]) => id)
if (!chosen.length || (one && chosen.length !== 1) || new Set(chosen).size !== chosen.length || !chosen.every(id => /^\d+$/.test(id))) {
  throw new Error('Expected unique numeric Favorite IDs')
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
function inspect(file) {
  const bytes = fs.readFileSync(file)
  return { sha: sha256(bytes), size: bytes.length }
}

// Verify the complete stock release before preparing the go2wasm runner.
const files = [
  'capture.js', 'engine.apple-touch-icon.png', 'engine.audio.position.worklet.js',
  'engine.audio.worklet.js', 'engine.icon.png', 'engine.js', 'engine.png', 'engine.wasm',
  'engine.worker.js', 'engine.zip', 'fflate.js', 'game.js', 'game.zip', 'go.wasm.exec.js',
  'index.html', 'input-session.js', 'keep.txt', 'lab/index.css', 'lab/index.js',
  'runner.html', 'worker.message.manager.js'
]
const release = Object.fromEntries(files.map(name => [name, inspect(path.join(runtime, name))]))
const digest = sha256(files.map(name => name + '\0' + release[name].sha + '\n').join(''))
if (digest !== 'fbe46441b4ed1e0362aa33b97b3e9dc7ad9bf36f18c6fef7eeda7d2847be9d74') {
  throw new Error('Use an unmodified SPX 4.0.4 release. Only ispx.wasm may change.')
}
const engine = release['engine.wasm']
const ispx = inspect(path.join(runtime, 'ispx.wasm'))
const original = ispx.sha === 'f754641d26c249e465500d67d48cf6b9f66e6bc810fc8b1af2d96d7e9e0a976f'
if (values.source && (guestDir || !values.native)) throw Error('--source requires --native without --guest-dir')
if (!guestDir && !values.source && !original) throw new Error('Expected SPX 4.0.4 ispx.wasm for the ixgo measurement')
if ((guestDir || values.source) && original) throw new Error('Expected a replacement ispx.wasm')
if (values.native) {
  if (!guestDir && !values.source) throw Error('--native requires --guest-dir or --source')
  for (const file of ['javascript.js', 'native.js']) release[file] = inspect(path.join(runtime, file))
}
const host = values.native ? ispx : guestDir && inspect(path.join(guestDir, 'host.wasm'))
// Apply the same game.js filter as Pages once, before starting Chrome.
const gameJS = values.native && execFileSync('python3', [
  path.join(__dirname, '../session.py'), path.join(runtime, 'game.js')
])

// The SPX Web loader accepts a binary game.wasm in the project archive.
// Keep the original XBP and the release on disk unchanged.
function prepare(id) {
  const { unzipSync, zipSync } = require(path.resolve(runtime, 'fflate.js'))
  const data = unzipSync(fs.readFileSync(path.join(corpus, id + '.xbp')))
  if (Object.hasOwn(data, 'game.wasm') || Object.hasOwn(data, 'go2wasm.json')) throw Error('Reserved archive entry')
  const guest = fs.readFileSync(path.join(guestDir, id + '.wasm'))
  if (values.native) data['game.wasm'] = guest
  else {
    // Historical scene-adapter runs used the unmodified JSON-only loader.
    data['go2wasm.json'] = Buffer.from(JSON.stringify({guest: guest.toString('base64')}))
  }
  return { archive: zipSync(data, { level: 0 }), guestBytes: guest.length, guestSHA256: sha256(guest) }
}

const viewport = { width: 480, height: 360 }
const timing = values.pointer ? { protocol: 'wall-clock-pointer-v1' } : useReplay ? { protocol: 'spx-input-replay-v1' } : {}
if (values['fixed-check']) timing.protocol = 'spx-fixed-correctness-v1'
if (values.idle) Object.assign(timing, { warmupMs: 1000, windowMs: 3000 })
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.wasm': 'application/wasm', '.zip': 'application/zip', '.png': 'image/png' }
let selected, prepared
const serve = http.createServer((req, res) => {
  const name = req.url.split('?')[0].slice(1)
  if (req.method !== 'GET' || (name !== 'ispx.wasm' && !Object.hasOwn(release, name)) ||
      req.headers.host !== '127.0.0.1:' + serve.address().port ||
      !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) return res.writeHead(404).end()
  const file = name === 'game.zip' ? path.join(corpus, selected + '.xbp') : path.join(runtime, name)
  const override = name === 'game.js' ? gameJS : name === 'game.zip' && prepared?.archive
  const stat = fs.statSync(file, { throwIfNoEntry: false })
  if (!stat?.isFile()) return res.writeHead(404).end()
  res.writeHead(200, {
    'Content-Type': mime[path.extname(name)], 'Content-Length': override?.length ?? stat.size,
    'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
    'Content-Security-Policy': "connect-src 'self' blob: data:",
    'Cache-Control': 'no-store'
  })
  if (override) return res.end(override)
  const stream = fs.createReadStream(file)
  stream.on('error', () => res.destroy())
  res.on('close', () => stream.destroy())
  stream.pipe(res)
})

// Executed inside the release runner. The source archives and release stay intact on disk.
async function measure({ gameId, warmupMs, windowMs, native, source, replay, capture, pointer, replayTimeout }) {
  const pause = ms => new Promise(r => setTimeout(r, ms))
  const canvas = document.getElementById('game-canvas')
  // Keep normal SPX timing for this separate control. Deliver the same
  // trajectory to the canvas on wall time without a CDP round trip per event.
  const path = pointer && JSON.parse(pointer.data)
  async function playPointer(first, stop) {
    const rect = canvas.getBoundingClientRect()
    const start = performance.now()
    const due = i => start + (i - first) * 1000 * path.fixedTimestep
    let buttons = 0
    for (let i = first; i < stop; i++) {
      const {state: {mouse}, mouseEvents} = path.frames[i]
      const prev = path.frames[i - 1]?.state.mouse
      if (!mouseEvents && prev?.x === mouse.x && prev.y === mouse.y) continue
      if (due(i) > performance.now()) await pause(due(i) - performance.now())
      const emit = type => canvas.dispatchEvent(new MouseEvent(type, {
        view: window, bubbles: true, cancelable: true, buttons, button: 0,
        clientX: rect.x + rect.width * (240 + mouse.x) / 480,
        clientY: rect.y + rect.height * (180 - mouse.y) / 360
      }))
      emit('mousemove')
      for (const e of mouseEvents || []) {
        buttons = +e.pressed
        emit(e.pressed ? 'mousedown' : 'mouseup')
      }
    }
    await pause(Math.max(0, due(stop) - performance.now()))
  }
  let confirmation
  let failure
  let phase = 'engine_error'
  const fail = status => { failure ||= status }
  window.onGameError(message => {
    // SPX_TRACE forwards the page console for local failure diagnosis.
    console.error('SPX game error', String(message))
    fail('game_error')
  })
  window.onGameExit(() => fail('game_exit'))
  window.onEngineCrash(() => fail('engine_crash'))
  window.addEventListener('godot-wasm-crash', () => fail('engine_crash'))
  document.addEventListener('visibilitychange', () => { if (document.hidden) fail('hidden') })
  canvas.addEventListener('webglcontextlost', () => fail('context_lost'))
  try {
    const probe = window.installProbe?.(gameId)
    const fixed = window.installFixedReplay?.(replay.info, replay.workClock)
    const chase = gameId === '329220332' && replay?.info.kind === 'adapted'
    await initEngine()
    await pause(350)
    phase = 'archive_error'
    const archive = await (await fetch('/game.zip')).arrayBuffer()
    const contents = fflate.unzipSync(new Uint8Array(archive))
    const files = Object.create(null)
    for (const [name, data] of Object.entries(contents)) {
      if (!name.endsWith('/')) files[name] = { lastModified: Date.now(), content: data.buffer }
    }
    const { maxFPS } = JSON.parse(new TextDecoder().decode(contents['assets/index.json']))
    if (maxFPS !== 90) return { status: 'invalid_fps_setting' }
    phase = 'build_error'
    if (native) {
      // Verify the actual bytes delivered to the stock build entry point
      // before timing playback. Direct source builds run inside ispx.wasm.
      const name = source ? 'main.spx' : 'game.wasm'
      const expected = contents[name]
      const build = window.ispx_build
      let built = false
      window.ispx_build = project => {
        const input = project[name]
        if (!input || (source && project['game.wasm']) || input.length !== expected?.length ||
            !input.every((byte, i) => byte === expected[i])) throw Error('Unexpected SPX build input')
        const result = build(project)
        built = result == null
        return result
      }
      try {
        await initGame(files)
      } finally {
        window.ispx_build = build
      }
      if (!built) return { status: 'build_error' }
    } else {
      await initGame(files)
    }
    const options = replay ? {input:{mode:'replay', data:replay.data, captureKey:null}} : undefined
    if (!fixed) {
      phase = 'start_error'
      await startGame(options)
      phase = 'runtime_error'
    }

    // Only sample at the two accepted draw boundaries. This includes all
    // Go work between draws and excludes warm-up and the final frozen frame.
    let heapStart, heapEnd, readHeap
    const memory = gameRunner.logicWasmInstance?.exports?.memory
    if (replay && native && memory) {
      const {readHeapStats} = await import(new URL('/javascript.js', location.href).href)
      // Older native hosts have allocation counters but no pause clock.
      readHeap = readHeapStats ? () => readHeapStats(memory) : () => {
        const data = new DataView(memory.buffer)
        return { totalAlloc: data.getBigUint64(148, true), mallocs: data.getBigUint64(156, true),
          collections: data.getUint32(72, true) }
      }
    }
    let dispatch = window.gdspx_dispatch
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl')
    if (!gl) return { status: failure || 'no_meter' }

    let updates = 0, lastDrawn = 0, frames = 0
    const draws = []
    const debug = gl.getExtension('WEBGL_debug_renderer_info')
    const renderer = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)
    const buffer = [gl.drawingBufferWidth, gl.drawingBufferHeight]
    if (buffer[0] !== 480 || buffer[1] !== 360) return { status: 'unexpected_buffer' }
    const updatesMs = []
    // Record completion on the SPX side independently of WebGL. One logic
    // step may have several render passes, no output, or a suspended script.
    const logicIntervals = []
    let lastUpdate, lastLogicTick, probeStart, probeEnd
    const progress = {}
    let pendingMs = 0
    // Synchronous readback affects timing. This diagnostic path deliberately
    // returns no FPS sample and never runs during normal measurements.
    const shots = []
    let targets
    if (capture) {
      const last = replay.info.frames - 2
      const ticks = JSON.parse(replay.data).frames
        .filter(f => f.frame <= last && f.keyEvents?.some(k => k.pressed && k.key === 80))
        .map(f => f.frame)
      targets = new Set([replay.info.firstTick, last, ...ticks.slice(0, 30)])
    }
    let tick, firstDraw, lastTick, startUpdates, endUpdates
    function recordUpdate(event, ...args) {
      const start = event === 'OnEngineUpdate' ? performance.now() : 0
      if (fixed && event === 'OnEngineUpdate') fixed.advance()
      const result = dispatch.call(this, event, ...args)
      if (event === 'OnEngineUpdate') {
        const now = performance.now()
        pendingMs += now - start
        updates++
        if (replay) {
          const activity = probe?.()
          tick = gameRunner.getInputSessionStatus().currentTick
          fixed?.state(tick)
          if (tick >= replay.info.firstTick && tick <= replay.info.frames - 2) {
            if (chase && activity == null) fail('inactive_chase')
            if (lastLogicTick == null) {
              if (tick !== replay.info.firstTick) fail('missing_first_update')
              probeStart = activity
            } else {
              if (tick !== lastLogicTick + 1) fail('nonsequential_update')
              logicIntervals.push(now - lastUpdate)
            }
            if (tick === replay.info.frames - 2) probeEnd = activity
            lastUpdate = now
            lastLogicTick = tick
          }
          // Native SPX prompts consume browser keyboard events outside the
          // input replay. Only allow the designated Enter during setup.
          if (replay.info.confirmTick != null && tick === replay.info.confirmTick && !confirmation) {
            confirmation = window.confirmPrompt().catch(() => fail('prompt_error'))
          }
        }
      }
      return result
    }
    // Count at most one default-framebuffer submission per completed SPX update.
    // Ignore render-to-texture passes, repeated draws and idle browser refreshes.
    let output = gl.getParameter(gl.FRAMEBUFFER_BINDING) === null
    const bind = gl.bindFramebuffer
    gl.bindFramebuffer = function (target, fb) {
      const result = bind.call(this, target, fb)
      if (target !== this.READ_FRAMEBUFFER) output = fb == null
      return result
    }
    for (const method of ['drawArrays', 'drawElements', 'drawElementsInstanced', 'drawArraysInstanced', 'blitFramebuffer']) {
      const draw = gl[method]
      if (!draw) continue
      gl[method] = function (...args) {
        const result = draw.apply(this, args)
        if (output && updates > lastDrawn) {
          lastDrawn = updates
          fixed?.draw(tick, gl)
          const cost = pendingMs
          pendingMs = 0
          if (targets?.has(tick)) shots.push([tick, canvas.toDataURL('image/png')])
          if (replay) {
            // EOF freezes the scene. Stop on the penultimate SPX input tick.
            if (tick == null || tick < replay.info.firstTick || tick > replay.info.frames - 2) return result
            if (!draws.length) {
              heapStart = readHeap?.()
              firstDraw = tick
              startUpdates = updates
            }
            if (tick === replay.info.frames - 2) heapEnd = readHeap?.()
            lastTick = tick
            endUpdates = updates
          }
          frames++
          draws.push(performance.now())
          updatesMs.push(cost)
        }
        return result
      }
    }
    if (fixed) {
      // Include the very first update even if it occurs inside startGame.
      Object.defineProperty(window, 'gdspx_dispatch', { configurable: true,
        get: () => typeof dispatch === 'function' ? recordUpdate : dispatch,
        set: fn => { dispatch = fn }
      })
      phase = 'start_error'
      await startGame(options)
      phase = 'runtime_error'
    } else {
      window.gdspx_dispatch = recordUpdate
    }
    const lifecycle = gameRunner.gameLifecycle
    if (!lifecycle || typeof dispatch !== 'function') return { status: failure || 'no_meter' }
    let before, elapsedMs
    if (replay) {
      phase = 'replay_error'
      const done = await gameRunner.waitInputSessionCompleted({timeoutMs:replayTimeout})
      if (replay.info.confirmTick != null) {
        if (!confirmation) return { status: 'prompt_error' }
        await confirmation
      }
      const count = replay.info.frames
      if (done.phase !== 'completed' || !done.exhausted || !done.completed ||
          done.nextFrame !== count || done.currentTick !== count - 1 || done.frameCount !== count) {
        return { status: 'incomplete_replay' }
      }
      // A paused game can still receive display refreshes after EOF.
      // Use only real intervals between the first and last in-range draws.
      if (lastLogicTick !== count - 2 || logicIntervals.length !== lastLogicTick - replay.info.firstTick ||
          logicIntervals.some(dt => !(dt > 0))) return { status: 'incomplete_updates' }
      const logicElapsedMs = logicIntervals.reduce((sum, dt) => sum + dt, 0)
      const logicHz = logicIntervals.length * 1000 / logicElapsedMs
      Object.assign(progress, { logicIntervals, logicElapsedMs, logicHz, simulationSpeed: logicHz * replay.info.fixedTimestep })
      if (chase && (probeStart !== 0 || probeEnd !== 4)) return { status: 'inactive_chase' }
      if (gameId === '257' || gameId === '30746682') {
        if (probeStart == null || probeEnd == null) return { status: 'invalid_probe' }
        progress.activityCount = probeEnd - probeStart
      }
      if (draws.length < 3 || firstDraw !== replay.info.firstTick || lastTick !== count - 2) {
        return { status: 'incomplete_draws', firstDraw, lastTick, frames }
      }
      before = startUpdates
      updates = endUpdates
      elapsedMs = draws.at(-1) - draws[0]
      frames--
    } else {
      const deadline = performance.now() + 5000
      while (!failure && !frames && performance.now() < deadline) await pause(30)
      if (failure || !frames) return { status: failure || 'no_frames' }
      if (pointer) await playPointer(0, pointer.info.firstTick)
      else await pause(warmupMs)
      if (failure) return { status: failure }
      // Count every distinct submission completed inside the window.
      // Keep lastDrawn across the boundary. An update just before the
      // start can reach the framebuffer just after it.
      frames = 0
      draws.length = updatesMs.length = 0
      before = updates
      const start = performance.now()
      if (pointer) await playPointer(pointer.info.firstTick, path.frames.length - 1)
      else await pause(windowMs)
      elapsedMs = performance.now() - start
    }
    if (failure) return { status: failure }
    if (lifecycle.completed || gameRunner.gameLifecycle !== lifecycle) return { status: 'game_exit' }
    if (document.hidden || !canvas.getClientRects().length || gl.isContextLost()) return { status: 'hidden' }
    if (!frames || updates <= before) return { status: 'no_frames' }
    if (fixed) return {status:'ok', firstDraw, lastTick, fixed:await fixed.result()}
    const intervals = draws.slice(1).map((t,i) => t - draws[i])
    if (!intervals.length || intervals.some(dt => !(dt > 0))) return { status: 'invalid_intervals' }
    const p90 = values => values.sort((a,b) => a-b)[Math.ceil(values.length * 0.9)-1]
    const p90Fps = p90(intervals.map(dt => 1000 / dt))
    const frameTimeP90Ms = p90(intervals.slice())
    if (capture) return {status:'ok', firstDraw, lastTick, shots}
    if (heapStart && heapEnd) {
      progress.allocBytesPerFrame = Number(heapEnd.totalAlloc - heapStart.totalAlloc) / frames
      progress.allocsPerFrame = Number(heapEnd.mallocs - heapStart.mallocs) / frames
      progress.gcCycles = (heapEnd.collections - heapStart.collections) >>> 0
      if (heapEnd.timed !== undefined && heapEnd.timed - heapStart.timed === progress.gcCycles) {
        progress.gcMs = heapEnd.pauseMs - heapStart.pauseMs
        progress.gcMsPerFrame = progress.gcMs / frames
      }
    }
    if (replay) updatesMs.shift() // first draw is time zero
    return { status: 'ok', renderer, buffer, updatesMs, frames, elapsedMs, fps: frames * 1000 / elapsedMs, updates: updates - before, maxFPS,
      p90Fps, frameTimeP90Ms, intervalCount: intervals.length, intervals,
      ...(replay ? {firstDraw, lastTick, ...progress} : {}) }
  } catch (e) {
    console.error(phase, String(e))
    return { status: failure || phase }
  }
}

// Post-window compositor check. PNG data lives only in memory.
async function visible(page, mixed) {
  const image = await page.screenshot({ type: 'png' })
  return page.evaluate(async ({base64, mixed}) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), ch => ch.charCodeAt(0))], { type: 'image/png' }))
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const ctx = canvas.getContext('2d')
    ctx.drawImage(bitmap, 0, 0)
    if (bitmap.width !== 480 || bitmap.height !== 360) return false
    // Exclude the material buttons, logo and border from the sand/water check.
    if (mixed) {
      const rgba = ctx.getImageData(52, 52, 376, 218).data
      let sand = 0, water = 0
      for (let i = 0; i < rgba.length; i += 4) {
        const r = rgba[i], g = rgba[i+1], b = rgba[i+2]
        if (r > 220 && g > 220 && b < 180) sand++
        if (r < 45 && g < 45 && b > 220) water++
      }
      return sand > 100 && water > 100 && {sand, water}
    }
    const pixels = new Uint32Array(ctx.getImageData(0, 0, bitmap.width, bitmap.height).data.buffer)
    return pixels.some(value => value !== pixels[0])
  }, {base64:image.toString('base64'), mixed})
}

async function sample(browser, origin, replay) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, serviceWorkers: 'block', acceptDownloads: false })
  let timeout
  try {
    await ctx.route('**/*', r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort())
    const page = await ctx.newPage()
    const replayTimeout = Math.max(180000, Math.min(540000, (replay?.info.frames ?? 0) * 350))
    if (replay?.info.confirmTick != null) {
      await page.exposeFunction('confirmPrompt', () => page.keyboard.press('Enter', {delay:70}))
    }
    if (process.env.SPX_TRACE) {
      page.on('console', msg=>console.error(msg.text().slice(0,500)))
      page.on('pageerror', e=>console.error(e))
    }
    let error
    page.on('pageerror', () => { error = 'runtime_error' })
    page.on('crash', () => { error = 'page_crash' })
    async function launch() {
      await page.goto(origin + '/runner.html')
      if (values.native) await page.addScriptTag({ url: origin + '/native.js' })
      await page.addScriptTag({ url: origin + '/fflate.js' })
      if (values['fixed-check']) await page.addScriptTag({ path: path.join(__dirname, 'fixed-replay.js') })
      if (replay && ['30746682', '257', '329220332'].includes(selected)) {
        await page.addScriptTag({ path: path.join(__dirname, 'probes.cjs') })
      }
      const result = await page.evaluate(measure, { gameId: selected, ...timing, pointer: values.pointer ? inputFor(null, '30746682', false, 60) : null, replayTimeout, native: values.native, source: values.source, replay, capture: !!captureDir })
      if (result.shots) {
        result.ticks = []
        for (const [tick,url] of result.shots) {
          if (!Number.isSafeInteger(tick) || !url.startsWith('data:image/png;base64,')) throw Error('Invalid checkpoint')
          const file = path.join(captureDir, selected + '-' + tick + '.png')
          fs.writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'), {flag:'wx'})
          result.ticks.push(tick)
        }
        delete result.shots
      }
      if (process.env.SPX_TRACE) {
        console.error(result)
        await page.screenshot({path:process.env.SPX_TRACE})
      }
      if (result.status !== 'ok') return result
      // A fade to black during startup can produce one uniform screenshot.
      for (let attempt = 0; attempt < 4; attempt++) {
        if (attempt) await page.waitForTimeout(500)
        if (error) return { status: error }
        const mixed = values.pointer || replay?.info.kind === 'sand-water'
        const evidence = await visible(page, mixed)
        if (evidence) {
          // The compositor readback is outside the FPS window. Its area is
          // a visual check, not a count of particles or simulation steps.
          if (mixed) result.materialPixels = evidence
          const running = await page.evaluate(() => gameRunner.gameLifecycle?.completed === false)
          return error || !running ? { status: error || 'game_exit' } : result
        }
      }
      return { status: values.pointer || replay?.info.kind === 'sand-water' ? 'missing_materials' : 'blank_canvas' }
    }
    return await Promise.race([
      launch().catch(() => ({ status: error || 'runner_error' })),
      new Promise(resolve => { timeout = setTimeout(() => resolve({ status: error || 'timeout' }), replay || values.pointer ? replayTimeout + 25000 : 25000) })
    ])
  } finally {
    clearTimeout(timeout)
    await ctx.close()
  }
}

async function run() {
  if (captureDir) fs.mkdirSync(captureDir)
  serve.listen(0, '127.0.0.1')
  await once(serve, 'listening')
  const origin = 'http://127.0.0.1:' + serve.address().port
  const browser = await chromium.launch({
    executablePath: chrome, headless, chromiumSandbox: true,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      ...(process.platform === 'linux' && process.env.SPX_LOCAL_CHROME !== '1' ? ['--use-angle=swiftshader'] : [])]
  })
  try {
    const report = {
      spx: 'v4.0.4', ...(captureDir ? {diagnostic:'screenshots'} : {}),
      ...(values.pointer ? {diagnostic:'pointer'} : {}),
      ...(values.source ? {build:'source'} : {}),
      ...(original ? { ixgo: 'v1.2.6', go: 'go1.26.5', target: 'js/wasm' }
        : { player: values.native ? 'native' : 'replacement', hostBytes: host.size, hostSHA256: host.sha }),
      ispxBytes: ispx.size, ispxSHA256: ispx.sha, engineBytes: engine.size, engineSHA256: engine.sha,
      gameJSSHA256: gameJS ? sha256(gameJS) : release['game.js'].sha,
      ...(values.native ? {nativeSHA256:release['native.js'].sha, javascriptSHA256:release['javascript.js'].sha} : {}),
      chrome: browser.version(), platform: process.platform, headless,
      viewport, ...timing, measuredAt: new Date().toISOString(), games: []
    }
    for (const id of chosen) {
      selected = id
      let row = { id }
      if (values.source) {
        // Serve exactly the bytes checked here. A bundled module would
        // take priority over source and invalidate the diagnostic.
        const archive = fs.readFileSync(path.join(corpus,id+'.xbp'))
        const {unzipSync} = require(path.resolve(runtime,'fflate.js'))
        const files = unzipSync(archive, {filter: ({name}) => !name.includes('/')})
        if (!files['main.spx'] || files['go2wasm.json'] || files['game.wasm'] || files['host.wasm']) {
          throw Error('Expected source-only XBP for '+id)
        }
        prepared = {archive}
        row.archiveSHA256 = sha256(archive)
      } else if (guestDir) {
        const exists = fs.existsSync(path.join(guestDir, id + '.wasm'))
        if (!exists) row.status = 'guest_missing'
        else {
          try {
            prepared = prepare(id)
            row.guestBytes = prepared.guestBytes
            row.guestSHA256 = prepared.guestSHA256
          } catch {
            row.status = 'archive_error'
          }
        }
      }
      const replay = useReplay ? inputFor(replayDir, id, values.auto, hz) : null
      if (replay) row.input = replay.info
      if (values.pointer) row.pathSHA256 = inputFor(null, id, false, 60).info.sha256
      if (values.auto && !replay) throw Error('Missing gameplay input for ' + id)
      if (useReplay && !replay) row.status = 'no_replay'
      if (!row.status) Object.assign(row, await sample(browser, origin, replay))
      prepared = undefined
      report.games.push(row)
      fs.writeFileSync(output + '.tmp', JSON.stringify(report, null, 2) + '\n')
      fs.renameSync(output + '.tmp', output)
      console.log(report.games.length, id, row.status, row.fps?.toFixed(2) || '-')
    }
  } finally {
    await browser.close()
  }
}

run().catch(err => { console.error(err.message); process.exitCode = 1 }).finally(() => serve.close())
