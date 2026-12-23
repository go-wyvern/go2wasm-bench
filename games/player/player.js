import { createSession } from './session.js'
import { preloadRuntime, preloadGame, compiler, liveBuildsPerWorker } from './loader.js'
import { monitorFrames } from './fps.js'

const $ = id => document.getElementById(id)
const hostFile = 'ispx.wasm'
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
    type:'spx-player', game:game.id, commit:game.compilerSHA, live, height:Math.ceil(document.body.getBoundingClientRect().height)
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
let game, session, live, comparison
function display(state, message = '') {
  $('player').dataset.state = state
  $('status').textContent = status[state]
  $('message').textContent = message
  const paused = state === 'paused'
  const active = state === 'playing' || paused
  const busy = state === 'loading'
  $('screen').inert = !active && !busy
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
    for (const id of ['guestSize','waitTime','xgoTime','sceneTime','compileTime']) $(id).textContent = '—'
    $('guestSize').removeAttribute('title')
    $('method').textContent = t('Setup starts on page load. Go → Wasm measures compilation only.',
      '打开页面即开始准备。Go → Wasm 仅统计编译耗时。')
  }
}

function linked(ok) {
  $('linked').toggleAttribute('data-ok', ok)
  $('linked').textContent = ok ? t('✓ Shared memory and table verified','✓ 已验证共享内存和函数表') :
    t('Measured from Start to the first game frame.','从点击开始到画面首次绘制。')
}
function dispose(broken = false) {
  if (!session) return
  const old = session
  session = null
  clearTimeout(old.timeout)
  old.meter.suspend()
  old.unwatch?.()
  old.controller.abort()
  engine.release(old, broken || old.first)
  linked(false)
}
function stop() {
  dispose()
  display('stopped')
}
function fail(run, error) {
  if (run !== session && run !== standby) return
  console.error(error)
  dispose(true)
  releaseResources()
  display('error', error?.message?.slice(0,180) || t('Unable to run this game. Try again or open Debug tools.', '运行失败，请重试或打开调试工具。'))
}

// The catalog pairs each precompiled Guest with a specific Host. Version
// the module independently so a deployment can reuse the unchanged ZIP.
function preloadBundle(game, signal, update) {
  const base = 'games/'+game.id
  const guest = new URL(base+'.wasm', document.baseURI)
  guest.searchParams.set('v', game.wasmSHA256)
  const total = game.assetBytes + game.wasmBytes
  let bytes = 0
  update(0)
  async function load(url) {
    const response = await fetch(url, {signal})
    if (!response.ok) throw Error(url+' HTTP '+response.status)
    if (!response.body || typeof TransformStream === 'undefined') return response.arrayBuffer()
    const stream = response.body.pipeThrough(new TransformStream({
      transform(chunk, controller) {
        bytes += chunk.byteLength
        update(Math.min(100, Math.floor(bytes * 100 / total)))
        controller.enqueue(chunk)
      }
    }))
    return new Response(stream).arrayBuffer()
  }
  return Promise.all([load(base+'.zip'), load(guest)])
}

const engine = createSession($('screen'))
let runtime, project, manifest, standby

function downloadProgress(id, signal) {
  let previous
  return percent => {
    if (signal.aborted || previous === percent) return
    previous = percent
    $(id+'Progress').value = percent
    $(id+'Percent').textContent = percent+'%'
  }
}

function stage(id, message, done = false) {
  $(id+'Status').textContent = message
  $(id+'Status').toggleAttribute('data-done',done)
}

function releaseResources() {
  standby?.controller.abort()
  standby = null
  engine.close()
  project?.controller.abort()
  runtime?.controller.abort()
  runtime?.worker?.close()
  project = runtime = null
}

function unpackAssets(raw, signal) {
  signal.throwIfAborted()
  const worker = new Worker('assets.worker.js')
  let cancel
  return new Promise((resolve, reject) => {
    cancel = () => reject(signal.reason)
    signal.addEventListener('abort', cancel, {once:true})
    worker.onmessage = ({data}) => data.error ? reject(Error(data.error)) : resolve(data.contents)
    worker.onerror = event => reject(Error(event.message || 'Could not unpack SPX assets'))
    worker.postMessage(raw, [raw])
  }).finally(() => {
    signal.removeEventListener('abort', cancel)
    worker.terminate()
  })
}

