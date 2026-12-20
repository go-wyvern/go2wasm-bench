// Loaded after SPX 4.0.4 game.js. Keep the Godot engine and compiled code,
// but give every project its own scene, shared memory and JS handle table.
GameRunner.prototype.loadLogicWasm = async function (logicReady) {
  const [{ instantiateHost }, module] = await Promise.all([
    import('./javascript.js'),
    this.config.wasmModule || WebAssembly.compileStreaming(logicReady || fetch(this.wasmURL('ispx.wasm')))
  ])
  this.logicModule = module
  this.newHost = () => instantiateHost(module, { javascript: true })
  this.logicWasmInstance = await this.newHost()
}

GameRunner.prototype.runLogicWasm = function () {
  const host = this.logicWasmInstance.exports
  window.ispx_host = host
  host.main()
  // These entry points enqueue work. Drain it after returning from the
  // synchronous JS callback. Subsequent ticks come from SPX itself.
  for (const key of ['ispx_start', 'ispx_stop']) {
    const call = window[key]
    window[key] = (...args) => {
      const result = call(...args)
      if (!result) host.__go2wasm_dispatch(0, 0)
      return result
    }
  }
}

// A stock SPX release filters out .wasm files. Forward the guest explicitly
// and use the same isolated compiler as the hosted player for raw projects.
async function buildSource(module, files) {
  const {compiler} = await import('./loader.js')
  const scripts = Object.create(null)
  const indexes = Object.create(null)
  const decoder = new TextDecoder()
  for (const [name, file] of Object.entries(files)) {
    if (!name.includes('/') && name.endsWith('.spx')) scripts[name] = decoder.decode(file.content)
    if (name.endsWith('/index.json')) indexes[name] = new Uint8Array(file.content)
  }
  const worker = compiler(Promise.resolve(module), () => {})
  try {
    return await worker.build(JSON.stringify(scripts), indexes, new AbortController().signal, () => {})
  } finally {
    worker.close()
  }
}

const buildProject = GameRunner.prototype.buildGame
GameRunner.prototype.buildGame = async function (files) {
  if (this.pendingStops > 0) return
  if (this.gameLifecycle && !this.gameLifecycle.completed) {
    throw new Error('Stop the running game before rebuilding')
  }
  if (this.hostUsed) {
    this.logicWasmInstance = await this.newHost()
    this.runLogicWasm()
  }
  this.hostUsed = true
  if (!files['game.wasm'] && (files['go2wasm.json'] || !files['main.spx'])) {
    return buildProject.call(this, files)
  }
  const guest = files['game.wasm']?.content ?? await buildSource(this.logicModule, files)
  if (this.pendingStops > 0) return
  const project = Object.create(null)
  for (const [name, file] of Object.entries(files)) {
    if (name.endsWith('.json')) project[name] = new Uint8Array(file.content)
  }
  project['game.wasm'] = new Uint8Array(guest)
  const result = window.ispx_build(project)
  if (result instanceof Error) throw result
}
