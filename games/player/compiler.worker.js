// The page compiles ispx.wasm once. This Worker gets its own Go heap and
// shares the immutable Wasm module with the running SPX instance.
const started = performance.now()
importScripts('compiler_exec.js')
self.ispxCompilerWorker = true
let active
self.progress = (step, ms) => postMessage({id: active, step, ms: step === 'ready' ? ms - started : ms})

self.onmessage = async ({data}) => {
  const {module, id, scripts, indexes} = data
  try {
    if (module) {
      const go = new Go()
      await go.run(await WebAssembly.instantiate(module, go.importObject))
      throw Error(self.buildError || 'Compiler stopped')
    }
    active = id
    const guest = self.ispx_compile(scripts, indexes)
    if (guest instanceof Error) throw guest
    postMessage({id, guest}, [guest.buffer])
  } catch (error) {
    postMessage({id, error: error.message || String(error)})
  } finally {
    active = undefined
  }
}
