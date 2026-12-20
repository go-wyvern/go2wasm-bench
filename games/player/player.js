import { monitorFrames } from './fps.js'

const $ = id => document.getElementById(id)
const params = new URLSearchParams(location.search)
const embedded = window.parent !== window && params.get('embed') === '1'
if (embedded) {
  document.querySelector('header').hidden = true
  $('comparison').hidden = true
  document.body.classList.add('embedded')
}

function syncDemo() {
  if (!embedded || !game || document.fullscreenElement) return
  window.parent.postMessage({
    type:'spx-player', game:game.id, live, height:Math.ceil(document.body.getBoundingClientRect().height)
  }, location.origin)
}

const zh = (params.get('lang') || navigator.language).startsWith('zh')
const t = (en, cn) => zh ? cn : en
const lang = t('en', 'zh')
const docs = '/go2wasm/' + t('', 'zh-CN/')
document.documentElement.lang = t('en', 'zh-CN')
if (zh) for (const el of document.querySelectorAll('[data-zh]')) el.textContent = el.dataset.zh

function label(el, text) {
  el.title = text
  el.setAttribute('aria-label', text)
}
function button(id, text, icon) {
  const el = $(id)
  label(el, text)
  el.querySelector('use').setAttribute('href', '#' + icon)
  const span = el.querySelector('span')
  if (span) span.textContent = text
}
function duration(ms) {
  if (ms == null) return '—'
  return ms < 1000 ? ms.toFixed(2)+' ms' : (ms / 1000).toFixed(2)+' s'
}
function size(id, bytes) {
  $(id).textContent = bytes >= 1048576 ? (bytes / 1048576).toFixed(2)+' MiB' : (bytes / 1024).toFixed(2)+' KiB'
  $(id).title = bytes.toLocaleString(document.documentElement.lang)+' B'
}

const status = {
  idle: t('Ready', '准备就绪'), loading: t('Loading', '正在加载'), playing: t('Running', '运行中'),
  paused: t('Paused', '已暂停'), stopped: t('Stopped', '已停止'), error: t('Error', '运行失败')
}
let game, session, live, comparison, engineBytes
function display(state, message = '') {
  $('player').dataset.state = state
  $('status').textContent = status[state]
  $('message').textContent = message
  const paused = state === 'paused'
  const active = state === 'playing' || paused
  const busy = state === 'loading'
  $('compareHere').disabled = !game || busy || active
  if (!comparison) $('compareProgress').textContent = busy || active ?
    t('Stop the game before measuring.', '停止游戏后可在此浏览器中复测。') : ''
  $('pauseGameBtn').disabled = !active
  $('restartGameBtn').disabled = !active
  $('stopGameBtn').disabled = !active && !busy
  $('startGameBtn').disabled = busy || state === 'playing' || !game || !!comparison
  button('pauseGameBtn', paused ? t('Resume','继续') : t('Pause','暂停'), paused ? 'play' : 'pause')
  button('startGameBtn', paused ? t('Resume','继续游戏') : busy ? status.loading :
    state === 'error' ? t('Retry','重试') :
    live ? t('Compile & play','编译并运行') : t('Start','开始游戏'), 'play')
}

// Use the same monotonic clock for draw times, active play time and the
// click-to-first-frame measurement. Each sample spans one visible second.
function createMeter() {
  const samples = []
  let started = null, elapsed = 0, count = 0, recent = 0, updates = 0, timer
  function update() {
    const now = performance.now()
    const seconds = (now - started) / 1000
    const rate = recent / seconds
    count += recent
    elapsed += seconds
    started = now
    $('ups').textContent = (updates / seconds).toFixed(1)
    recent = updates = 0
    $('avg').textContent = (count / elapsed).toFixed(1)+' FPS'
    $('fps').textContent = rate.toFixed(1)
    samples.push(rate)
    if (samples.length > 30) samples.shift()
    const line = samples.map((value, i) => (i ? 'L' : 'M')+((30 - samples.length + i)*10)+' '+(64 - Math.min(value,90)*2/3)).join(' ')
    const end = 'H300'
    $('line').setAttribute('d', line + end)
    $('area').setAttribute('d', line + end + 'V66H'+(30 - samples.length)*10+'Z')
  }
  function suspend() {
    clearInterval(timer)
    // Include the final partial second in the session mean.
    if (started != null) {
      elapsed += (performance.now() - started) / 1000
      count += recent
      if (elapsed > 0 && count) $('avg').textContent = (count / elapsed).toFixed(1)+' FPS'
    }
    started = null
    recent = updates = 0
    $('ups').textContent = $('fps').textContent = '—'
  }
  function resume() {
    if (document.hidden || started != null) return
    started = performance.now()
    timer = setInterval(update, 1000)
  }
  return {
    suspend, resume,
    draw() { if (started != null) recent++ },
    step() { if (started != null) updates++ }
  }
}

