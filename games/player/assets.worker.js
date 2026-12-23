// Keep ZIP inflation off the player thread. Only the selected project's
// assets travel back to the page. The guest comes from the chosen build mode.
importScripts('fflate.js')

self.onmessage = ({data}) => {
  try {
    const contents = fflate.unzipSync(new Uint8Array(data), {
      filter: entry => entry.name.startsWith('assets/') && !entry.name.endsWith('/')
    })
    if (!contents['assets/index.json']) throw Error('Missing SPX scene')
    self.postMessage({contents}, Object.values(contents).map(file => file.buffer))
  } catch (error) {
    self.postMessage({error: error.message || String(error)})
  }
}
