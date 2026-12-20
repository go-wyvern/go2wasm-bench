import { monitorFrames } from './fps.js'

const $ = id => document.getElementById(id)
const params = new URLSearchParams(location.search)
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
let game, session
function display(state, message = '') {
  $('player').dataset.state = state
  $('status').textContent = status[state]
  $('message').textContent = message
  const paused = state === 'paused'
  const active = state === 'playing' || paused
  const busy = state === 'loading'
  $('pauseGameBtn').disabled = !active
  $('restartGameBtn').disabled = !active
  $('stopGameBtn').disabled = !active && !busy
  $('startGameBtn').disabled = busy || state === 'playing' || !game
  button('pauseGameBtn', paused ? t('Resume','继续') : t('Pause','暂停'), paused ? 'play' : 'pause')
  button('startGameBtn', paused ? t('Resume','继续游戏') : busy ? status.loading :
    state === 'error' ? t('Retry','重试') : t('Start','开始游戏'), 'play')
}

// Use the same monotonic clock for draw times, active play time and the
// click-to-first-frame measurement. Each sample spans one visible second.
function createMeter() {
  const samples = []
  let started = null, elapsed = 0, count = 0, recent = 0, timer
  function update() {
    const now = performance.now()
    const seconds = (now - started) / 1000
    const rate = recent / seconds
    count += recent
    elapsed += seconds
    started = now
    recent = 0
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
    recent = 0
    $('fps').textContent = '—'
  }
  function resume() {
    if (document.hidden || started != null) return
    started = performance.now()
    timer = setInterval(update, 1000)
  }
  return { suspend, resume, draw() { if (started != null) recent++ } }
}

function clearStats() {
  $('fps').textContent = $('avg').textContent = $('startup').textContent = '—'
  for (const id of ['area','line']) $(id).removeAttribute('d')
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
  display('error', t('Unable to run this game. Try again or open Debug tools.', '运行失败，请重试或打开调试工具。'))
}

async function loadProject(path, signal) {
  const response = await fetch(path, {signal})
  if (!response.ok) throw Error('Game package HTTP ' + response.status)
  const raw = new Uint8Array(await response.arrayBuffer())
  signal.throwIfAborted()
  const contents = fflate.unzipSync(raw)
  const files = Object.create(null)
  const modified = Date.now()
  for (const [name, data] of Object.entries(contents)) {
    if (!name.endsWith('/')) files[name] = {lastModified: modified, content: data.buffer}
  }
  if (!contents['game.wasm'] || !contents['assets/index.json']) throw Error('Incomplete SPX game')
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
  await win.initEngine({'engine.zip':'engine.zip','engine.wasm':'engine.wasm','ispx.wasm':'ispx.wasm','game.zip':path})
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
  display('loading', t('Loading SPX and the game package…','正在加载 SPX 和游戏包…'))
  run.timeout = setTimeout(() => fail(run, Error('Player startup timed out')), 180000)
  try {
    const [win, files] = await Promise.all([initialize(run,path), loadProject(path,run.controller.signal)])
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

function configure(data) {
  const games = data.games
  const wanted = params.get('game')
  const index = wanted ? games.findIndex(g=>g.id === wanted) : 0
  if (index < 0 || !games.length) throw Error('Unknown Favorite game')
  game = games[index]
  const url = new URL(location.href)
  url.searchParams.set('game',game.id)
  url.searchParams.set('lang',t('zh','en'))
  $('language').href = url
  $('home').href = docs
  $('catalog').href = docs+'showcase.html?game='+game.id
  $('project').href = 'https://scratch.mit.edu/projects/'+game.id+'/'
  $('lab').href = 'lab.html?game='+game.id
  $('bench').href = '../games.html?lang='+lang+'&game='+game.id+'&to='+data.commit+'#game-history'
  $('gameID').textContent = '#'+game.id
  document.title = 'Favorite #'+game.id+' · go2wasm'
  $('position').textContent = (index+1)+' / '+games.length
  const picker = $('games')
  picker.replaceChildren(...games.map(g=>new Option('#'+g.id,g.id)))
  picker.value = game.id
  picker.disabled = false
  label(picker, t('Choose a game','选择游戏'))
  function navigate(id) {
    location.assign('?game='+id+'&lang='+lang)
  }
  picker.onchange = () => navigate(picker.value)
  for (const [id, delta, title] of [['previous',-1,t('Previous game','上一个游戏')],['next',1,t('Next game','下一个游戏')]]) {
    label($(id), title)
    $(id).disabled = false
    $(id).onclick = () => navigate(games[(index+delta+games.length)%games.length].id)
  }
  $('commit').href = 'https://github.com/go-wyvern/go2wasm/commit/'+data.commit
  $('commit').textContent = data.commit.slice(0,7)
  size('hostSize', data.hostBytes)
  size('guestSize', game.wasmBytes)
  $('compileTime').textContent = duration(game.wasmMs)
  $('method').textContent = game.wasmMs == null ? t('No matching build record.','暂无匹配的编译记录。') :
    t(`Median of ${data.runs} desktop builds. This game is precompiled.`,`Go → Wasm，桌面端 ${data.runs} 次编译的中位数。游戏已预编译。`)
  label($('fps'), t('Game frames drawn in the last second','最近一秒的游戏绘制帧率'))
  label($('graph'), t('Last 30 seconds, dashed line at 60 FPS','最近 30 秒，虚线表示 60 FPS'))
  linked(false)
  display('idle')
}

fetch('catalog.json').then(response => {
  if (!response.ok) throw Error('Catalog HTTP '+response.status)
  return response.json()
}).then(configure).catch(error => {
  console.error(error)
  display('error', t('Game unavailable. Choose another game from All games.','无法加载游戏，请从全部游戏中重新选择。'))
  $('startGameBtn').hidden = true
})
