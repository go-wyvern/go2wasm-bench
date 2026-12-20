// The Worker and SPX iframe share compiled code. Each instantiation has
// private memory, a function table and its own syscall/js callbacks.
const started = performance.now()
globalThis.ispxCompilerWorker = true
let active
globalThis.progress = (step, ms) => postMessage({id: active, step, ms: step === 'ready' ? ms - started : ms})

self.onmessage = async ({data}) => {
  const {module, id, scripts, indexes} = data
  try {
    if (module) {
      const {instantiateHost} = await import('./javascript.js')
      const host = await instantiateHost(module, {javascript:true})
      host.exports.main()
      if (self.buildError) throw Error(self.buildError)
      if (typeof self.ispx_compile !== 'function') throw Error('Missing ispx compiler callback')
      return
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
