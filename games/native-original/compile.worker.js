// Each backend receives exactly the same generated Go. Source transfer,
// module compilation, instantiation and setup stay outside the timed interval.
self.onmessage = async ({data: {module, backend, source}}) => {
  try {
    const {compileIXGo, prepareCompiler} = await import('./original-host.js')
    if (backend === 'ixgo') {
      const {ms, setup} = await compileIXGo(module, source)
      postMessage({compileMS: ms, prepareMS: setup})
    } else {
      const prepareMS = await prepareCompiler(module)
      const result = self.go2wasm_compile_bench(source)
      if (result instanceof Error) throw result
      if (!WebAssembly.validate(result.wasm)) throw Error('Invalid game.wasm')
      postMessage({...result, prepareMS}, [result.wasm.buffer])
    }
  } catch (error) {
    postMessage({error: error.stack || String(error)})
  } finally {
    self.close()
  }
}
