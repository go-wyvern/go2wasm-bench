// Keep the wire encoding private to the loader. The running compiler uses
// these lookup tables lazily and expects the same view as an unpacked host.
async function expandHostTables(contract) {
  if (contract.tablesGzip === undefined) return
  if (!contract.packages || contract.symbols || contract.types || contract.suspends) {
    throw new Error('Unexpected packed host tables')
  }
  const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(contract.tablesGzip)
    : Uint8Array.from(atob(contract.tablesGzip), c => c.charCodeAt(0))
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader()
  const decoder = new TextDecoder('utf-8', {fatal: true})
  let text = '', total = 0
  for (;;) {
    const {done, value} = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > 128 * 1024 * 1024) {
      await reader.cancel()
      throw new Error('Host link tables exceed size limit')
    }
    text += decoder.decode(value, {stream: true})
  }
  const {symbols, types, suspends} = JSON.parse(text + decoder.decode())
  Object.assign(contract, {symbols, types, suspends})
  delete contract.tablesGzip
}

// Instantiate one linked host in the current realm (Window or Worker).
// Explicitly enabling syscall/js gives the host access to this realm's global
// object. Initialize packages once, after its memory is available to imports.
// The caller controls the main entry point and when to attach guests.
async function instantiateHost(input, { javascript = false } = {}) {
  // A module compiled by a parent window has a different prototype.
  const module = Object.prototype.toString.call(input) === '[object WebAssembly.Module]'
    ? input : await WebAssembly.compile(input)
  const [section] = WebAssembly.Module.customSections(module, 'go2wasm.link')
  const contract = section && JSON.parse(new TextDecoder().decode(section))
  if (contract?.kind !== 'host' || contract.version !== 4) throw new Error('Expected a go2wasm ABI v4 host')
  const imports = {}
  const required = WebAssembly.Module.imports(module)
  const requiresJS = required.some(i => i.module === 'go2wasm.js')
  const requiresRandom = required.some(i => i.module === 'go2wasm.random')
  const requiresClock = required.some(i => i.module === 'go2wasm.clock')
  let instance
  if (requiresJS) {
    if (javascript !== true) throw new Error('syscall/js requires javascript: true for trusted programs')
    await expandHostTables(contract)
    imports['go2wasm.js'] = javascriptImports(() => instance.exports)
  }
  if (requiresRandom) imports['go2wasm.random'] = randomImports(() => instance.exports)
  if (requiresClock) imports['go2wasm.clock'] = clockImports()
  instance = await WebAssembly.instantiate(module, imports)
  if (requiresJS) {
    // Package initialization is synchronous. Let exec capture this instance
    // before main, even if several hosts share a Window or Worker.
    // Preparing a compiler can index the immutable ABI before any source
    // arrives. Hosts that only run precompiled modules pay no indexing cost.
    let slots
    function prepareSymbols() {
      if (slots) return
      slots = new Map()
      contract.symbols.forEach((symbol, i) => slots.set(symbol, i))
    }
    function symbolIndex(name) {
      prepareSymbols()
      return slots.get(name)
    }
    const key = Symbol.for('go2wasm.host')
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, {
      configurable: true, value: {exports: instance.exports, module, contract, symbolIndex, prepareSymbols}
    })
    try {
      instance.exports.__go2wasm_start()
    } finally {
      if (previous) Object.defineProperty(globalThis, key, previous)
      else delete globalThis[key]
    }
  } else if (requiresRandom) instance.exports.__go2wasm_start()
  return instance
}

// Read shared heap counters from the current memory buffer (growth detaches
// the old one). Reading once enables pause timing for this memory only.
// Keep uint64 counters exact until the caller subtracts two samples.
const heapClocks = new WeakMap()
function readHeapStats(memory) {
  let clock = heapClocks.get(memory)
  if (!clock) {
    clock = { now: performance.now.bind(performance), start: 0, ms: 0, timed: 0 }
    heapClocks.set(memory, clock)
  }
  const data = new DataView(memory.buffer)
  // Offsets from internal/runtime/layout.go. Do not expose them as an ABI.
  return {
    totalAlloc: data.getBigUint64(148, true), mallocs: data.getBigUint64(156, true),
    collections: data.getUint32(72, true), timed: clock.timed, pauseMs: clock.ms,
  }
}

// Clock samples advance inside long-running Wasm calls. Combine Unix time
// with a monotonic elapsed clock so watchdogs can observe sub-millisecond work.
function clockImports() {
  const unix = BigInt(Date.now()) * 1000000n
  const monotonic = performance.now.bind(performance)
  const start = monotonic()
  return { now: () => unix + BigInt(Math.floor((monotonic() - start) * 1000000)) }
}

// A request for random bytes never enables access to the JS handle table.
function randomImports(instance) {
  if (typeof globalThis.crypto?.getRandomValues !== 'function') throw new Error('crypto/rand requires Web Crypto')
  const fill = globalThis.crypto.getRandomValues.bind(globalThis.crypto)
  return {
    fill(ptr, size) {
      // Each request can follow a memory growth. Web Crypto accepts at most
      // 65,536 bytes per call.
      const bytes = new Uint8Array(instance().memory.buffer, ptr >>> 0, size >>> 0)
      for (let i = 0; i < bytes.length; i += 65536) fill(bytes.subarray(i, i + 65536))
    },
  }
}

