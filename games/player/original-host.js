// Compiler Workers use the type interface of the exact Host they instantiate.
export async function initializeOriginalHost(module) {
  const sections = WebAssembly.Module.customSections(module, 'go2wasm.link')
  if (sections.length !== 1) throw Error('Expected one Host type interface')
  const metadata = new Uint8Array(sections[0])
  const contract = JSON.parse(new TextDecoder().decode(metadata))
  if (contract.kind !== 'host' || !contract.packages?.['github.com/goplus/spx/v4'] ||
      !contract.packages?.['github.com/goplus/spx/v4/pkg/scratchcompat']) {
    throw Error('Expected an original SPX and scratchcompat Host')
  }
  const name = new TextEncoder().encode('go2wasm.link')
  const leb = value => {
    const bytes = []
    do {
      const byte = value & 127
      value = Math.floor(value / 128)
      bytes.push(byte | (value ? 128 : 0))
    } while (value)
    return bytes
  }
  globalThis.window = globalThis
  globalThis.ispx_host_metadata = metadata
  globalThis.ispx_host_interface = new Uint8Array([
    0, 97, 115, 109, 1, 0, 0, 0,
    0, ...leb(1 + name.length + metadata.length), name.length, ...name, ...metadata
  ])
  const {instantiateHost} = await import('./javascript.js')
  const host = await instantiateHost(module, {javascript:true})
  globalThis.ispx_host = host.exports
  host.exports.main()
  for (const name of ['go2wasm_prepare_bench', 'go2wasm_transpile_bench', 'go2wasm_compile_bench']) {
    if (typeof globalThis[name] !== 'function') throw Error('Missing original compiler callback '+name)
  }
  return host
}

export function compilerResult(result) {
  if (result instanceof Error) throw result
  return result
}
