// The benchmark page, local collection and the player's on-device comparison
// use the same serial protocol. Only infrastructure modules are cached.
export async function loadCompilers(signal) {
  const load = async name => {
    const response = await fetch(new URL(name, import.meta.url), {signal})
    if (!response.ok) throw Error(name + ' HTTP ' + response.status)
    return WebAssembly.compileStreaming(response)
  }
  const [go2wasm, ixgo] = await Promise.all([load('ispx.wasm'), load('ixgo/ispx.wasm')])
  return {go2wasm, ixgo}
}

function build(worker, module, stage, input, signal) {
  signal?.throwIfAborted()
  let timer, cancel
  return new Promise((resolve, reject) => {
    cancel = () => reject(signal.reason)
    signal?.addEventListener('abort', cancel, {once:true})
    timer = setTimeout(() => reject(Error(stage + ' timeout')), 120000)
    worker.onerror = event => reject(Error(event.message || stage))
    worker.onmessage = ({data}) => data.error ? reject(Error(stage+' · '+data.error)) : resolve(data)
    worker.postMessage({module, stage, input})
  }).finally(() => {
    signal?.removeEventListener('abort', cancel)
    clearTimeout(timer)
    worker.onerror = worker.onmessage = null
  })
}

async function digest(bytes) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(hash, n => n.toString(16).padStart(2, '0')).join('')
}

const round = ms => Math.round(ms * 1000) / 1000
export async function comparePair(modules, {scripts, indexes}, {signal, progress, offset=0} = {}) {
  // Each backend gets a fresh worker. Measure Init on the first host
  // before transpilation, then reuse that instance as the editor does.
  const worker = () => new Worker(new URL('compare.worker.js', import.meta.url))
  const host = worker()
  let reference, source, ms
  const pair = {}
  try {
    progress?.('XGo → Go')
    const generated = await build(host, modules.go2wasm, 'xgo', {scripts}, signal)
    source = generated.bytes
    ms = generated.ms
    if (!source?.byteLength) throw Error('XGo emitted no Go source')
    // Alternate the two Go compilation stages. Neither overlaps the other.
    for (const stage of offset%2 ? ['go2wasm','ixgo'] : ['ixgo','go2wasm']) {
      progress?.(stage === 'ixgo' ? 'Go → interp' : 'Go → Wasm')
      if (stage === 'ixgo') {
        reference = worker()
        pair.ixgo = await build(reference, modules.ixgo, stage, {source}, signal)
      } else {
        pair.go2wasm = await build(host, null, stage, {source,indexes}, signal)
        pair.go2wasm.setup = generated.setup
      }
    }
  } finally {
    host.terminate()
    reference?.terminate()
  }
  const {ixgo, go2wasm: wasm} = pair
  if (!WebAssembly.validate(wasm.bytes)) throw Error('Invalid game.wasm')
  const info = {goBytes:source.length,goSHA256:await digest(source),
    wasmBytes:wasm.bytes.length,wasmSHA256:await digest(wasm.bytes)}
  const sample = {
    xgoMs:round(ms),
    ixgoPrepareMs:round(ixgo.setup), ixgoMs:round(ixgo.ms), ixgoTotalMs:round(ixgo.setup+ixgo.ms),
    wasmPrepareMs:round(wasm.setup), wasmMs:round(wasm.ms), wasmTotalMs:round(wasm.setup+wasm.ms)
  }
  if (Object.values(sample).some(v => !(Number.isFinite(v) && v > 0))) throw Error('Incomplete timings')
  return {info, sample}
}

// The archive starts a new Chrome process for each pair. The on-device
// comparison runs the same three pairs in the user's current browser.
export async function collectPairs(run) {
  const samples = []
  let identity
  for (let i = 0; i < 3; i++) {
    const {info, sample} = await run(i)
    if (identity && (identity.goSHA256 !== info.goSHA256 || identity.wasmSHA256 !== info.wasmSHA256)) {
      throw Error('Non-deterministic compiler output')
    }
    identity = info
    samples.push(sample)
  }
  const medians = Object.fromEntries(Object.keys(samples[0]).map(k =>
    [k, samples.map(s=>s[k]).sort((a,b)=>a-b)[1]]))
  return {...identity,...medians,samples}
}

export function compareProject(modules, input, {signal, progress, offset=0} = {}) {
  return collectPairs(i => comparePair(modules, input, {
    signal, offset:offset+i, progress:step => progress?.(i+1, step)
  }))
}
