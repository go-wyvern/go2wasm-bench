// Exercise the actual published Worker and both runtime variants. Compare
// module bytes rather than timing a browser pipeline in Node.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {on} = require('node:events')
const {pathToFileURL} = require('node:url')
const {Worker, isMainThread, parentPort} = require('node:worker_threads')
const play = path.resolve(process.argv[2])
const one = process.argv[3]
if (one !== undefined && !/^\d+$/.test(one)) throw Error('Expected a numeric game ID')
const file = name => path.join(play, name)
const read = name => fs.readFileSync(file(name))

if (!isMainThread) {
  global.self = global
  global.postMessage = (data, transfer) => parentPort.postMessage(data, transfer)
  require(file('compiler.worker.js'))
  parentPort.on('message', data => self.onmessage({data}))
} else {
  const timeout = setTimeout(() => { throw Error('Player verification timed out') }, 180000)
  verify().finally(() => clearTimeout(timeout))
}

function project(id) {
  const key = 'games/'+id
  const contents = require(file('fflate.js')).unzipSync(read(key+'.zip'))
  assert(!contents['game.wasm'])
  const indexes = Object.fromEntries(Object.entries(contents).filter(([name]) => name.endsWith('/index.json')))
  return {scripts:read(key+'.json').toString('utf8'), indexes, guest:read(key+'.wasm')}
}

async function verify() {
  const full = await WebAssembly.compile(read('ispx.wasm'))
  const lite = await WebAssembly.compile(read('ispx-lite.wasm'))
  const contract = mod => {
    const sections = WebAssembly.Module.customSections(mod, 'go2wasm.link')
    assert.equal(sections.length, 1)
    return JSON.parse(new TextDecoder().decode(sections[0]))
  }
  const host = contract(lite)
  assert.equal(host.kind, 'host')
  assert.equal(host.path, 'github.com/goplus/spx/v4')
  assert.deepEqual(contract(full), host, 'Both application hosts must expose the same guest ABI')
  for (const module of [full, lite]) {
    const modules = new Set(WebAssembly.Module.imports(module).map(i => i.module))
    const expected = new Set([
      'go2wasm.js', 'go2wasm.random', 'go2wasm.clock', 'go2wasm.fs',
      'go2wasm.root', 'go2wasm.extern', 'go2wasm.json'
    ])
    for (const name of expected) modules.delete(name)
    assert.deepEqual([...modules], [], 'Unexpected host imports')
  }
  const worker = new Worker(__filename, {argv:[play]})
  const messages = on(worker, 'message')
  async function receive(id, step) {
    const {value:[message]} = await messages.next()
    assert.equal(message.id, id)
    assert.equal(message.step, step, message.error)
    if (step) assert(Number.isFinite(message.ms) && message.ms >= 0)
    return message
  }
  try {
    worker.postMessage({module:full})
    await receive(undefined, 'ready')
    await receive(undefined, 'deps')
    // A failed project must not poison the next one in a reusable Worker.
    worker.postMessage({id:'invalid', scripts:'{', indexes:{}})
    assert((await receive('invalid')).error)
    // The layer count in 976295365 exceeds int32. Verify the 64-bit host
    // and the desktop compiler produce identical guests.
    for (const id of one ? Array(4).fill(one) : ['257','30746682','976295365','257']) {
      const {scripts, indexes, guest} = project(id)
      worker.postMessage({id, scripts, indexes})
      for (const step of ['xgo','scene','wasm']) await receive(id, step)
      const result = await receive(id)
      assert.ifError(result.error)
      assert(WebAssembly.validate(result.guest))
      const module = await WebAssembly.compile(result.guest)
      assert(WebAssembly.Module.exports(module).some(e => e.kind === 'global' && e.name === '__go2wasm_main'),
        'Missing guest main handle for '+id)
      const script = contract(module)
      assert.equal(script.kind, 'guest')
      for (const key of ['version','groupSize','path','id']) assert.equal(script[key], host[key])
      assert(guest.equals(result.guest), 'Worker output differs from the released guest '+id)
      console.log('Verified live build', id, guest.length, 'bytes')
    }
  } finally {
    await messages.return()
    await worker.terminate()
  }

  const {initializeOriginalHost} = await import(pathToFileURL(file('original-host.js')))
  const {scripts, indexes, guest} = project(one || '257')
  const source = Object.fromEntries(Object.entries(JSON.parse(scripts)).map(([k,v]) => [k, Buffer.from(v)]))
  for (const module of [full, lite]) {
    delete global.ispx_build
    const {exports} = await initializeOriginalHost(module)
    assert(exports.memory instanceof WebAssembly.Memory)
    assert(exports.__indirect_function_table instanceof WebAssembly.Table)
    assert.equal(global.ispx_compile, undefined)
    const result = global.ispx_build({...source, ...indexes})
    assert.ifError(result)
    // Bundled Wasm takes priority, even when project sources are invalid.
    assert.ifError(global.ispx_build({...indexes, 'main.spx': Buffer.from('?'), 'game.wasm': guest}))
  }
  console.log('Verified direct source build and full/lite guest loading')
}
