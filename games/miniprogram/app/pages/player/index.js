const { getCanvas, clearCanvas, loadHost, loadGuest } = require('../../lib/wx-wasm')

Page({
  data: { status: '等待加载', detail: '' },

  async onReady() {
    let guest
    try {
      const canvas = await getCanvas()
      clearCanvas(canvas)
      this.setData({ status: 'Canvas 已初始化', detail: `${canvas.width} × ${canvas.height}` })

      const host = await loadHost('/wasm/ispx.wasm', '/wasm/ispx.wasm.link.json')
      host.instance.exports.main()
      this.setData({ status: 'Host 已启动', detail: 'ispx.wasm 已通过 WXWebAssembly 加载' })

      guest = await loadGuest(host.instance, '/wasm/game.wasm')
      this.setData({
        status: 'Guest 已加载',
        detail: 'game.wasm 与 Host 共享 memory 和 __indirect_function_table'
      })
      this._host = host.instance
      this._guest = guest
    } catch (error) {
      console.error('[go2wasm mini-program]', error)
      this.setData({ status: '加载失败', detail: String(error && error.stack || error) })
    }
  },

  onUnload() {
    if (this._guest && typeof this._guest.exports.__go2wasm_close === 'function') {
      try { this._guest.exports.__go2wasm_close() } catch (error) { console.warn(error) }
    }
  }
})
