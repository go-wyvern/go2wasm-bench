// Each phase gets a fresh Wasm instance. Loading the compiler module and
// copying the input/output never enter either backend's performance.now clock.
self.onmessage = async ({data}) => {
  try {
    const {module, stage, input} = data
    const {initializeOriginalHost, prepareCompiler, compileIXGo, compilerResult} = await import('./original-host.js')
    let result
    if (stage === 'ixgo') {
      result = await compileIXGo(module, input.source)
    } else if (stage === 'xgo') {
      await initializeOriginalHost(module)
      const {source, elapsedMS} = compilerResult(self.go2wasm_transpile_bench(input.scripts))
      result = {ms:elapsedMS, bytes:source}
    } else if (stage === 'go2wasm') {
      const setup = await prepareCompiler(module)
      const {wasm, compileMS} = compilerResult(self.go2wasm_compile_bench(input.source))
      result = {setup, ms:compileMS, bytes:wasm}
    } else throw Error('Unknown stage '+stage)
    if (!(result.ms > 0)) throw Error('Missing build time')
    postMessage(result, result.bytes ? [result.bytes.buffer] : [])
  } catch (err) {
    postMessage({error: err.message || String(err)})
  } finally {
    self.close()
  }
}
