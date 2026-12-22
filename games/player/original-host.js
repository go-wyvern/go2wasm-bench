// Compiler Workers use the type interface of the exact Host they instantiate.
async function startHost(module, onLoaded) {
  const sections = WebAssembly.Module.customSections(module, 'go2wasm.link')
  if (sections.length !== 1) throw Error('Expected one Host type interface')
  const metadata = new Uint8Array(sections[0])
  const contract = JSON.parse(new TextDecoder().decode(metadata))
  if (contract.kind !== 'host' || !contract.packages?.['github.com/goplus/spx/v4'] ||
      !contract.packages?.['github.com/goplus/spx/v4/pkg/scratchcompat']) {
    throw Error('Expected an original SPX and scratchcompat Host')
  }
  globalThis.window = globalThis
  const {instantiateHost} = await import('./javascript.js')
  const host = await instantiateHost(module, {javascript:true})
  onLoaded?.()
  // cmd/ispx.main calls ispx.Init(nil), which creates the exec.Context.
  // Time it after instantiation, just as ixgo times NewContext + Init.
  const start = performance.now()
  host.exports.main()
  const contextMs = performance.now() - start
  for (const name of ['go2wasm_prepare_bench', 'go2wasm_transpile_bench', 'go2wasm_compile_bench']) {
    if (typeof globalThis[name] !== 'function') throw Error('Missing original compiler callback '+name)
  }
  return {host, contextMs}
}

export async function initializeOriginalHost(module) {
  return (await startHost(module)).host
}

export async function prepareCompiler(module, onLoaded) {
  const {contextMs} = await startHost(module, onLoaded)
  return contextMs + compilerResult(globalThis.go2wasm_prepare_bench())
}

// Upstream cmd/ispx stays alive after Init. Wait for that boundary, then
// submit the same generated Go bytes through the original ispx_build bridge.
export async function compileIXGo(module, source) {
  importScripts('ixgo/wasm_exec.js')
  const go = new Go()
  const instance = await WebAssembly.instantiate(module, go.importObject)
  const ready = new Promise(resolve => { globalThis.ispxBenchReady = resolve })
  const exited = go.run(instance).then(() => { throw Error('ixgo Host exited before Init') })
  const setup = await Promise.race([ready, exited])
  compilerResult(globalThis.ispx_build({'xgo_autogen.go':source}))
  const ms = globalThis.ispxBenchCompileMs
  if (!(setup > 0 && ms > 0)) throw Error('Missing ixgo Host timings')
  return {setup, ms}
}

export function compilerResult(result) {
  if (result instanceof Error) throw result
  return result
}
