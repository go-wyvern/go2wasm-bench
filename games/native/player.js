// Loaded after SPX 4.0.4 game.js. Keep the Godot engine and compiled code,
// but give every project its own scene, shared memory and JS handle table.
GameRunner.prototype.loadLogicWasm = async function (logicReady) {
  const [{ instantiateHost }, module] = await Promise.all([
    import('./javascript.js'),
    this.config.wasmModule || WebAssembly.compileStreaming(logicReady || fetch(this.wasmURL('ispx.wasm')))
  ])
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
  return buildProject.call(this, files)
}
