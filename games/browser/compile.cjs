// Serve only compiler infrastructure over loopback. Project inputs travel
// directly from Playwright to the browser and never reach an external service.
'use strict'
const {chromium} = require('playwright-core')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const {once} = require('node:events')
const {createHash} = require('node:crypto')
const assert = require('node:assert/strict')
const [web, corpus, build, output, revision, one] = process.argv.slice(2)
if (!output || !/^[a-f0-9]{40}$/.test(revision)) {
  throw Error('Usage: node compile.cjs WEB_DIR XBP_DIR BUILD_DIR OUT.json COMPILER_SHA [ID]')
}
const chrome = process.env.CHROME_PATH || (process.platform === 'linux' ? '/usr/bin/google-chrome' :
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
const sha256 = b => createHash('sha256').update(b).digest('hex')
const files = new Map(['ispx.wasm','ixgo/ispx.wasm','ixgo/wasm_exec.js','javascript.js','compare.js','compare.worker.js','original-host.js']
  .map(name=>['/'+name,fs.readFileSync(path.join(build,name))]))
const {unzipSync} = require(path.resolve(web,'fflate.js'))
const manifest = process.env.SPX_MANIFEST || path.resolve(__dirname,'../../corpus/manifest.csv')
if (!path.isAbsolute(manifest)) throw Error('SPX_MANIFEST must be an absolute path')
const ids = fs.readFileSync(manifest,'utf8').trim()
  .split(/\r?\n/).slice(1).map(s=>s.split(',')).filter(([id,suite])=>suite==='favorite' && (!one||id===one))
  .map(([id])=>id)
assert(ids.length && new Set(ids).size===ids.length && ids.every(id=>/^\d+$/.test(id)))
const server = http.createServer((req,res)=>{
  if (req.url === '/') return res.writeHead(200,{'Content-Type':'text/html'}).end('<!DOCTYPE html>')
  if (!files.has(req.url)) return res.writeHead(404).end()
  res.writeHead(200,{'Content-Type':req.url.endsWith('.wasm')?'application/wasm':'text/javascript'})
  res.end(files.get(req.url))
})

// A new Worker resets Go state but can still reuse optimized Wasm code.
// Each archived sample measures the first game build in a fresh process.
async function firstCompile(report, scripts, indexes, offset) {
  const browser = await chromium.launch({executablePath:chrome,headless:true,chromiumSandbox:true})
  try {
    const version = 'Chrome '+browser.version()
    if (report.browser) assert.equal(version,report.browser)
    report.browser = version
    const page = await browser.newPage()
    await page.goto('http://127.0.0.1:'+server.address().port+'/')
    return await page.evaluate(async ({scripts,indexes,offset}) => {
      const {loadCompilers,comparePair} = await import('./compare.js')
      return comparePair(await loadCompilers(), {
        scripts,indexes:Object.fromEntries(Object.entries(indexes).map(([k,v])=>[k,new TextEncoder().encode(v)]))
      },{offset})
    },{scripts,indexes,offset})
  } finally {
    await browser.close()
  }
}

async function main() {
  const {collectPairs} = await import('../player/compare.js')
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const report = {
    protocol:'paired-ispx-v1', go2wasm:revision, ixgo:'v1.2.6', spx:'v4.0.4',
    harnessPlatform:process.platform+'/'+process.arch, headless:true,
    compilerSHA256:sha256(files.get('/ispx.wasm')), ixgoHostSHA256:sha256(files.get('/ixgo/ispx.wasm')),
    measuredAt:new Date().toISOString(), runs:3, games:[]
  }
  for (const [offset,id] of ids.entries()) {
    const entries = unzipSync(fs.readFileSync(path.join(corpus,id+'.xbp')), {
      filter: entry => entry.name.endsWith('.spx') || entry.name.endsWith('/index.json')
    })
    const scripts = {}, indexes = {}
    for (const [name,bytes] of Object.entries(entries)) {
      if (/^[^/\\]+\.spx$/.test(name)) scripts[name] = Buffer.from(bytes).toString()
      if (name.startsWith('assets/') && name.endsWith('/index.json')) indexes[name] = Buffer.from(bytes).toString()
    }
    assert(scripts['main.spx'] && indexes['assets/index.json'], 'Incomplete project '+id)
    const row = await collectPairs(i => firstCompile(report, JSON.stringify(scripts), indexes, offset+i))
    const expected = fs.readFileSync(path.join(build,id+'.wasm'))
    assert.equal(row.wasmSHA256,sha256(expected), 'Browser guest mismatch for '+id)
    report.games.push({id,...row})
    console.log(id,row.ixgoTotalMs,row.wasmTotalMs,row.ixgoMs,row.wasmMs)
    fs.writeFileSync(output+'.partial',JSON.stringify(report,null,2)+'\n')
  }
  fs.renameSync(output+'.partial',output)
}
main().catch(err=>{console.error(err);process.exitCode=1}).finally(()=>server.close())
