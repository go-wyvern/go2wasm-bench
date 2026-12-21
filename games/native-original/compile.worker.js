// Each backend receives exactly the same generated Go. Source transfer,
// module compilation, instantiation and setup stay outside the timed interval.
self.onmessage = async ({data: {module, backend, source}}) => {
  try {
    self.source = source
    if (backend === 'ixgo') {
      importScripts('compiler_exec.js')
      self.onSource = ready => queueMicrotask(ready)
      const go = new Go()
      await go.run(await WebAssembly.instantiate(module, go.importObject))
      if (self.buildError) throw Error(self.buildError)
      postMessage({compileMS: self.elapsed, prepareMS: self.setupMs})
    } else {
      self.window = self
      const [section] = WebAssembly.Module.customSections(module, 'go2wasm.link')
      const metadata = new Uint8Array(section)
      const name = new TextEncoder().encode('go2wasm.link')
      const leb = n => {
        const bytes = []
        do { const b = n & 127; n = Math.floor(n / 128); bytes.push(b | (n ? 128 : 0)) } while (n)
        return bytes
      }
      self.ispx_host_metadata = metadata
      self.ispx_host_interface = new Uint8Array([
        0, 97, 115, 109, 1, 0, 0, 0,
        0, ...leb(1 + name.length + metadata.length), name.length, ...name, ...metadata
      ])
      const {instantiateHost} = await import('./javascript.js')
      const host = await instantiateHost(module, {javascript: true})
      self.ispx_host = host.exports
      host.exports.main()
      const prepareMS = self.go2wasm_prepare_bench()
      if (prepareMS instanceof Error) throw prepareMS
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
