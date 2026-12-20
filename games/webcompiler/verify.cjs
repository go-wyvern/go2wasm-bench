// Run the published Worker entry with local files in Node. No browser timing
// thresholds here. Fail deployment on missing stages or a different guest.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const play = path.resolve(process.argv[2])
const file = name => path.join(play, name)
const read = name => fs.readFileSync(file(name))
const key = 'games/30746682'
const contents = require(file('fflate.js')).unzipSync(read(key+'.zip'))
assert(!contents['game.wasm'])
const indexes = Object.fromEntries(Object.entries(contents).filter(([name]) => name.endsWith('/index.json')))
const scripts = read(key+'.json').toString('utf8')
const steps = []
const timeout = setTimeout(() => { throw Error('Worker timed out') }, 60000)
global.self = global
global.importScripts = name => require(file(name))
global.fetch = async name => {
  assert.equal(name, 'compiler.wasm')
  return new Response(read(name), {headers: {'Content-Type':'application/wasm'}})
}
global.postMessage = ({step, ms, guest, error}) => {
  if (error) throw Error(error)
  if (step) {
    assert(Number.isFinite(ms) && ms >= 0)
    steps.push(step)
    return
  }
  assert.deepEqual(steps, ['ready','deps','xgo','scene','wasm'])
  assert(WebAssembly.validate(guest))
  assert(read(key+'.wasm').equals(guest), 'Worker output differs from the released 30746682 guest')
  console.log('Verified 30746682 live build,', guest.length, 'bytes')
  clearTimeout(timeout)
}
global.close = () => {}
require(file('compiler.worker.js'))
global.onmessage({data:{scripts,indexes}})
