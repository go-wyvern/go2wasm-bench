// Host/Guest ABI smoke test. The WXWebAssembly facade is backed by Node's
// WebAssembly here, so this checks the generated modules and loader contract
// before opening the project in WeChat Developer Tools.
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(process.argv[2] || '')
if (!root) throw new Error('usage: node smoke.cjs /path/to/app')

global.wx = {
  getFileSystemManager() {
    return { readFileSync(file) { return fs.readFileSync(path.join(root, file)) } }
  },
  WXWebAssembly: {
    async instantiate(bytes, imports) {
      const result = await WebAssembly.instantiate(bytes, imports)
      return { instance: result.instance || result }
    }
  }
}
global.WXWebAssembly = wx.WXWebAssembly

const { loadHost, loadGuest, loadGameAssets } = require(path.join(root, 'lib/wx-wasm.js'))
;(async () => {
  const host = await loadHost('/wasm/ispx.wasm', '/wasm/ispx.wasm.link.json')
  host.instance.exports.main()
  const requested = process.argv[3] || '/wasm/game.wasm'
  let guestPath = requested
  if (!fs.existsSync(path.join(root, requested))) {
    const games = fs.readdirSync(path.join(root, 'wasm/games')).filter(name => name.endsWith('.wasm')).sort()
    if (games.length === 0) throw new Error('no Guest wasm found')
    guestPath = `/wasm/games/${games[0]}`
  }
  const guest = await loadGuest(host.instance, guestPath)
  if (host.instance.exports.memory !== guest.exports.memory) throw new Error('memory is not shared')
  if (host.instance.exports.__indirect_function_table !== guest.exports.__indirect_function_table) {
    throw new Error('function table is not shared')
  }
  const assetZip = process.argv[4]
  if (assetZip && fs.existsSync(path.join(root, assetZip))) {
    const files = await loadGameAssets(assetZip)
    if (!files['assets/index.json']) throw new Error('game asset archive has no assets/index.json')
    console.log(`Game assets loaded: ${Object.keys(files).length} files`)
  }
  guest.exports.__go2wasm_close()
  console.log('Host and Guest loaded with shared memory and function table')
})().catch(error => { console.error(error.stack || error); process.exitCode = 1 })
