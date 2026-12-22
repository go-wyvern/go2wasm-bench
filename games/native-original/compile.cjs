// Paired browser Go->Wasm / Go->interp measurements for the original runner.
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const {once} = require('node:events')
const {createHash} = require('node:crypto')
const {chromium} = require('playwright-core')
const [build, ixbuild, sources, output, one] = process.argv.slice(2)
if (!output) throw Error('Usage: node compile.cjs BENCH_HOST_DIR IXGO_HOST_DIR RAW_GO_DIR REPORT.json [ID]')
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const files = new Map([
  ['/', Buffer.from('<!DOCTYPE html>')],
  ['/ispx.wasm', fs.readFileSync(path.join(build, 'ispx.wasm'))],
  ['/javascript.js', fs.readFileSync(path.join(build, 'javascript.js'))],
  ['/original-host.js', fs.readFileSync(path.join(__dirname, '../player/original-host.js'))],
  ['/ixgo/ispx.wasm', fs.readFileSync(path.join(ixbuild, 'ispx.wasm'))],
  ['/ixgo/wasm_exec.js', fs.readFileSync(path.join(ixbuild, 'wasm_exec.js'))],
  ['/compile.worker.js', fs.readFileSync(path.join(__dirname, 'compile.worker.js'))]
])
const server = http.createServer((req, res) => {
  if (!files.has(req.url)) return res.writeHead(404).end()
  res.writeHead(200, {'Content-Type': req.url.endsWith('.wasm') ? 'application/wasm' :
    req.url.endsWith('.js') ? 'text/javascript' : 'text/html'})
  res.end(files.get(req.url))
})
async function firstCompile(source, offset, report) {
  const browser = await chromium.launch({headless:true, chromiumSandbox:true,
    executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'})
  try {
    if (report.browser && report.browser !== browser.version()) throw Error('Chrome version changed')
    report.browser = browser.version()
    const page = await browser.newPage()
    page.setDefaultTimeout(540000)
    await page.goto('http://127.0.0.1:' + server.address().port)
    await page.evaluate(async () => {
      window.modules = Object.fromEntries(await Promise.all(['go2wasm', 'ixgo'].map(async backend =>
        [backend, await WebAssembly.compileStreaming(fetch(backend === 'ixgo' ? '/ixgo/ispx.wasm' : '/ispx.wasm'))])))
      window.build = (backend, source) => new Promise((resolve, reject) => {
        const worker = new Worker('/compile.worker.js')
        const timer = setTimeout(() => { worker.terminate(); reject(Error(backend + ' timeout')) }, 180000)
        worker.onerror = event => { clearTimeout(timer); worker.terminate(); reject(Error(event.message)) }
        worker.onmessage = ({data}) => {
          clearTimeout(timer); worker.terminate()
          data.error ? reject(Error(data.error)) : resolve(data)
        }
        worker.postMessage({backend, module:window.modules[backend], source:new Uint8Array(source)})
      })
    })
    const pair = {}
    for (const backend of offset%2 ? ['go2wasm','ixgo'] : ['ixgo','go2wasm']) {
      const result = await page.evaluate(([backend,source]) => window.build(backend,source), [backend,Array.from(source)])
      if (!(result.compileMS > 0 && result.prepareMS > 0)) throw Error('Missing timings for '+backend)
      pair[backend] = result
    }
    return pair
  } finally { await browser.close() }
}

async function main() {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const report = {protocol:'original-packages-paired-ispx-v1', spx:'v4.0.4', ixgo:'v1.2.6',
    platform:process.platform+'/'+process.arch, measuredAt:new Date().toISOString(),
    hostSHA256:sha256(files.get('/ispx.wasm')), ixgoHostSHA256:sha256(files.get('/ixgo/ispx.wasm')), games:[]}
  const ids = fs.readdirSync(sources).filter(n => /^\d+\.go$/.test(n) && (!one || n === one+'.go')).sort()
  if (!ids.length) throw Error('No generated Go sources selected')
  for (const [offset, name] of ids.entries()) {
    const source = fs.readFileSync(path.join(sources, name))
    const row = {id:name.slice(0,-3), goBytes:source.length, goSHA256:sha256(source), samples:[]}
    let wasmSHA256
    for (let trial = 0; trial < 3; trial++) {
      const pair = await firstCompile(source, trial+offset, report)
      const wasm = Buffer.from(Object.values(pair.go2wasm.wasm))
      const hash = sha256(wasm)
      if (wasmSHA256 && hash !== wasmSHA256) throw Error('Nondeterministic Wasm bytes')
      wasmSHA256 = hash
      row.wasmBytes = wasm.length
      row.samples.push({go2wasmMS:pair.go2wasm.compileMS, ixgoMS:pair.ixgo.compileMS,
        go2wasmPrepareMS:pair.go2wasm.prepareMS, ixgoPrepareMS:pair.ixgo.prepareMS,
        go2wasmTotalMS:pair.go2wasm.prepareMS+pair.go2wasm.compileMS,
        ixgoTotalMS:pair.ixgo.prepareMS+pair.ixgo.compileMS})
    }
    for (const key of Object.keys(row.samples[0])) row[key] = row.samples.map(s=>s[key]).sort((a,b)=>a-b)[1]
    Object.assign(row, {wasmSHA256, compilePass:row.go2wasmMS < row.ixgoMS,
      firstTotalPass:row.go2wasmTotalMS <= row.ixgoTotalMS || row.go2wasmTotalMS < 300,
      sizePass:row.wasmBytes <= 5*row.goBytes})
    report.games.push(row)
    fs.writeFileSync(output, JSON.stringify(report,null,2)+'\n')
    console.log(row.id, 'Go->Wasm',row.go2wasmMS.toFixed(2), 'Go->interp',row.ixgoMS.toFixed(2), row.compilePass)
  }
}
main().catch(e => {console.error(e);process.exitCode=1}).finally(()=>server.close())
