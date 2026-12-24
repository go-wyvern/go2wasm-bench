const { execFileSync } = require('node:child_process')

function revision(dir) {
  if (!dir) return ''
  try { return execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() }
  catch { return '' }
}
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const [script, out] = process.argv.slice(2)
if (!script || !out) throw new Error('usage: build-host.cjs SPX_BUILD_SH OUT')
const env = { ...process.env, SPX_ISPX_OUT: out, SPX_ISPX_TAGS: 'ispx_precompiled' }
execFileSync('bash', [script, '--go2wasm'], { stdio: 'inherit', env })
const wasmPath = path.join(out, 'ispx.wasm')
const bytes = fs.readFileSync(wasmPath)
const wasmModule = new WebAssembly.Module(bytes)
const [section] = WebAssembly.Module.customSections(wasmModule, 'go2wasm.link')
if (!section) throw new Error('ispx.wasm has no go2wasm.link section')
const contract = JSON.parse(new TextDecoder().decode(section))
if (contract.kind !== 'host' || contract.version !== 4) throw new Error('unexpected Host ABI')
const link = {}
for (const key of ['version', 'path', 'kind', 'id', 'groupSize', 'intBits', 'maxMemoryPages', 'wallClock', 'typeMetadata', 'symbolEncoding']) {
  if (contract[key] !== undefined) link[key] = contract[key]
}
fs.writeFileSync(path.join(out, 'ispx.wasm.link.json'), JSON.stringify(link) + '\n')
fs.writeFileSync(path.join(out, 'ispx.wasm.miniprogram.json'), JSON.stringify({
  host: { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') },
  compiler: process.env.GO2WASM_COMPILER_DIR || '',
  compilerSHA: revision(process.env.GO2WASM_COMPILER_DIR),
  spxRevision: process.env.GO2WASM_SPX_DIR || '',
  spxSHA: revision(process.env.GO2WASM_SPX_DIR),
  precompiledOnly: true,
  sharedPackages: Object.keys(contract.packages || {}),
}) + '\n')
