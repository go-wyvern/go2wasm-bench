// Each phase gets a fresh Wasm instance. Loading the compiler module and
// copying the input/output never enter either backend's performance.now clock.
self.onmessage = async ({data}) => {
  try {
    const {module, stage, input} = data
    self.benchStage = stage
    self.scripts = input.scripts
    self.indexes = input.indexes
    self.source = input.source
    if (stage === 'ixgo') {
      // The independent ixgo control is compiled by the Go toolchain.
      importScripts('compiler_exec.js')
      self.onSource = ready => queueMicrotask(ready)
      const go = new Go()
      await go.run(await WebAssembly.instantiate(module, go.importObject))
    } else {
      const {instantiateHost} = await import('./javascript.js')
      const host = await instantiateHost(module, {javascript:true})
      host.exports.main()
    }
    if (self.buildError) throw Error(self.buildError)
    if (!(self.elapsed > 0)) throw Error('Missing build time')
    const result = {ms: self.elapsed, setup: self.setupMs}
    if (stage === 'xgo') result.bytes = self.source
    if (stage === 'go2wasm') result.bytes = self.guest
    postMessage(result, result.bytes ? [result.bytes.buffer] : [])
  } catch (err) {
    postMessage({error: err.message || String(err)})
  } finally {
    self.close()
  }
}
