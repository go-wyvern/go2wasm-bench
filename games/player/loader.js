// Persist only shared binaries. A catalog digest versions each URL separately:
// changing a single guest never invalidates the engine or the compiler.
async function runtimeResponse(url, signal) {
  let cache
  try {
    cache = await caches.open('go2wasm-spx-v1')
    const saved = await cache.match(url)
    if (saved) return saved
  } catch { /* Private browsing and disabled storage still support play. */ }
  const response = await checkedFetch(url, signal)
  if (cache) {
    // Never wait for disk I/O on the startup path. Retire older revisions only
    // once the complete response has been written successfully.
    cache.put(url, response.clone()).then(async () => {
      const old = await cache.keys(url, {ignoreSearch:true})
      await Promise.all(old.filter(r => r.url !== url.href).map(r => cache.delete(r)))
    }).catch(() => {})
  }
  return response
}

async function checkedFetch(url, signal) {
  const response = await fetch(url, {signal})
  if (!response.ok) throw Error(url.pathname+' HTTP '+response.status)
  return response
}

// Measure decoded bytes, not Content-Length (Pages may serve gzip).
async function tracked(response, notify) {
  if (!response.body || typeof TransformStream === 'undefined') return response
  return new Response(response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      notify(chunk.byteLength)
      controller.enqueue(chunk)
    }
  })), response)
}

export function preloadRuntime(manifest, host, signal, update) {
  const names = ['engine.wasm','engine.zip',host]
  const total = names.reduce((n,key) => n + manifest[key].bytes, 0)
  let bytes = 0
  update(0)
  async function load(name) {
    const url = new URL(name, document.baseURI)
    url.searchParams.set('v',manifest[name].sha256)
    const response = await tracked(await runtimeResponse(url, signal), n => {
      bytes += n
      update(Math.min(100, Math.floor(bytes * 100 / total)))
    })
    // Compile the host once for both the Worker and the engine iframe. The
    // compiled module is cloneable; each Go instance owns its own memory.
    if (name === host) return WebAssembly.compileStreaming(response)
    return response.arrayBuffer()
  }
  const parts = new Map(names.map(name => [name,load(name)]))
  const ready = Promise.all(parts.values()).then(() => update(100))
  return {
    ready, wasmModule:parts.get(host),
    // These two SPX 4.0.4 call sites consume only arrayBuffer(). Return
    // a copy since the engine can transfer its input to a different realm.
    async fetchAsset(path) {
      const name = new URL(path, document.baseURI).pathname.split('/').pop()
      if (name !== 'engine.zip' && name !== 'engine.wasm') throw Error('Unexpected SPX asset '+name)
      return {arrayBuffer:async () => (await parts.get(name)).slice(0)}
    }
  }
}

export function preloadGame(game, live, signal, update) {
  const total = game.assetBytes + (live ? game.scriptBytes : game.wasmBytes)
  let bytes = 0
  update(0)
  async function load(ext, text) {
    const url = new URL('games/'+game.id+ext, document.baseURI)
    const response = await tracked(await checkedFetch(url, signal), n => {
      bytes += n
      update(Math.min(100, Math.floor(bytes * 100 / total)))
    })
    return text ? response.text() : response.arrayBuffer()
  }
  return Promise.all([load('.zip'),load(live ? '.json' : '.wasm',live)]).then(pair => {
    update(100)
    return pair
  })
}

// The compiler's 1 GiB linear memory cannot shrink. The published Host
// reached 883 MiB in four builds. Keep short edit/switch sessions reusable
// and release the Worker heap between batches, retaining the compiled module.
export const liveBuildsPerWorker = 3

// Each guest receives only its own messages. A stale synchronous compilation
// may finish after Stop, but its result cannot start the next game.
export function compiler(module, progress) {
  const worker = new Worker('compiler.worker.js')
  const started = performance.now()
  let next = 0, job, stopped
  let readyResolve, readyReject
  const ready = new Promise((resolve, reject) => {
    readyResolve = resolve
    readyReject = reject
  })
  ready.catch(() => {})
  function close(error = new DOMException('Build canceled','AbortError')) {
    stopped = error
    worker.terminate()
    readyReject(error)
    job?.reject(error)
    job = null
  }
  worker.onerror = event => close(Error(event.message || 'Compiler Worker failed'))
  worker.onmessage = ({data}) => {
    const {id, error, guest, step, ms} = data
    if (stopped) return
    if (id == null) {
      if (error) return close(Error(error))
      progress(step, step === 'ready' ? performance.now()-started : ms)
      if (step === 'deps') readyResolve(ms)
      return
    }
    if (job?.id !== id) return
    if (step) return job.report(step, ms)
    if (error) job.reject(Error(error))
    else job.resolve(guest.buffer)
    job = null
  }
  module.then(wasm => {
    if (!stopped) worker.postMessage({module:wasm})
  }).catch(close)
  return {
    ready, close,
    async build(scripts, indexes, signal, report) {
      await ready
      signal.throwIfAborted()
      if (stopped) throw stopped
      const id = ++next
      const cancel = () => {
        if (job?.id !== id) return
        job.reject(signal.reason)
        job = null
      }
      try {
        return await new Promise((resolve,reject) => {
          signal.addEventListener('abort',cancel,{once:true})
          job = {id,resolve,reject,report}
          worker.postMessage({id,scripts,indexes})
        })
      } finally {
        signal.removeEventListener('abort',cancel)
      }
    }
  }
}
