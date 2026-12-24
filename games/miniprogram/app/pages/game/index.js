const catalog = require('../../data/games.js')
const { getCanvas, clearCanvas, loadHost, loadGuest, loadGameAssets, attachGuest, startGame, stopGame: stopHostGame } = require('../../lib/wx-wasm')

Page({
  data: { game: {}, paused: false, status: '正在加载游戏…' },
  onLoad(options) {
    this.game = catalog.games.find(item => item.id === options.id) || catalog.games[0]
    this.setData({ game: this.game })
    try { wx.setDeviceOrientation({ value: 'landscape' }) } catch (error) { console.warn('[go2wasm] landscape unavailable', error) }
    try { wx.setNavigationBarHidden({ hidden: true }) } catch (error) {}
  },
  async onReady() {
    try {
      const canvas = await getCanvas()
      clearCanvas(canvas)
      this.setData({ status: '正在加载 Host…' })
      this.host = await loadHost('/wasm/ispx.wasm', '/wasm/ispx.wasm.link.json')
      this.host.instance.exports.main()
      this.setData({ status: '正在加载 Guest…' })
      this.guest = await loadGuest(this.host.instance, this.game.guest)
      this.setData({ status: '正在加载游戏资源…' })
      const files = await loadGameAssets(`/assets/games/${this.game.id}.zip`)
      if (!files['assets/index.json']) throw new Error('游戏资源缺少 assets/index.json')
      attachGuest(this.host.instance, this.guest, files)
      startGame(this.host)
      this.setData({ status: '' })
    } catch (error) {
      console.error('[go2wasm game]', error)
      this.setData({ status: `加载失败：${error && error.message || error}` })
    }
  },
  togglePause() { this.setData({ paused: !this.data.paused, status: this.data.paused ? '' : '已暂停' }) },
  stopGame() { try { stopHostGame() } catch (error) { console.warn('[go2wasm] stop failed', error) }; this.setData({ status: '游戏已停止' }) },
  exitGame() { try { stopHostGame() } catch (error) {}; try { wx.setNavigationBarHidden({ hidden: false }); wx.setDeviceOrientation({ value: 'portrait' }) } catch (error) {} wx.reLaunch({ url: '/pages/player/index' }) },
  onUnload() { if (this.guest && this.guest.exports.__go2wasm_close) { try { this.guest.exports.__go2wasm_close() } catch (error) {} } }
})
