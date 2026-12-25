// Runner bundle smoke test.
//
// The game no longer runs inside the native mini-program package: the game
// page is a <web-view> that loads the SPX web runner from a CDN. This test
// checks the pieces of that bundle without a browser:
//
//   1. the runner page declares the globals the loader expects,
//   2. game.js forwards a root-level game.wasm to ispx_build (the key
//      ispx.buildWasm looks for),
//   3. the release assets and every project archive are present and, for the
//      archives, carry assets/index.json plus game.wasm.br at the root.
//
// usage: node smoke.cjs <runnerDir>
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const runner = path.resolve(process.argv[2] || '')
if (!runner) throw new Error('usage: node smoke.cjs <runnerDir>')

const required = [
  'index.html',
  'config.js',
  'engine.js',
  'game.js',
  'javascript.js',
  'fflate.js',
  'project-archive.js',
  'wxsdk.js',
  'engine.wasm.br',
  'ispx.wasm.br',
  'engine.zip',
]
for (const name of required) {
  const file = path.join(runner, name)
  if (!fs.existsSync(file) || fs.statSync(file).size === 0) {
    throw new Error(`runner is missing ${name}`)
  }
}

const index = fs.readFileSync(path.join(runner, 'index.html'), 'utf8')
if (!index.includes('config.js')) throw new Error('index.html does not load config.js')
if (!index.includes('window.GO2WASM_CDN')) throw new Error('index.html does not read window.GO2WASM_CDN')
if (!index.includes("games/' + gameId + '.zip'")) {
  throw new Error('index.html does not resolve games/<id>.zip')
}

const game = fs.readFileSync(path.join(runner, 'game.js'), 'utf8')
if (!game.includes("path === 'game.wasm'")) {
  throw new Error('game.js does not forward game.wasm to ispx_build')
}

function readContract(bytes, label) {
  const module = new WebAssembly.Module(bytes)
  const [section] = WebAssembly.Module.customSections(module, 'go2wasm.link')
  if (!section) throw new Error(`${label} has no go2wasm.link section`)
  return JSON.parse(new TextDecoder().decode(section))
}

function readBrotli(file, label) {
  const bytes = execFileSync('brotli', ['-d', '-c', file], { maxBuffer: 64 * 1024 * 1024 })
  if (bytes.length < 4 || !bytes.subarray(0, 4).equals(Buffer.from([0, 97, 115, 109]))) {
    throw new Error(`${label} is not a WebAssembly module after Brotli decode`)
  }
  return bytes
}

const hostContract = readContract(readBrotli(path.join(runner, 'ispx.wasm.br'), 'Host'), 'Host')
if (hostContract.kind !== 'host' || !hostContract.id) {
  throw new Error('runner Host has an invalid go2wasm contract')
}

const gamesDir = path.join(runner, 'games')
const archives = fs.existsSync(gamesDir)
  ? fs.readdirSync(gamesDir).filter(name => name.endsWith('.zip')).sort()
  : []
if (archives.length === 0) throw new Error(`no project archives in ${gamesDir}`)

for (const name of archives) {
  const archive = path.join(gamesDir, name)
  const listing = execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' })
  const entries = new Set(listing.split('\n').filter(Boolean))
  if (!entries.has('assets/index.json')) throw new Error(`${name} has no assets/index.json`)
  if (!entries.has('game.wasm.br')) throw new Error(`${name} has no root-level game.wasm.br`)
  const compressedGuest = execFileSync('unzip', ['-p', archive, 'game.wasm.br'])
  const guest = execFileSync('brotli', ['-d', '-c'], { input: compressedGuest })
  const guestContract = readContract(guest, `${name} Guest`)
  if (guestContract.kind !== 'guest' || guestContract.id !== hostContract.id) {
    throw new Error(`${name} Guest ABI does not match the runner Host`)
  }
}

console.log(`Runner bundle OK: ${required.length} files, ${archives.length} project archive(s)`)