function clearStats() {
  $('ups').textContent = $('fps').textContent = $('avg').textContent = $('startup').textContent = '—'
  for (const id of ['area','line']) $(id).removeAttribute('d')
  if (live) {
    for (const id of ['guestSize','xgoTime','sceneTime','compileTime','goTotal']) $(id).textContent = '—'
    $('guestSize').removeAttribute('title')
    showTarget()
  }
}

function showTarget(ms) {
  const method = $('method')
  const goal = t('After setup ≤ 200 ms', '依赖就绪后 ≤ 200 ms')
  method.removeAttribute('data-met')
  if (ms == null) {
    method.textContent = goal
    return
  }
  method.dataset.met = String(ms <= 200)
  method.textContent = goal + ' · ' + (ms <= 200 ? t('Met','达标') : t('Over','未达标'))
}

function linked(ok) {
  $('linked').toggleAttribute('data-ok', ok)
  $('linked').textContent = ok ? t('✓ Shared memory and table verified','✓ 已验证共享内存和函数表') :
    t('Measured from Start to the first game frame.','从点击开始到画面首次绘制。')
}
function dispose() {
  if (!session) return
  const old = session
  session = null
  clearTimeout(old.timeout)
  old.meter.suspend()
  old.unwatch?.()
  old.controller.abort()
  // The iframe owns the engine, its audio context, the host and the guest.
  // Detach the entire context, including any still-pending initialization.
  old.frame.remove()
  linked(false)
}
function stop() {
  dispose()
  display('stopped')
}
function fail(run, error) {
  if (run !== session) return
  console.error(error)
  dispose()
  display('error', error?.message?.slice(0,180) || t('Unable to run this game. Try again or open Debug tools.', '运行失败，请重试或打开调试工具。'))
}

async function responseFor(path, signal) {
  const response = await fetch(path, {signal})
  if (!response.ok) throw Error(path + ' HTTP ' + response.status)
  return response
}
async function download(path, signal, text = false) {
  const response = await responseFor(path, signal)
  return text ? response.text() : response.arrayBuffer()
}

// Count decoded bytes while passing each chunk on to the consumer. In
// particular, SPX can keep using instantiateStreaming for ispx.wasm.
function downloads(id, total, signal) {
  const bar = $(id+'Progress'), label = $(id+'Percent')
  let bytes = 0, previous
  function show(value) {
    if (signal.aborted || value === previous) return
    previous = value
    if (value == null) {
      bar.removeAttribute('value')
      label.textContent = '—'
    } else {
      bar.value = value
      label.textContent = value+'%'
    }
  }
  const streaming = total > 0 && typeof TransformStream !== 'undefined'
  show(streaming ? 0 : null)
  async function fetchAsset(path) {
    const response = await responseFor(path, signal)
    if (!streaming || !response.body) return response
    const body = response.body.pipeThrough(new TransformStream({
      transform(chunk, controller) {
        bytes += chunk.byteLength
        show(Math.min(100, Math.floor(bytes * 100 / total)))
        controller.enqueue(chunk)
      }
    }))
    return new Response(body, response)
  }
  return {fetchAsset, finish: () => show(100)}
}

// Selecting live mode starts the compiler without a project. Only the fixed
// packages are built at this point. Hand this Worker to exactly one run.
let prepared
function prepareCompiler() {
  $('readyTime').textContent = $('depsTime').textContent = '—'
  const worker = new Worker('compiler.worker.js')
  const job = {worker}
  job.done = new Promise((resolve, reject) => {
    worker.onerror = event => reject(Error(event.message || 'Compiler Worker failed'))
    worker.onmessage = ({data}) => {
      if (data.error) return reject(Error(data.error))
      if (data.guest) return resolve(data.guest.buffer)
      const {step, ms} = data
      if (step === 'ready') {
        $('readyTime').textContent = duration(ms)
      } else if (step === 'deps') {
        job.deps = ms
        $('depsTime').textContent = duration(ms)
      } else if (step === 'xgo') {
        $('xgoTime').textContent = duration(ms)
        $('message').textContent = t('Preparing the scene…','正在准备场景…')
      } else if (step === 'scene') {
        $('sceneTime').textContent = duration(ms)
        $('message').textContent = 'Go → Wasm…'
      } else if (step === 'wasm') {
        $('compileTime').textContent = duration(ms)
        $('goTotal').textContent = duration(job.deps + ms)
        showTarget(ms)
      }
    }
    job.cancel = () => {
      worker.onmessage = worker.onerror = null
      worker.terminate()
      reject(new DOMException('Build canceled', 'AbortError'))
    }
  })
  // A failed preload may settle before the user clicks Start.
  job.done.catch(() => {})
  return job
}

