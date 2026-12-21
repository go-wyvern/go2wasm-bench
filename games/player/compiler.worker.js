// The Worker and SPX iframe share compiled code. Each instantiation has
// private memory, a function table and its own syscall/js callbacks.
const started = performance.now()
globalThis.ispxCompilerWorker = true
let active
globalThis.progress = (step, ms) => postMessage({id: active, step, ms: step === 'ready' ? ms - started : ms})

self.onmessage = async ({data}) => {
    const {module, id, scripts} = data
  try {
    if (module) {
      const {initializeOriginalHost, compilerResult} = await import('./original-host.js')
      await initializeOriginalHost(module)
      progress('ready', performance.now())
      progress('deps', compilerResult(self.go2wasm_prepare_bench()))
      return
    }
    active = id
    const {compilerResult} = await import('./original-host.js')
    const source = compilerResult(self.go2wasm_transpile_bench(scripts))
    progress('xgo', source.elapsedMS)
    progress('scene', 0)
    const result = compilerResult(self.go2wasm_compile_bench(source.source))
    progress('wasm', result.compileMS)
    const guest = result.wasm
    postMessage({id, guest}, [guest.buffer])
  } catch (error) {
    postMessage({id, error: error.message || String(error)})
  } finally {
    active = undefined
  }
}