// Start network requests as soon as the selection is known. Keep downloads
// independent of the Start/Stop lifecycle, but never retain all 54 projects.
function preload() {
  if (!runtime) {
    const controller = new AbortController()
    const {signal} = controller
    const config = preloadRuntime(manifest, hostFile, signal, downloadProgress('spx',signal))
    const current = runtime = {controller, config, uses:0}
    config.ready.catch(() => { current.failed = true })
  }
  // The host stays the same when switching between source and bundled input.
  if (runtime.uses >= liveBuildsPerWorker) {
    runtime.worker.close()
    runtime.worker = null
    runtime.uses = 0
  }
  if (live && !runtime.worker) {
    const current = runtime
    $('readyTime').textContent = $('depsTime').textContent = '—'
    current.worker = compiler(current.config.wasmModule, (step,ms) => {
      if (current.controller.signal.aborted) return
      $(step === 'ready' ? 'readyTime' : 'depsTime').textContent = duration(ms)
    })
    current.worker.ready.catch(() => { current.failed = true })
  }
  if (game.id !== project?.id || live !== project.live) {
    project?.controller.abort()
    const controller = new AbortController()
    const {signal} = controller
    const progress = downloadProgress('game', signal)
    const update = percent => progress(Math.min(percent, 99))
    const files = live ? preloadGame(game, true, signal, update) : preloadBundle(game, signal, update)
    const data = files.then(async ([raw, source]) => {
      signal.throwIfAborted()
      $('gamePercent').textContent = t('Unpacking', '解压中')
      const contents = await unpackAssets(raw, signal)
      progress(100)
      return [contents, source]
    })
    const pending = project = {id:game.id,live,controller,data}
    data.catch(() => { pending.failed = true })
  }
}

async function assembleProject(run, input, host) {
  const {signal} = run.controller
  const [contents, source] = await input.data
  signal.throwIfAborted()
  let guest = source
  if (input.live) {
    stage('compile', t('Preparing compiler','准备编译器'))
    const waitStart = performance.now()
    await host.worker.ready
    signal.throwIfAborted()
    $('waitTime').textContent = duration(performance.now() - waitStart)
    const warm = host.uses++ > 0
    if (warm) $('readyTime').textContent = $('depsTime').textContent = t('Reused','复用')
    const indexes = Object.fromEntries(Object.entries(contents).filter(([name]) => name.endsWith('/index.json')))
    stage('compile','XGo → Go')
    guest = await host.worker.build(source, indexes, signal, (step, ms) => {
      if (session !== run) return
      if (step === 'xgo') {
        $('xgoTime').textContent = duration(ms)
        stage('compile',t('Scene setup','准备场景'))
      } else if (step === 'scene') {
        $('sceneTime').textContent = duration(ms)
        stage('compile','Go → Wasm')
      } else if (step === 'wasm') {
        $('compileTime').textContent = duration(ms)
        stage('compile',t('✓ Ready','✓ 就绪'),true)
      }
    })
  }
  signal.throwIfAborted()
  size('guestSize', guest.byteLength)
  const files = Object.create(null)
  const modified = Date.now()
  for (const [name, data] of Object.entries(contents)) {
    files[name] = {lastModified:modified, content:data.buffer}
  }
  files['game.wasm'] = {lastModified:modified, content:guest}
  return files
}

// Acquire an idle runner as soon as the player opens. It is independent
// of the selected guest. Only launch() may install files and start gameplay.
function preparePlayer() {
  const run = standby ??= {controller:new AbortController()}
  try {
    preload()
    run.ready ??= initialize(run)
    const input = project
    $('status').textContent = t('Preparing…', '正在准备…')
    Promise.all([run.ready, input.data, runtime.config.ready, live && runtime.worker.ready]).then(() => {
      if (standby === run && project === input) $('status').textContent = status.idle
    }, error => {
      // After an early click, launch() owns startup and reports errors.
      if (standby === run && project === input) fail(run, error)
    })
  } catch (error) {
    fail(run, error)
  }
}