async function loadProject(path, run) {
  const {signal} = run.controller
  const compiler = live ? prepared || prepareCompiler() : null
  prepared = null
  if (compiler) signal.addEventListener('abort', compiler.cancel, {once:true})
  try {
    return await assembleProject(path, signal, compiler, run.assets)
  } finally {
    if (compiler) {
      signal.removeEventListener('abort', compiler.cancel)
      compiler.cancel()
    }
  }
}

async function assembleProject(path, signal, compiler, assets) {
  const [raw, input] = await Promise.all([
    assets.fetchAsset(path).then(r => r.arrayBuffer()),
    assets.fetchAsset('games/'+game.id+(compiler ? '.json' : '.wasm')).then(r => compiler ? r.text() : r.arrayBuffer())
  ])
  signal.throwIfAborted()
  assets.finish()
  const contents = fflate.unzipSync(new Uint8Array(raw))
  if (!contents['assets/index.json']) throw Error('Missing SPX scene')
  let guest = input
  if (compiler) {
    $('message').textContent = t('Compiling XGo → Go in a Web Worker…','正在 Web Worker 中编译 XGo → Go…')
    const indexes = Object.fromEntries(Object.entries(contents).filter(([name]) => name.endsWith('/index.json')))
    compiler.worker.postMessage({scripts: input, indexes})
    guest = await compiler.done
  }
  signal.throwIfAborted()
  size('guestSize', guest.byteLength)
  const files = Object.create(null)
  const modified = Date.now()
  for (const [name, data] of Object.entries(contents)) {
    if (name.startsWith('assets/') && !name.endsWith('/')) files[name] = {lastModified: modified, content: data.buffer}
  }
  files['game.wasm'] = {lastModified: modified, content: guest}
  return files
}
async function initialize(run, path) {
  const frame = run.frame
  frame.title = 'SPX · '+game.id
  frame.allow = 'autoplay'
  const ready = new Promise((resolve, reject) => {
    frame.onload = resolve
    frame.onerror = () => reject(Error('Could not load SPX runner'))
  })
  frame.src = 'runner.html'
  $('screen').append(frame)
  await ready
  if (session !== run) return
  const win = frame.contentWindow
  win.onGameError(error => fail(run, error))
  win.onEngineCrash(error => fail(run, error))
  win.onGameExit(code => {
    if (session === run) code ? fail(run, Error('Game exit ' + code)) : stop()
  })
  win.document.getElementById('game-canvas').addEventListener('webglcontextlost', () => fail(run, Error('Lost WebGL context')))
  win.addEventListener('onProgress', () => {
    if (session === run) $('message').textContent = t('Starting SPX…','正在启动 SPX…')
  }, {once:true})
  await win.initEngine({
    'engine.zip':'engine.zip','engine.wasm':'engine.wasm','ispx.wasm':'ispx.wasm','game.zip':path
  }, {fetchAsset:run.spx.fetchAsset})
  run.spx.finish()
  return win
}

async function launch() {
  if (!game) return
  dispose()
  clearStats()
  const path = 'games/'+game.id+'.zip'
  const run = session = {
    frame: document.createElement('iframe'), started: performance.now(), controller: new AbortController(),
    meter: createMeter(), paused: false, first: true
  }
  const {signal} = run.controller
  run.assets = downloads('game', game.assetBytes + (live ? game.scriptBytes : game.wasmBytes), signal)
  run.spx = downloads('spx', engineBytes, signal)
  display('loading', live ? t('Loading scripts and assets…','正在加载源码和资源…') :
    t('Loading SPX and the game package…','正在加载 SPX 和游戏包…'))
  run.timeout = setTimeout(() => fail(run, Error('Player startup timed out')), 180000)
  try {
    // Keep engine startup out of the live build measurements. Precompiled
    // runs can download the module and initialize the engine concurrently.
    const [engine, files] = await Promise.all([live ? null : initialize(run,path), loadProject(path,run)])
    if (session !== run) return
    if (live) $('message').textContent = t('Loading SPX…','正在加载 SPX…')
    const win = engine ?? await initialize(run,path)
    if (session !== run) return
    $('message').textContent = t('Connecting host and guest…', '正在连接宿主和游戏模块…')
    await win.initGame(files)
    if (session !== run) return
    // buildGuest verifies both imports before setting the guest counter.
    if (win.ispx_guest_updates !== 0 || win.ispx_guest_error) throw Error('Guest initialization failed')
    linked(true)
    $('message').textContent = t('Waiting for the first frame…','正在等待首帧…')
    // SPX replaces gdspx_dispatch during startGame. Hook the installed
    // dispatcher, not the temporary function used during loading.
    await win.startGame()
    if (session !== run) return
    run.unwatch = monitorFrames(win, time => {
      if (session !== run || run.paused) return
      if (run.first) {
        run.first = false
        clearTimeout(run.timeout)
        $('startup').textContent = duration(time - run.started)
        display('playing')
        run.meter.resume()
      } else {
        run.meter.draw()
      }
    }, () => {
      if (session === run && !run.paused) run.meter.step()
    })
  } catch (error) {
    fail(run,error)
  }
}

