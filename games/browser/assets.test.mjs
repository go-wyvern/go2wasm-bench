import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const worker = readFileSync(new URL('../player/assets.worker.js', import.meta.url), 'utf8')
const scene = 'assets/index.json'
const dir = 'assets/sprites/Fox/'
const sprite = dir + 'index.json'
const encode = text => new TextEncoder().encode(text)
const parse = bytes => JSON.parse(new TextDecoder().decode(bytes))

function unpack(files) {
  let result
  const self = {postMessage({contents, error}, transfer) {
    assert.ifError(error)
    assert.deepEqual(Array.from(transfer), Object.values(contents).map(file => file.buffer))
    result = contents
  }}
  const fflate = {unzipSync: () => ({...files})}
  runInNewContext(worker, {self, fflate, importScripts() {}, TextDecoder, TextEncoder, Uint8Array})
  self.onmessage({data: new ArrayBuffer(0)})
  return result
}

test('fill missing sizes from the matching SVG root for backdrops and costumes', () => {
  const files = {
    [scene]: encode('{ "backdrops": [ { "path": "a.svg" } ] }'),
    'assets/a.svg': encode('<svg height="42" width="9"/>'),
    [sprite]: encode(JSON.stringify({costumes: [
      {path:'a.svg', bitmapResolution:2}, {path:'a.svg', imageWidth:4},
      {path:'a.svg', imageHeight:0}, {path:'a.svg', imageWidth:2, imageHeight:3},
      {path:'empty.svg'}, {path:'a.png'}
    ]})),
    [dir+'a.svg']: encode(`<svg xmlns="http://www.w3.org/2000/svg" width='1.3' height = "21"><rect width="5"/></svg>`),
    [dir+'a.png']: encode('<svg width="1" height="2"/>')
  }
  const result = unpack(files)
  assert.deepEqual(parse(result[scene]).backdrops, [{path:'a.svg', imageWidth:9, imageHeight:42}])
  const expected = parse(files[sprite])
  Object.assign(expected.costumes[0], {imageWidth:Math.fround(1.3), imageHeight:21})
  assert.deepEqual(parse(result[sprite]), expected)
  assert.equal(result[dir+'a.svg'], files[dir+'a.svg'])
})

test('leave unsupported dimensions and ambiguous markup for the engine', () => {
  const index = encode('{"costumes":[{"path":"a.svg"}]}')
  for (const xml of [
    '<svg viewBox="0 0 8 9"/>', '<svg><rect width="8" height="9"/></svg>',
    '<svg data-width="8" height="9"/>', `<svg data-name=' width="8"' height="9"/>`,
    '<svg width="8" height="9" style="height:10px"/>', '<svg width="8" width="7" height="9"/>',
    ...['0','-1','50%','9px','9'.repeat(50)].map(w => '<svg width="'+w+'" height="9"/>')
  ]) {
    const result = unpack({[scene]:encode('{}'), [sprite]:index, [dir+'a.svg']:encode(xml)})
    assert.equal(result[sprite], index, xml)
  }
})

test('preserve malformed, lossy and unrelated indexes byte for byte', () => {
  for (const prefix of ['invalid', '"value":9007199254740993,']) {
    const index = encode('{'+prefix+'"costumes":[{"path":"a.svg"}]}')
    const other = encode('{"costumes":[{"path":"a.svg"}]}')
    const svg = encode('<svg width="8" height="9"/>')
    const result = unpack({[scene]:encode('{}'), [sprite]:index, [dir+'a.svg']:svg,
      'assets/music/index.json':other, 'assets/music/a.svg':svg})
    assert.equal(result[sprite], index)
    assert.equal(result['assets/music/index.json'], other)
  }
})
