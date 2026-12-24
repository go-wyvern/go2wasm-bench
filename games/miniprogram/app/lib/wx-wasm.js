const { javascriptImports, randomImports, clockImports } = require('./go2wasm-javascript')
const fflate = require('./fflate')

function rootObject() {
  return typeof globalThis === 'object' ? globalThis : (typeof GameGlobal === 'object' ? GameGlobal : {})
}

function wasmAPI() {
  const root = rootObject()
  const api = root.WXWebAssembly || (typeof wx === 'object' && wx.WXWebAssembly)
  if (!api || typeof api.instantiate !== 'function') {
    throw new Error('WXWebAssembly.instantiate is unavailable in this runtime')
  }
  return api
}

function readFile(filePath) {
  if (filePath instanceof ArrayBuffer || ArrayBuffer.isView(filePath)) {
    return Promise.resolve(filePath)
  }
  const fs = wx.getFileSystemManager()
  const candidates = [filePath, filePath.replace(/^\//, '')]
  return new Promise((resolve, reject) => {
    let index = 0
    let last
    const next = () => {
      if (index >= candidates.length) {
        reject(last || new Error(`unable to read ${filePath}`))
        return
      }
      const candidate = candidates[index++]
      if (typeof fs.readFile === 'function') {
        fs.readFile({
          filePath: candidate,
          success: result => resolve(result && result.data !== undefined ? result.data : result),
          fail: error => { last = error; next() }
        })
        return
      }
      try {
        resolve(fs.readFileSync(candidate))
      } catch (error) {
        last = error
        next()
      }
    }
    next()
  })
}

async function instantiate(source, imports) {
  const api = wasmAPI()
  try {
    const result = await api.instantiate(source, imports)
    return result && result.instance ? result.instance : result
  } catch (error) {
    // WXWebAssembly requires a .wasm path. The Node smoke facade accepts
    // bytes, so retry a path with its file contents for that environment.
    if (typeof source !== 'string') throw error
    const result = await api.instantiate(await readFile(source), imports)
    return result && result.instance ? result.instance : result
  }
}

function installRuntimeFallbacks() {
  const root = rootObject()
  if (!root.performance) root.performance = { now: () => Date.now() }
  if (!root.crypto) {
    root.crypto = { getRandomValues(view) {
      for (let i = 0; i < view.length; i++) view[i] = Math.floor(Math.random() * 256)
      return view
    } }
  }
}

function installHostContract(contract, instance) {
  const slots = new Map((contract.symbols || []).map((name, index) => [name, index]))
  const host = {
    exports: instance.exports,
    contract,
    symbolIndex(name) { return slots.get(name) },
    prepareSymbols() {}
  }
  const key = Symbol.for('go2wasm.host')
  const root = rootObject()
  const previous = Object.getOwnPropertyDescriptor(root, key)
  Object.defineProperty(root, key, { configurable: true, value: host })
  try {
    instance.exports.__go2wasm_start()
  } finally {
    if (previous) Object.defineProperty(root, key, previous)
    else delete root[key]
  }
}

async function loadHost(wasmPath, contractPath) {
  installRuntimeFallbacks()
  let contract = { version: 4, kind: 'host', symbols: [] }
  try {
    contract = JSON.parse(new TextDecoder().decode(await readFile(contractPath)))
  } catch (error) {
    console.warn(`[go2wasm] link metadata is missing at ${contractPath}; using the embedded Host ABI`)
  }
  let instance
  const imports = {
    'go2wasm.js': javascriptImports(() => instance.exports),
    'go2wasm.random': randomImports(() => instance.exports),
    'go2wasm.clock': clockImports()
  }
  try {
    instance = await instantiate(wasmPath, imports)
  } catch (error) {
    if (/no such file|not found|cannot find/i.test(String(error && error.message || error))) {
      throw new Error(`Host module is missing at ${wasmPath}. Open the generated build directory, not games/miniprogram/app.`)
    }
    throw error
  }
  installHostContract(contract, instance)
  return { instance, contract }
}

async function loadGuest(host, wasmPath) {
  const instance = await instantiate(wasmPath, { host: host.exports })
  for (const key of ['memory', '__indirect_function_table']) {
    if (host.exports[key] !== instance.exports[key]) throw new Error(`host/guest mismatch: ${key}`)
  }
  if (typeof instance.exports.__go2wasm_close !== 'function') {
    throw new Error('missing guest close export')
  }
  return instance
}

async function loadGameAssets(zipPath, onProgress) {
  if (typeof onProgress === 'function') onProgress(0)
  const raw = await readFile(zipPath)
  if (typeof onProgress === 'function') onProgress(20)
  // unzipSync is required because the mini-program runtime does not expose
  // the browser Worker API used by fflate's asynchronous implementation.
  // Yield once so the page can paint the progress state before this blocking
  // operation starts.
  await new Promise(resolve => setTimeout(resolve, 0))
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw.buffer || raw)
  const files = fflate.unzipSync(bytes, {
    filter: entry => entry.name.startsWith('assets/') && !entry.name.endsWith('/')
  })
  if (typeof onProgress === 'function') onProgress(70)
  return files
}

function attachGuest(host, guest, files = {}) {
  const root = rootObject()
  const attach = root.ispx_attach_guest || (typeof globalThis === 'object' && globalThis.ispx_attach_guest)
  if (typeof attach !== 'function') throw new Error('ispx_attach_guest is unavailable in the Host')
  const result = attach(host.exports, guest.exports, files)
  if (result && result.message) throw new Error(result.message)
}

function startGame(host) {
  const root = rootObject()
  const start = root.ispx_start || (typeof globalThis === 'object' && globalThis.ispx_start)
  if (typeof start !== 'function') throw new Error('ispx_start is unavailable in the Host')
  const result = start()
  if (result && result.message) throw new Error(result.message)
  const dispatch = host && host.exports && host.exports.__go2wasm_dispatch
  if (!result && typeof dispatch === 'function') {
    setTimeout(() => dispatch(0, 0), 0)
  }
}

function stopGame() {
  const root = rootObject()
  const stop = root.ispx_stop || (typeof globalThis === 'object' && globalThis.ispx_stop)
  if (typeof stop === 'function') stop()
}

function getCanvas() {
  return new Promise((resolve, reject) => {
    wx.createSelectorQuery().select('#game-canvas').node().exec(result => {
      const canvas = result && result[0] && result[0].node
      if (!canvas) return reject(new Error('Canvas node is unavailable'))
      resolve(canvas)
    })
  })
}

function clearCanvas(canvas) {
  const gl = canvas.getContext('webgl') || canvas.getContext('2d')
  if (!gl) throw new Error('Canvas has no WebGL or 2D context')
  if (typeof gl.clearColor === 'function') {
    gl.viewport(0, 0, canvas.width, canvas.height)
    gl.clearColor(0.06, 0.13, 0.28, 1)
    gl.clear(gl.COLOR_BUFFER_BIT)
  } else {
    gl.fillStyle = '#102147'
    gl.fillRect(0, 0, canvas.width, canvas.height)
  }
  return gl
}

module.exports = { getCanvas, clearCanvas, loadHost, loadGuest, loadGameAssets, attachGuest, startGame, stopGame }