function pause() {
  const run = session
  if (!run || run.first) return
  const win = run.frame.contentWindow
  if (run.paused) {
    win.resumeGame()
    run.paused = false
    display('playing')
    run.meter.resume()
    win.document.getElementById('game-canvas').focus()
  } else {
    run.paused = true
    win.pauseGame()
    run.meter.suspend()
    display('paused')
  }
}

$('startGameBtn').onclick = () => session?.paused ? pause() : launch()
$('restartGameBtn').onclick = launch
$('stopGameBtn').onclick = stop
$('pauseGameBtn').onclick = pause
for (const id of ['stopGameBtn','restartGameBtn']) label($(id), $(id).textContent.trim())
document.addEventListener('visibilitychange', () => {
  if (!session || session.first || session.paused) return
  if (document.hidden) session.meter.suspend()
  else session.meter.resume()
})
document.addEventListener('fullscreenchange', () => {
  if (document.fullscreenElement) button('fullscreen',t('Exit fullscreen','退出全屏'),'shrink')
  else button('fullscreen',t('Fullscreen','全屏'),'expand')
})
button('fullscreen',t('Fullscreen','全屏'),'expand')
$('fullscreen').hidden = !document.fullscreenEnabled
$('fullscreen').onclick = () => document.fullscreenElement ? document.exitFullscreen() : $('player').requestFullscreen()

// The card is a paired benchmark. The live panel above it reports a single
// playback build and must never overwrite one half of a comparison.
function renderPair(row, origin) {
  $('sampleOrigin').textContent = origin
  for (const field of ['ixgoTotalMs','wasmTotalMs','ixgoMs','wasmMs']) {
    $(field).textContent = duration(row?.[field])
  }
  $('pairedXgo').textContent = duration(row?.xgoMs)
}

async function compareHere(revision) {
  if (comparison) {
    comparison.abort()
    return
  }
  if (!game || session) return
  prepared?.cancel()
  prepared = null
  comparison = new AbortController()
  const {signal} = comparison
  const finish = () => {
    if (comparison?.signal !== signal) return
    comparison = null
    $('compareHere').textContent = t('Compare in this browser','在此浏览器中对比')
    $('startGameBtn').disabled = false
  }
  signal.addEventListener('abort', () => {
    $('compareProgress').textContent = ''
    finish()
  }, {once:true})
  $('startGameBtn').disabled = true
  $('compareHere').textContent = t('Cancel','取消')
  const note = $('compareProgress')
  note.textContent = t('Loading both Web Worker compilers…','正在加载两套 Web Worker 编译器…')
  try {
    const {loadCompilers, compareProject} = await import('./compare.js')
    const [modules, scripts, raw] = await Promise.all([
      loadCompilers(signal), download('games/'+game.id+'.json',signal,true), download('games/'+game.id+'.zip',signal)
    ])
    const indexes = fflate.unzipSync(new Uint8Array(raw), {filter:e=>e.name.endsWith('/index.json')})
    const progress = (i,step) => { signal.throwIfAborted(); note.textContent = i+' / 3 · '+step+'…' }
    const result = await compareProject(modules,{scripts,indexes},{signal,progress})
    signal.throwIfAborted()
    if (result.wasmSHA256 !== game.wasmSHA256) throw Error(t('Unexpected guest output','编译产物与发布版不一致'))
    renderPair(result, t('This browser · 3-run median','当前浏览器 · 3 次中位数')+' · go2wasm '+revision.slice(0,7))
    note.textContent = t('Verified against the released game.wasm. Results stay on this device.',
                         '已核对 game.wasm 一致，结果仅保留在本页。')
  } catch (error) {
    if (!signal.aborted) note.textContent = error.message || String(error)
  } finally {
    finish()
  }
}