function initialize(run) {
  for (const name of ['host','engine']) stage(name,t('Waiting','等待中'))
  const {wasmModule, fetchAsset} = runtime.config
  const ready = t('✓ Ready','✓ 就绪')
  return engine.acquire(run, {
    key: hostFile,
    urls: {'engine.zip':'engine.zip','engine.wasm':'engine.wasm','ispx.wasm':hostFile,'game.zip':'games/'+game.id+'.zip'},
    config: {wasmModule, fetchAsset},
    onError: error => fail(run,error),
    onExit(code) {
      if (session === run) code ? fail(run,Error('Game exit '+code)) : stop()
    },
    onReuse() {
      for (const id of ['host','engine']) stage(id,t('✓ Reused','✓ 复用'),true)
    },
    onProgress(value) {
      if (session !== run && standby !== run) return
      if (value >= 0.55) stage('host',ready,true)
      else if (value >= 0.5) stage('host',t('Instantiating','实例化中'))
      if (value >= 1) stage('engine',ready,true)
      else if (value >= 0.8) stage('engine',t('Starting','启动中'))
      else if (value >= 0.7) stage('engine',t('Initializing SPX','初始化 SPX'))
      else if (value >= 0.6) stage('engine',t('Unpacking','解包中'))
      else if (value >= 0.55) stage('engine',t('Initializing','初始化中'))
    }
  })
}

