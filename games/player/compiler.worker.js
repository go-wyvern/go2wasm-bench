// Each Worker prepares the shared dependencies before it sees a game's
// source. A build never reads the corresponding precompiled guest.
const started = performance.now()
const project = new Promise(resolve => {
  self.onmessage = ({data}) => resolve(data)
})
self.onProject = ready => {
  project.then(({scripts, indexes}) => {
    self.scripts = scripts
    self.indexes = indexes
    ready()
  })
}
self.progress = (step, ms) => postMessage({step, ms: step === 'ready' ? ms - started : ms})

async function build() {
  try {
    importScripts('compiler_exec.js')
    const go = new Go()
    const response = await fetch('compiler.wasm')
    if (!response.ok) throw Error('Compiler HTTP ' + response.status)
    const {instance} = await WebAssembly.instantiateStreaming(response, go.importObject)
    await go.run(instance)
    if (self.buildError || !self.guest) throw Error(self.buildError || 'No guest produced')
    postMessage({guest: self.guest}, [self.guest.buffer])
  } catch (error) {
    postMessage({error: error.message || String(error)})
  } finally {
    self.close()
  }
}
build()
