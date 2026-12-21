// The SPX command writes only ispx.wasm. Bench owns the browser bundle and
// records the settings of that exact module before any guests are built.
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { performance } = require('node:perf_hooks')

const [script, out] = process.argv.slice(2)
const { GO2WASM_SPX_DIR, GO2WASM_COMPILER_DIR, SPX_WEB_VERSION, SPX_ISPX_TAGS } = process.env
const started = performance.now()
execFileSync('bash', [script, '--go2wasm'], {
  stdio: 'inherit', env: { ...process.env, SPX_ISPX_OUT: out }
})
const hostCompileMS = performance.now() - started

const bytes = fs.readFileSync(path.join(out, 'ispx.wasm'))
const sections = WebAssembly.Module.customSections(new WebAssembly.Module(bytes), 'go2wasm.link')
if (sections.length !== 1) throw Error('Expected one go2wasm.link section in ispx.wasm')
const host = JSON.parse(new TextDecoder().decode(sections[0]))
const hostPackages = [
  'github.com/goplus/spx/v4',
  'github.com/goplus/spx/v4/pkg/scratchcompat',
  'github.com/go-wyvern/go2wasm/exec'
]
if (host.kind !== 'host' || host.path !== hostPackages[0] || !hostPackages.every(p => host.packages?.[p])) {
  throw Error('Expected an SPX host sharing SPX, scratchcompat and go2wasm/exec')
}
if (host.groupSize !== 4096) throw Error('Expected a go2wasm_wide host')
const record = {
  spxVersion: SPX_WEB_VERSION || 'dev',
  hostBuildTags: ['go2wasm_wide', ...(SPX_ISPX_TAGS ? SPX_ISPX_TAGS.split(',') : [])],
  hostPackages, hostCompileMS,
  intBits: host.intBits, wallClock: host.wallClock, maxMemoryPages: host.maxMemoryPages,
  host: { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
}
fs.copyFileSync(path.join(GO2WASM_COMPILER_DIR, 'web/javascript.js'), path.join(out, 'javascript.js'))
fs.copyFileSync(path.join(GO2WASM_SPX_DIR, 'cmd/ispx/web/go2wasm.js'), path.join(out, 'native.js'))
fs.writeFileSync(path.join(out, 'ispx.wasm.build.json'), JSON.stringify(record) + '\n')