async function launch() {
  if (!game || comparison) return
  dispose()
  clearStats()
  const started = performance.now()
  if (runtime?.failed || project?.failed) releaseResources()
  const run = session = standby || {controller:new AbortController()}
  standby = null
  Object.assign(run, {started, meter:createMeter(), paused:false, first:true})
  display('loading')
  $('compiling').hidden = !live
  stage('compile',t('Waiting','等待中'))
  run.timeout = setTimeout(() => fail(run, Error('Player startup timed out')), 180000)
  try {
    preload()
    // Playback deliberately overlaps compilation with Godot startup. Paired
    // benchmark workers instead run serially, with the engine unloaded.
    const [win, files] = await Promise.all([
      run.ready || initialize(run), assembleProject(run,project,runtime), runtime.config.ready
    ])
    if (session !== run) return
    $('message').textContent = t('Connecting host and guest…', '正在连接宿主和游戏模块…')
    // Pointer events inside the game frame do not bubble up to the player.
    watchToolbar(win, run.controller.signal)
    await win.initGame(files)
    if (session !== run) return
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
const toolbar = document.querySelector('#player .toolbar')
let hideToolbar
function showToolbar() {
  clearTimeout(hideToolbar)
  toolbar.dataset.shown = 'true'
  hideToolbar = setTimeout(() => { toolbar.dataset.shown = 'false' }, 2000)
}

function watchToolbar(view, signal) {
  function reveal(event) {
    if (!document.fullscreenElement) return
    if (toolbar.contains(event.target)) return showToolbar()
    // Use the bottom of the fullscreen viewport, even with a letterboxed game.
    if (event.clientY < view.innerHeight - 28) return
    const top = view === window ? 0 : view.frameElement.getBoundingClientRect().top
    if (top + event.clientY >= innerHeight - 28) showToolbar()
  }
  for (const type of ['pointermove','pointerdown']) {
    view.addEventListener(type, reveal, {capture:true, passive:true, signal})
  }
}
watchToolbar(window)
document.addEventListener('fullscreenchange', () => {
  if (document.fullscreenElement) {
    button('fullscreen',t('Exit fullscreen','退出全屏'),'shrink')
    if (session && !session.first && !session.paused) {
      session.frame.contentDocument.getElementById('game-canvas').focus()
    }
  } else {
    clearTimeout(hideToolbar)
    delete toolbar.dataset.shown
    button('fullscreen',t('Fullscreen','全屏'),'expand')
  }
})
button('fullscreen',t('Fullscreen','全屏'),'expand')
$('fullscreen').hidden = !document.fullscreenEnabled
$('fullscreen').onclick = () => {
  if (document.fullscreenElement) return document.exitFullscreen()
  // Leaving keyboard focus on this button would reveal the bar on entry.
  $('fullscreen').blur()
  return $('player').requestFullscreen()
}

// The card is a paired benchmark. The live panel above it reports a single
// playback build and must never overwrite one half of a comparison.
function renderPair(row, origin) {
  $('sampleOrigin').textContent = origin
  for (const field of ['ixgoMs','wasmMs','ixgoPrepareMs','wasmPrepareMs']) {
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
  releaseResources()
  $('status').textContent = status.idle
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
    const [modules, [raw, scripts]] = await Promise.all([
      loadCompilers(signal), preloadGame(game, true, signal, () => {})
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
  manifest = data.runtime
  const games = data.games
  const wanted = new URL(location.href).searchParams.get('game')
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
  $('bench').href = '../games.html?lang='+lang+'&game='+game.id+'&to='+(data.benchmarkCommit || game.compilerSHA || data.commit)+'&build=ready#game-history'
  const record = data.benchmark
  const tolerance = (data.publication?.withinTolerance?.[game.id] || []).filter(key=>key!=='total')
  const missed = (data.publication?.belowTarget?.[game.id] || []).filter(key=>key!=='total')
  const names = {compile:t('compile only','纯编译'),fps:'FPS',size:t('Guest size','Guest 体积')}
  const status = missed.length ?
    t(' · Missed CI targets · ',' · 云端未达标 · ')+missed.map(k=>names[k]).join(' / ') :
    tolerance.length ? t(' · Within CI tolerance · ',' · 云端容差内 · ')+tolerance.map(k=>names[k]).join(' / ') :
    data.publication ? t(' · CI targets met',' · 云端达标') : ''
  const scope = record?.protocol === 'paired-ispx-v1' ?
    t('First build · 3 fresh launches','首次编译 · 3 次独立启动') : t('Legacy · 3 runs','历史口径 · 3 轮')
  renderPair(game.comparison, record && game.comparison ?
    record.browser+' · '+scope+' · go2wasm '+(game.compilerSHA || record.go2wasm).slice(0,7)+status :
    t('No matching browser record yet.','暂无匹配的浏览器记录。'))
  $('compareHere').onclick = () => compareHere(data.liveCommit)
  const cover = $('gameCover')
  cover.hidden = true
  cover.onload = () => { cover.hidden = false }
  cover.onerror = () => { cover.hidden = true }
  cover.src = '/go2wasm/assets/covers/'+encodeURIComponent(game.id)+'.jpg'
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
    history.pushState(null,'',next)
    configure(data)
  }
  picker.onchange = () => navigate(picker.value)
  for (const [id, delta, title] of [['previous',-1,t('Previous game','上一个游戏')],['next',1,t('Next game','下一个游戏')]]) {
    label($(id), title)
    $(id).disabled = false
    $(id).onclick = () => navigate(games[(index+delta+games.length)%games.length].id)
  }
  window.onpopstate = () => configure(data)
  $('scripts').href = 'games/'+game.id+'.json'
  label($('modes'), t('Build mode','编译方式'))
  function selectMode(source) {
    dispose()
    comparison?.abort()
    live = source
    $('hostFile').href = $('hostFile').textContent = hostFile
    size('hostSize',manifest[hostFile].bytes)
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
      $('method').textContent = t('Precompiled. This run skips compilation.', '直接加载预编译的游戏，本次跳过编译。')
    }
    display('idle')
    preparePlayer()
  }
  $('prebuiltMode').disabled = $('sourceMode').disabled = false
  $('prebuiltMode').onclick = () => live && selectMode(false)
  $('sourceMode').onclick = () => !live && selectMode(true)
  selectMode(url.searchParams.get('mode') === 'source')
  label($('ups'), t('Completed SPX updates per second, independent of drawing','每秒完成的 SPX 逻辑更新次数，独立于绘制计数'))
  label($('fps'), t('Game frames drawn in the last second','最近一秒的游戏绘制帧率'))
  label($('graph'), t('Last 30 seconds, dashed line at 60 FPS','最近 30 秒，虚线表示 60 FPS'))
  linked(false)
}

if (embedded) new ResizeObserver(syncDemo).observe(document.body)
window.addEventListener('pageshow', event => {
  if (event.persisted && game && !session) preparePlayer()
})
window.addEventListener('pagehide', () => {
  if (session) stop()
  comparison?.abort()
  releaseResources()
})

fetch('catalog.json', {cache:'no-cache'}).then(response => {
  if (!response.ok) throw Error('Catalog HTTP '+response.status)
  return response.json()
}).then(configure).catch(error => {
  console.error(error)
  display('error', t('Game unavailable. Choose another game from All games.','无法加载游戏，请从全部游戏中重新选择。'))
  $('startGameBtn').hidden = true
})
