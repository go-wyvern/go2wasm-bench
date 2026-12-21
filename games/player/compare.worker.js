// Each phase gets a fresh Wasm instance. Loading the compiler module and
// copying the input/output never enter either backend's performance.now clock.
self.onmessage = async ({data}) => {
  try {
    const {module, stage, input} = data
    self.source = input.source
    if (stage === 'ixgo') {
      // The independent ixgo control is compiled by the Go toolchain.
      importScripts('compiler_exec.js')
      self.onSource = ready => queueMicrotask(ready)
      const go = new Go()
      await go.run(await WebAssembly.instantiate(module, go.importObject))
    } else {
      const {initializeOriginalHost, compilerResult} = await import('./original-host.js')
      await initializeOriginalHost(module)
      if (stage === 'xgo') {
        const result = compilerResult(self.go2wasm_transpile_bench(input.scripts))
        self.source = result.source
        self.elapsed = result.elapsedMS
      } else {
        self.setupMs = compilerResult(self.go2wasm_prepare_bench())
        const result = compilerResult(self.go2wasm_compile_bench(input.source))
        self.guest = result.wasm
        self.elapsed = result.compileMS
      }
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
