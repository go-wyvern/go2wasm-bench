// Original SPX packages execute in the shared go2wasm host and guest.
function originalHostInterface(module) {
  const sections = WebAssembly.Module.customSections(module, 'go2wasm.link')
  if (sections.length !== 1) throw Error('Expected one host type contract')
  const metadata = new Uint8Array(sections[0])
  const name = new TextEncoder().encode('go2wasm.link')
  const leb = n => {
    const bytes = []
    do { const b = n & 127; n = Math.floor(n / 128); bytes.push(b | (n ? 128 : 0)) } while (n)
    return bytes
  }
  const prefix = new Uint8Array([0, ...leb(1 + name.length + metadata.length), name.length])
  const result = new Uint8Array(8 + prefix.length + name.length + metadata.length)
  result.set([0, 97, 115, 109, 1, 0, 0, 0])
  result.set(prefix, 8)
  result.set(name, 8 + prefix.length)
  result.set(metadata, 8 + prefix.length + name.length)
  return { metadata, wasm: result }
}
GameRunner.prototype.loadLogicWasm = async function (logicReady) {
  const [{ instantiateHost }, module] = await Promise.all([
    import('./javascript.js'),
    this.config.wasmModule || WebAssembly.compileStreaming(logicReady || fetch(this.wasmURL('ispx.wasm')))
  ])
  this.logicModule = module
  this.logicInterface = originalHostInterface(module)
  this.newHost = () => instantiateHost(module, { javascript: true })
  this.logicWasmInstance = await this.newHost()
}

GameRunner.prototype.runLogicWasm = function () {
  const host = this.logicWasmInstance.exports
  window.ispx_host = host
  window.ispx_host_interface = this.logicInterface.wasm
  window.ispx_host_metadata = this.logicInterface.metadata
  host.main()
  let scheduled = false
  const pump = () => {
    if (scheduled) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      host.__go2wasm_dispatch(0, 0)
    })
  }
  for (const key of ['ispx_start', 'ispx_stop']) {
    const call = window[key]
    window[key] = (...args) => {
      const result = call(...args)
      if (!result) pump()
      return result
    }
  }
  // The original SPX package installs its dispatcher when the game starts.
  // Observe engine updates and drain newly ready host work after callbacks.
  let dispatcher
  Object.defineProperty(window, 'gdspx_dispatch', {
    configurable: true,
    get() { return dispatcher },
    set(call) {
      dispatcher = function (event, ...args) {
        const result = call(event, ...args)
        if (event === 'OnEngineUpdate') window.ispx_guest_updates = (window.ispx_guest_updates || 0) + 1
        pump()
        return result
      }
    }
  })
}

const buildOriginalProject = GameRunner.prototype.buildGame
GameRunner.prototype.buildGame = async function (files) {
  if (this.pendingStops > 0) return
  if (this.gameLifecycle && !this.gameLifecycle.completed) throw Error('Stop the running game before rebuilding')
  if (this.hostUsed) {
    this.logicWasmInstance = await this.newHost()
    this.runLogicWasm()
  }
  this.hostUsed = true
  if (!files['game.wasm']) return buildOriginalProject.call(this, files)
  const project = Object.create(null)
  for (const [name, file] of Object.entries(files)) {
    if (name.endsWith('.json')) project[name] = new Uint8Array(file.content)
  }
  project['game.wasm'] = new Uint8Array(files['game.wasm'].content)
  const result = window.ispx_build(project)
  if (result instanceof Error) throw result
}
