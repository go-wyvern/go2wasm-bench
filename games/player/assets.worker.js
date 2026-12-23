// Keep ZIP inflation off the player thread. Only the selected project's
// assets travel back to the page. The guest comes from the chosen build mode.
importScripts('fflate.js')

// SPX uses the declared logical size before querying Godot. Recognize only
// simple SVG roots with absolute, unitless dimensions. Do not infer a size
// from viewBox, descendants, CSS, or the costume's bitmap resolution.
const decoder = new TextDecoder('utf-8', {fatal:true})
const encoder = new TextEncoder()

function svgSize(bytes) {
  const end = bytes.subarray(0, 2048).indexOf(0x3e) // >
  if (end < 0) return
  const header = decoder.decode(bytes.subarray(0, end + 1))
  const root = /^\s*<svg(?=\s)([^<>]*)>/.exec(header)
  if (!root) return
  const attrs = Object.create(null)
  const attr = /\s+([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y
  let offset = 0
  while (offset < root[1].length) {
    const match = attr.exec(root[1])
    if (!match) {
      if (!/^\s*\/?$/.test(root[1].slice(offset))) return
      break
    }
    if (match[1] in attrs) return
    attrs[match[1]] = match[2] ?? match[3]
    offset = attr.lastIndex
  }
  if (attrs.style != null || (attrs.xmlns != null && attrs.xmlns !== 'http://www.w3.org/2000/svg')) return
  const number = /^\d+(?:\.\d+)?$/
  if (!number.test(attrs.width) || !number.test(attrs.height)) return
  // The web engine returns Vec2 components as float32, including fractions.
  const imageWidth = Math.fround(Number(attrs.width))
  const imageHeight = Math.fround(Number(attrs.height))
  if (imageWidth > 0 && imageHeight > 0 && Number.isFinite(imageWidth + imageHeight)) {
    return {imageWidth, imageHeight}
  }
}

function prepareSizes(contents, name) {
  const text = decoder.decode(contents[name])
  if (!text.includes('.svg')) return
  const index = JSON.parse(text)
  const entries = name === 'assets/index.json' ? index?.backdrops : index?.costumes
  if (!Array.isArray(entries)) return
  // Leave the entire index untouched if JS cannot round-trip its values
  // (for example, an integer outside the safe range).
  const compact = text.replace(/"(?:[^"\\]|\\.)*"|\s+/g, token => token.trim())
  if (JSON.stringify(index) !== compact) return
  const dir = name.slice(0, -'index.json'.length)
  let changed = false
  for (const entry of entries) {
    if (typeof entry?.path !== 'string' || !entry.path.endsWith('.svg') ||
        'imageWidth' in entry || 'imageHeight' in entry) continue
    const bytes = contents[dir + entry.path]
    const size = bytes && svgSize(bytes)
    if (size) {
      Object.assign(entry, size)
      changed = true
    }
  }
  if (changed) contents[name] = encoder.encode(JSON.stringify(index))
}

self.onmessage = ({data}) => {
  try {
    const contents = fflate.unzipSync(new Uint8Array(data), {
      filter: entry => entry.name.startsWith('assets/') && !entry.name.endsWith('/')
    })
    if (!contents['assets/index.json']) throw Error('Missing SPX scene')
    for (const name of Object.keys(contents)) {
      if (name !== 'assets/index.json' && !/^assets\/sprites\/[^/]+\/index\.json$/.test(name)) continue
      // Optional hints must not change which inputs the SPX loader accepts.
      try { prepareSizes(contents, name) } catch { /* keep the original bytes */ }
    }
    self.postMessage({contents}, Object.values(contents).map(file => file.buffer))
  } catch (error) {
    self.postMessage({error: error.message || String(error)})
  }
}
