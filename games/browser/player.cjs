// Smoke-test a built Pages tree. Timings are diagnostic only, never archived
// as a benchmark. Run with the same CHROME_PATH and NODE_PATH as compile.cjs.
'use strict'
const {chromium} = require('playwright-core')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const {once} = require('node:events')

if (!process.argv[2]) throw Error('Usage: node games/browser/player.cjs public/play')
const root = path.resolve(process.argv[2])
const ids = JSON.parse(fs.readFileSync(path.join(root,'catalog.json'))).games.map(g=>g.id)
assert(ids.length, 'Expected a nonempty player catalog')
const first = ids.includes('30746682') ? '30746682' : ids[0]
const next = ids.find(id=>id!==first)
// SPX_LIVE_DIR saves verified Worker output for measure.cjs --guest-dir.
const liveDir = process.env.SPX_LIVE_DIR
const headless = process.env.SPX_HEADED !== '1'
const chrome = process.env.CHROME_PATH || (process.platform === 'linux' ? '/usr/bin/google-chrome' :
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
const types = {'.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.json':'application/json',
  '.wasm':'application/wasm', '.zip':'application/zip', '.png':'image/png'}
const server = http.createServer((req,res) => {
  const {pathname} = new URL(req.url, 'http://127.0.0.1')
  // The cover and site icons belong to the separate go2wasm site.
  if (pathname === '/mark.svg' || pathname === '/favicon.ico' ||
      /^\/go2wasm\/assets\/covers\/\d+\.jpg$/.test(pathname)) return res.writeHead(204).end()
  const file = path.resolve(root, pathname === '/play/' ? 'index.html' : pathname.slice('/play/'.length))
  if (!pathname.startsWith('/play/') || !file.startsWith(root+path.sep) || !fs.statSync(file,{throwIfNoEntry:false})?.isFile()) {
    return res.writeHead(404).end()
  }
  // Disable ordinary HTTP caching so a reload must use the player's Cache API.
  res.writeHead(200, {'Content-Type':types[path.extname(file)] || 'application/octet-stream', 'Cache-Control':'no-store'})
  const stream = fs.createReadStream(file)
  stream.on('error', err => res.destroy(err)).pipe(res)
  res.on('close', () => stream.destroy())
})

// Observe the compiler's transferred bytes before the player consumes them.
// No extra request for games/<id>.wasm is made in live mode.
function observeCompiler() {
  if (window !== window.top) return
  const pending = []
  window.Worker = class extends Worker {
    constructor(url, options) {
      super(url, options)
      if (new URL(url, document.baseURI).pathname.endsWith('/compiler.worker.js')) {
        this.addEventListener('message', ({data}) => {
          if (data.guest) pending.push(data.guest.slice())
        })
      }
    }
  }
  window.takeLiveGuest = () => {
    if (pending.length !== 1) throw Error('Expected one fresh compiler result, got '+pending.length)
    const bytes = pending.shift()
    let raw = ''
    for (let i = 0; i < bytes.length; i += 32768) {
      raw += String.fromCharCode(...bytes.subarray(i, i + 32768))
    }
    return btoa(raw)
  }
}

async function saveGuest(page, game) {
  const bytes = Buffer.from(await page.evaluate(() => window.takeLiveGuest()), 'base64')
  const name = game+'.wasm'
  assert(bytes.equals(fs.readFileSync(path.join(root,'games',name))), 'Live guest differs from '+name)
  fs.mkdirSync(liveDir, {recursive:true})
  fs.writeFileSync(path.join(liveDir,name),bytes)
  console.log('Verified Chrome Worker output',game,bytes.length,'bytes')
}

// Run inside the runner frame, where the stock GameRunner owns the instance.
// Observe real engine callbacks without requiring counters in the SPX bridge.
async function waitForPlayback(page, selector) {
  const frame = await (await page.waitForSelector(selector)).contentFrame()
  await frame.waitForFunction(() => {
    if (typeof gameRunner === 'undefined' || !gameRunner?.gameLifecycle || gameRunner.gameLifecycle.completed) return false
    const host = gameRunner.logicWasmInstance?.exports
    return host?.memory instanceof WebAssembly.Memory &&
      host.__indirect_function_table instanceof WebAssembly.Table && typeof gdspx_dispatch === 'function'
  })
  await frame.evaluate(() => new Promise((resolve, reject) => {
    const dispatch = window.gdspx_dispatch
    let updates = 0
    const timer = setTimeout(() => finish(new Error('No SPX updates')), 30000)
    function finish(err) {
      clearTimeout(timer)
      if (window.gdspx_dispatch === observe) window.gdspx_dispatch = dispatch
      if (err) reject(err)
      else resolve()
    }
    function observe(event, ...args) {
      const result = dispatch.call(this, event, ...args)
      if (event === 'OnEngineUpdate' && ++updates === 3) finish()
      return result
    }
    window.gdspx_dispatch = observe
  }))
}

async function check(browser, live) {
  const page = await browser.newPage({viewport:{width:1400,height:1000}})
  if (live && liveDir) await page.addInitScript(observeCompiler)
  const mode = live ? 'live' : 'precompiled'
  const host = 'ispx.wasm'
  const runtime = ['engine.wasm','engine.zip',host]
  const errors = [], requests = [], workers = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
  page.on('response', r => { if (r.status() >= 400) errors.push(r.status()+' '+r.url()) })
  page.on('requestfailed', r => errors.push(r.failure()?.errorText+' '+r.url()))
  page.on('request', r => requests.push(new URL(r.url())))
  page.on('worker', w => workers.push(new URL(w.url()).pathname))
  const count = file => requests.filter(u => u.pathname === '/play/'+file).length
  const base = 'http://127.0.0.1:'+server.address().port+'/play/'
  await page.goto(base+'?game='+first+'&lang=en'+(live?'&mode=source':''), {waitUntil:'domcontentloaded'})
  let session
  const switches = next ? [['switch',next],['back',first]] : []
  // Cross the three-build limit without navigating or downloading the Host again.
  if (live && next) switches.push(['rotate',next],['reuse',first])
  let compilerWorkers = 0
  for (const [step,game] of [['cold',first],...switches,['reload',first]]) {
    const fresh = step === 'cold' || step === 'reload' || step === 'rotate'
    if (live && fresh) compilerWorkers++
    if (step === 'reload') {
      // Cache writes finish asynchronously after the response has been read.
      await page.waitForFunction(async urls => (await Promise.all(urls.map(url=>caches.match(url)))).every(Boolean),
        requests.filter(url => runtime.includes(path.basename(url.pathname))).map(url=>url.href))
      await page.reload({waitUntil:'domcontentloaded'})
    } else if (step !== 'cold') {
      await page.selectOption('#games', game)
    }
    await page.waitForFunction(game => {
      const state = document.querySelector('#player')?.dataset.state
      if (state === 'error') throw Error(document.querySelector('#message').textContent)
      const start = document.querySelector('#startGameBtn')
      return document.querySelector('#gameID')?.textContent === '#'+game &&
        (state==='loading' || state==='playing' || start && !start.disabled)
    }, game)
    // Let the first visit finish preparation. Reload still exercises an
    // immediate Start while the same background work is in progress.
    if (step === 'cold') {
      await page.waitForFunction(() => {
        if (document.querySelector('#player').dataset.state === 'error') {
          throw Error(document.querySelector('#message').textContent)
        }
        return document.querySelector('#status').textContent === 'Ready' &&
          document.querySelector('#gameProgress').value === 100 &&
          document.querySelector('#engineStatus').hasAttribute('data-done')
      }, undefined, {timeout:180000})
      const frame = await (await page.waitForSelector('#screen iframe')).contentFrame()
      assert(await frame.evaluate(() => gameRunner.logicWasmInstance != null &&
        gameRunner.engine != null && !gameRunner.gameLifecycle && !Object.keys(gameRunner.projectFilesMeta).length))
      assert.equal(await page.textContent('#startup'), '—')
      assert.equal(workers.filter(p => p==='/play/assets.worker.js').length,1)
    }
    await page.evaluate(() => {
      const start = document.querySelector('#startGameBtn')
      if (!start.disabled) start.click()
    })
    await page.waitForFunction(() => {
      const state = document.querySelector('#player').dataset.state
      if (state === 'error') throw Error(document.querySelector('#message').textContent || 'Game failed')
      return state === 'playing'
    }, undefined, {timeout:180000})
    await waitForPlayback(page, '#screen iframe')
    const {current,timings} = await page.evaluate(() => {
      const win = document.querySelector('#screen iframe').contentWindow
      const current = [performance.timeOrigin,win.performance.timeOrigin]
      const timings = Object.fromEntries(['startup','readyTime','xgoTime','compileTime']
        .map(id => [id,document.getElementById(id).textContent.trim()]))
      const done = id => document.getElementById(id).hasAttribute('data-done')
      for (const id of ['gameProgress','spxProgress']) {
        if (document.getElementById(id).value !== 100) throw Error(id+' incomplete')
      }
      if (!done('engineStatus') || !done('hostStatus')) throw Error('Missing SPX setup progress')
      return {current,timings}
    })
    assert.equal(count('host.wasm'),0)
    if (step === 'cold') session = current
    if (step !== 'cold' && step !== 'reload') {
      assert.deepEqual(current,session,'player or SPX frame navigated')
      if (live) assert.equal(timings.readyTime==='Reused',!fresh)
    }
    console.log(mode,game,step,JSON.stringify(timings))
    assert(parseFloat(timings.startup)>0)
    if (live) assert(parseFloat(timings.xgoTime)>0 && parseFloat(timings.compileTime)>0)
    assert.deepEqual(errors,[])
    const documents = step === 'reload' ? 2 : 1
    assert.equal(count('runner.html'),documents)
    assert.equal(count('native.js'),documents)
    assert.equal(workers.filter(p => p==='/play/compiler.worker.js').length,compilerWorkers)
    assert.equal(count('compiler.worker.js'),compilerWorkers)
    for (const name of runtime) {
      assert.equal(count(name),1,name+' must load once, including reload')
      assert.match(requests.find(u=>u.pathname==='/play/'+name).searchParams.get('v'),/^[a-f0-9]{64}$/)
    }
    for (const name of ['go.wasm.exec.js','compiler.wasm','ixgo/wasm_exec.js','ixgo/ispx.wasm','ispx-lite.wasm']) assert.equal(count(name),0,name)
    assert(count('games/'+game+'.zip')>0)
    assert(count('games/'+game+(live?'.json':'.wasm'))>0)
    assert.equal(count('games/'+game+(live?'.wasm':'.json')),0)
    if (live && liveDir) await saveGuest(page, game)
  }
  if (!live) {
    for (const button of ['sourceMode','prebuiltMode']) {
      await page.locator('#'+button).click()
      assert.equal(await page.locator('#hostFile').textContent(),host)
      await page.locator('#startGameBtn').click()
      await page.waitForFunction(() => {
        const state = document.querySelector('#player').dataset.state
        if (state==='error') throw Error(document.querySelector('#message').textContent)
        return state==='playing'
      }, undefined, {timeout:90000})
      await waitForPlayback(page, '#screen iframe')
      assert.equal(count(host),1)
      assert.equal(count('ispx-lite.wasm'),0)
    }
    assert.deepEqual(errors,[])
  }
  await page.close()
}

async function checkLab(browser) {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.goto('http://127.0.0.1:'+server.address().port+'/play/lab.html?game='+first)
  await page.locator('#startGameBtn').click({timeout:60000})
  await waitForPlayback(page, '#runnerFrame')
  assert.deepEqual(errors,[])
  console.log('Verified capture lab with a direct application host')
  await page.close()
}

async function main() {
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const browser = await chromium.launch({executablePath:chrome,headless,chromiumSandbox:true,
    args:process.platform==='linux'?['--use-angle=swiftshader']:[]})
  try {
    for (const live of [true,false]) await check(browser,live)
    await checkLab(browser)
  } finally {
    await browser.close()
  }
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>server.close())