// syscall/js bridge for one standalone or host instance.
// Intern references until the shared Go collector reports them unreachable.
// Old modules without the sweep import retain the original lifetime policy.
function javascriptImports(instance) {
  const values = [undefined, null, globalThis, true, false]
  const handles = new Map(values.map((value, id) => [value, id]))
  const free = []
  const callbacks = new Map()
  let trap, callbackArgs
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
  const encoder = new TextEncoder()
  const negativeZero = Symbol()
  const limit = 1 << 20

  // Map treats +0 and -0 as the same key, but Float must preserve the sign.
  const keyFor = value => Object.is(value, -0) ? negativeZero : value
  function save(value) {
    if (value === undefined) return 0
    if (value === null) return 1
    if (value === true) return 3
    if (value === false) return 4
    const key = keyFor(value)
    const id = handles.get(key)
    if (id !== undefined) return id
    const slot = free.length ? free.pop() : values.length
    if (slot >= limit) throw new RangeError('syscall/js handle limit exceeded')
    values[slot] = value
    handles.set(key, slot)
    return slot
  }

  function load(id) {
    if (id === limit && callbackArgs) return callbackArgs
    if (id >= values.length || (id !== 0 && values[id] === undefined)) throw new RangeError('Invalid syscall/js handle')
    return values[id]
  }

  function typeOf(value) {
    switch (typeof value) {
      case 'undefined': return 0
      case 'boolean': return 2
      case 'number': return 3
      case 'string': return 4
      case 'symbol': return 5
      case 'object': return value === null ? 1 : 6
      case 'function': return 7
      default: throw new TypeError('Unsupported JavaScript type')
    }
  }

  function callback(id) {
    function invoke(...args) {
      if (callbacks.get(id) !== invoke) throw new Error('Call to released Go function')
      if (trap) throw trap
      const receiver = save(this)
      // syscall/js.dispatch copies its private argument vector to []Value.
      // Borrow a slot for the vector, keeping only the individual values
      // interned. This also works for nested synchronous callbacks.
      const previous = callbackArgs
      callbackArgs = args
      try {
        return load(instance().__go2wasm_js_callback(id, receiver, limit) >>> 0)
      } catch (error) {
        // The module can no longer resume safely, even if application JS
        // catches this exception before returning to the caller.
        trap = error
        throw error
      } finally {
        callbackArgs = previous
      }
    }
    callbacks.set(id, invoke)
    return invoke
  }

  const memory = () => instance().memory.buffer
  // Keep one view per instance. A JS getter may grow memory or reenter Go,
  // so check the buffer again for each operation.
  let view
  function dataView() {
    const buffer = memory()
    if (view?.buffer !== buffer) view = new DataView(buffer)
    return view
  }
  const noArgs = []
  function argumentsAt(ptr, n) {
    if (n > limit) throw new RangeError('Too many syscall/js arguments')
    const data = dataView()
    if (ptr + 4 * n > data.byteLength) throw new RangeError('Invalid syscall/js argument vector')
    if (!n) return noArgs
    const args = new Array(n)
    // Old untagged vectors and traced Go pointers share their low 20 bits.
    for (let i = 0; i < n; i++) args[i] = load(data.getUint32(ptr + 4 * i, true) & ~0x6a400000)
    return args
  }

  function copy(toGo, ptr, n, value) {
    if (!(value instanceof Uint8Array || value instanceof Uint8ClampedArray)) {
      throw new TypeError('Expected Uint8Array or Uint8ClampedArray')
    }
    const count = Math.min(n, value.length)
    const bytes = new Uint8Array(memory(), ptr, count)
    if (toGo) bytes.set(value.subarray(0, count))
    else value.set(bytes)
    return count
  }

  // Equivalent to ValueOf for the registered scalar types. A Go interface
  // holds a payload slot and a descriptor pointer, both wasm32. Descriptor
  // addresses are private to this realm. Unknown types take the Go path
  // before any getter, setter or target function can run.
  const slow = Symbol()
  const slowPath = 1 << 21
  let descriptors, stride, word
  function textAt(data, ptr, n) {
    if (!n) return ''
    if (n === 1) {
      const ch = data.getUint8(ptr)
      if (ch < 128) return String.fromCharCode(ch)
    }
    return decoder.decode(new Uint8Array(data.buffer, ptr, n))
  }

  function scalar(data, box) {
    const desc = data.getUint32(box + 4, true)
    if (!desc) return null
    const p = data.getUint32(box, true)
    if (desc === descriptors[0]) {
      const value = data.getUint32(p, true)
      return value ? load(data.getUint32(value, true) & ~0x6a400000) : undefined
    }
    if (desc === descriptors[1]) return data.getFloat32(p, true)
    if (desc === descriptors[2]) return data.getFloat64(p, true)
    if (desc === descriptors[3]) return data.getInt32(p, true)
    if (desc === descriptors[4]) return data.getUint32(p, true)
    if (desc === descriptors[5]) return word === 8 ? Number(data.getBigInt64(p, true)) : data.getInt32(p, true)
    if (desc === descriptors[6]) return word === 8 ? Number(data.getBigUint64(p, true)) : data.getUint32(p, true)
    if (desc === descriptors[7]) return data.getUint8(p) !== 0
    if (desc === descriptors[8]) {
      const h = data.getUint32(p, true)
      return h ? textAt(data, data.getUint32(h, true), data.getUint32(h + word, true)) : ''
    }
    return slow
  }

  // Keep operation numbers in sync with the guest syscall/js package.
  function dispatch(op, a, b, c, d) {
    switch (op) {
      case 1: return save(textAt(dataView(), a, b))
      case 2: return save(dataView().getFloat64(a, true))
      case 3: return typeOf(load(a))
      case 4:
        dataView().setFloat64(b, load(a), true)
        return 0
      case 5: {
        const bytes = encoder.encode(load(a))
        if (bytes.length <= c) new Uint8Array(memory(), b, bytes.length).set(bytes)
        return bytes.length
      }
      case 6: return save(Reflect.get(load(a), load(b)))
      case 7:
        Reflect.set(load(a), load(b), load(c))
        return 0
      case 8:
        Reflect.deleteProperty(load(a), load(b))
        return 0
      case 9: return save(Reflect.apply(load(a), undefined, argumentsAt(b, c)))
      case 10: return save(Reflect.construct(load(a), argumentsAt(b, c)))
      case 11: {
        const receiver = load(a)
        // A getter can re-enter Go and run GC. Resolve the vector first.
        const args = argumentsAt(c, d)
        return save(Reflect.apply(Reflect.get(receiver, load(b)), receiver, args))
      }
      case 12: return save(callback(a))
      case 13:
        callbacks.delete(a)
        return 0
      case 14: return Number(load(a) === load(b))
      case 15: return Number(load(a) instanceof load(b))
      case 16: return Number(Boolean(load(a)))
      case 17: return save(String(load(a)))
      case 18: return copy(true, a, b, load(c))
      case 19: return copy(false, b, c, load(a))
      case 21: {
        if (descriptors || d !== 9 || (c !== 4 && c !== 8) || b !== 8) return 0
        const data = dataView()
        const ids = Array.from({ length: d }, (_, i) => data.getUint32(a + i * b + 4, true))
        if (ids.includes(0) || new Set(ids).size !== d) return 0
        descriptors = ids
        stride = b
        word = c
        return 1
      }
      case 22: {
        const fn = load(a)
        if (typeof fn !== 'function' || c > limit) return slowPath
        const data = dataView()
        const args = new Array(c)
        for (let i = 0; i < c; ++i) {
          const value = scalar(data, b + i * stride)
          if (value === slow) return slowPath
          args[i] = value
        }
        return save(Reflect.apply(fn, undefined, args))
      }
      case 23: {
        const obj = load(a)
        if (typeof obj !== 'function' && (!obj || typeof obj !== 'object')) return slowPath
        const data = dataView()
        const value = scalar(data, d)
        if (value === slow) return slowPath
        Reflect.set(obj, textAt(data, b, c), value)
        return 0
      }
      case 24: {
        const fn = load(a)
        return typeof fn === 'function' ? save(new fn()) : slowPath
      }
      case 25: {
        const obj = load(a)
        if (typeof obj !== 'function' && (!obj || typeof obj !== 'object')) return slowPath
        return save(Reflect.get(obj, textAt(dataView(), b, c)))
      }
      default: throw new RangeError('Unknown syscall/js operation')
    }
  }

  return {
    // Bracket the full collection, including mark, JS handles and sweep.
    // Never call back into the application while the heap is inconsistent.
    traceGC(phase) {
      const clock = heapClocks.get(instance().memory)
      if (!clock) return
      if (phase === 0) clock.start = clock.now()
      else {
        clock.ms += clock.now() - clock.start
        clock.timed++
      }
    },
    // The collector calls once after marking, including for explicit GC.
    // Never invoke application code during sweep. Reserved slots 0–4 and
    // the separate callback registry have independent lifetimes.
    sweep(ptr) {
      const marks = new Uint8Array(memory(), ptr >>> 0, limit / 8)
      for (let id = 5; id < values.length; id++) {
        const value = values[id]
        if (value === undefined || (marks[id >> 3] & (1 << (id & 7)))) continue
        handles.delete(keyFor(value))
        values[id] = undefined
        free.push(id)
      }
    },
    call(op, a, b, c, d) {
      let result
      try {
        result = dispatch(op, a >>> 0, b >>> 0, c >>> 0, d >>> 0)
      } catch (error) {
        if (!trap) result = 0x80000000 | save(error)
      }
      if (trap) throw trap
      return result
    }
  }
}

module.exports = { javascriptImports, randomImports, clockImports }