function configure(data) {
  engineBytes = data.engineBytes
  const games = data.games
  const wanted = params.get('game')
  const requested = wanted ? games.findIndex(g=>g.id === wanted) : 0
  const index = embedded && requested < 0 ? 0 : requested
  if (index < 0 || !games.length) throw Error('Unknown Favorite game')
  game = games[index]
  const url = new URL(location.href)
  url.searchParams.set('game',game.id)
  $('home').href = docs
  $('catalog').href = docs+'showcase.html?game='+game.id
  $('project').href = 'https://scratch.mit.edu/projects/'+game.id+'/'
  $('lab').href = 'lab.html?game='+game.id
  $('bench').href = '../games.html?lang='+lang+'&game='+game.id+'#game-history'
  const record = data.benchmark
  renderPair(game.comparison, record && game.comparison ?
    record.browser+' · '+t('3-run median','3 次中位数')+' · go2wasm '+record.go2wasm.slice(0,7) :
    t('No matching browser record yet.','暂无匹配的浏览器记录。'))
  $('compareHere').onclick = () => compareHere(data.liveCommit)
  $('gameID').textContent = '#'+game.id
  document.title = 'Favorite #'+game.id+' · go2wasm'
  $('position').textContent = (index+1)+' / '+games.length
  const picker = $('games')
  picker.replaceChildren(...games.map(g=>new Option('#'+g.id,g.id)))
  picker.value = game.id
  picker.disabled = false
  label(picker, t('Choose a game','选择游戏'))
  function navigate(id) {
    const next = new URL(url)
    next.searchParams.set('game',id)
    next.hash = ''
    location.assign(next.href)
  }
  picker.onchange = () => navigate(picker.value)
  for (const [id, delta, title] of [['previous',-1,t('Previous game','上一个游戏')],['next',1,t('Next game','下一个游戏')]]) {
    label($(id), title)
    $(id).disabled = false
    $(id).onclick = () => navigate(games[(index+delta+games.length)%games.length].id)
  }
  size('hostSize', data.hostBytes)
  $('scripts').href = 'games/'+game.id+'.json'
  label($('modes'), t('Build mode','编译方式'))
  function selectMode(source) {
    if (source === live) return
    dispose()
    comparison?.abort()
    prepared?.cancel()
    prepared = null
    live = source
    const revision = live ? data.liveCommit : data.commit
    $('commit').href = 'https://github.com/go-wyvern/go2wasm/commit/'+revision
    $('commit').textContent = revision.slice(0,7)
    if (live) url.searchParams.set('mode','source')
    else url.searchParams.delete('mode')
    history.replaceState(null, '', url)
    syncDemo()
    const alternate = new URL(url)
    alternate.searchParams.set('lang', t('zh','en'))
    $('language').href = alternate
    $('prebuiltMode').setAttribute('aria-pressed', String(!live))
    $('sourceMode').setAttribute('aria-pressed', String(live))
    $('scripts').hidden = $('liveMetrics').hidden = $('liveBackend').hidden = !live
    clearStats()
    if (!live) {
      size('guestSize', game.wasmBytes)
      $('compileTime').textContent = '—'
      $('method').removeAttribute('data-met')
      $('method').textContent = t('Precompiled. This run skips compilation.', '直接加载预编译的游戏，本次跳过编译。')
    }
    display('idle')
    if (live) {
      try {
        prepared = prepareCompiler()
      } catch (error) {
        display('error', error.message)
      }
    }
  }
  $('prebuiltMode').disabled = $('sourceMode').disabled = false
  $('prebuiltMode').onclick = () => selectMode(false)
  $('sourceMode').onclick = () => selectMode(true)
  if (embedded) new ResizeObserver(syncDemo).observe(document.body)
  selectMode(params.get('mode') === 'source')
  label($('ups'), t('Completed SPX updates per second, independent of drawing','每秒完成的 SPX 逻辑更新次数，独立于绘制计数'))
  label($('fps'), t('Game frames drawn in the last second','最近一秒的游戏绘制帧率'))
  label($('graph'), t('Last 30 seconds, dashed line at 60 FPS','最近 30 秒，虚线表示 60 FPS'))
  linked(false)
}

window.addEventListener('pagehide', () => {
  if (session?.first) stop()
  comparison?.abort()
  prepared?.cancel()
  prepared = null
})

fetch('catalog.json').then(response => {
  if (!response.ok) throw Error('Catalog HTTP '+response.status)
  return response.json()
}).then(configure).catch(error => {
  console.error(error)
  display('error', t('Game unavailable. Choose another game from All games.','无法加载游戏，请从全部游戏中重新选择。'))
  $('startGameBtn').hidden = true
})
