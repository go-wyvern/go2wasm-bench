#!/usr/bin/env node
// Local static server for the runner bundle.
//
// Serves cdn/runner at http://127.0.0.1:8787/ so the game page can be exercised
// in a desktop browser while developing. In WeChat Developer Tools the
// <web-view> needs an HTTPS origin on the 业务域名 whitelist, so a tunnel in
// front of this server is still required there (see README).
//
//   node dev-server.cjs [port] [root]
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')

const port = Number(process.argv[2] || 8787)
const root = path.resolve(process.argv[3] || path.join(__dirname, 'cdn', 'runner'))

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.zip': 'application/zip',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
}

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0])
  let file = path.join(root, urlPath)
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html')
  if (!fs.existsSync(file)) {
    res.writeHead(404, { 'content-type': 'text/plain' })
    res.end(`404 ${urlPath}`)
    console.log('404', urlPath)
    return
  }
  const stat = fs.statSync(file)
  const isBrotli = file.endsWith('.br')
  const contentType = isBrotli
    ? (file.endsWith('.wasm.br') ? 'application/wasm' : 'application/octet-stream')
    : (MIME[path.extname(file)] || 'application/octet-stream')
  const headers = {
    'content-type': contentType,
    'content-length': stat.size,
    'access-control-allow-origin': '*',
    'cache-control': 'no-store',
  }
  if (isBrotli) headers['content-encoding'] = 'br'
  res.writeHead(200, headers)
  fs.createReadStream(file).pipe(res)
  console.log('200', urlPath, stat.size)
})

server.listen(port, '127.0.0.1', () => {
  console.log(`serving ${root}`)
  console.log(`open http://127.0.0.1:${port}/index.html?gameId=1113579491`)
})
