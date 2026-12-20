// Each phase gets a fresh Wasm instance. Loading the compiler module and
// copying the input/output never enter either backend's performance.now clock.
importScripts('compiler_exec.js')
self.onSource = ready => queueMicrotask(ready)
self.onmessage = async ({data}) => {
  try {
    const {module, stage, input} = data
    self.benchStage = stage
    self.scripts = input.scripts
    self.indexes = input.indexes
    self.source = input.source
    const go = new Go()
    await go.run(await WebAssembly.instantiate(module, go.importObject))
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
