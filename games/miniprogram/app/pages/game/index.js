const catalog = require('../../data/games.js')
const config = require('../../config.js')

function findGame(options) {
  const requestedId = (options && (options.id || options.gameId || options.game)) || catalog.featured
  return catalog.games.find(item => item.id === String(requestedId)) || catalog.games[0]
}

Page({
  data: {
    game: {}, games: catalog.games, url: '', status: '', pickerOpen: false, gameButtonStyle: ''
  },
  onLoad(options) {
    this.game = findGame(options)
    this.setData({ game: this.game, gameButtonStyle: this.getGameButtonStyle() })
    this.loadGame(this.game)
    try {
      if (typeof wx.setDeviceOrientation === 'function') wx.setDeviceOrientation({ value: 'landscape' })
    } catch (error) { console.warn('[go2wasm] landscape unavailable', error) }
  },
  getGameButtonStyle() {
    try {
      const menu = wx.getMenuButtonBoundingClientRect()
      const info = wx.getSystemInfoSync()
      const size = Math.min(menu.height || 32, 42)
      const right = Math.max(info.windowWidth - menu.left + 8, size + 12)
      return `top:${menu.top}px;right:${right}px;width:${size}px;height:${size}px;line-height:${size}px;`
    } catch (error) { return 'top:18px;right:112px;width:36px;height:36px;line-height:36px;' }
  },
  runnerUrl(game) {
    const base = config.runnerBase
    if (!base || base.includes('your-cdn.example.com')) return ''
    const version = config.runnerVersion ? `?v=${encodeURIComponent(config.runnerVersion)}&` : '?'
    return `${base}${base.endsWith('/') ? '' : '/'}index.html${version}gameId=${encodeURIComponent(game.id)}`
  },
  loadGame(game) {
    const url = this.runnerUrl(game)
    if (!url) {
      this.setData({ game, url: '', status: '请先在 app/config.js 配置 runnerBase（HTTPS runner 地址）' })
      return
    }
    this.setData({ game, url, status: '' })
  },
  toggleGamePicker() { this.setData({ pickerOpen: !this.data.pickerOpen }) },
  closeGamePicker() { this.setData({ pickerOpen: false }) },
  noop() {},
  selectGame(event) {
    const id = event.currentTarget.dataset.id
    const game = catalog.games.find(item => item.id === String(id))
    if (!game) return
    this.game = game
    this.setData({ game, url: '', pickerOpen: false, status: '' }, () => setTimeout(() => this.loadGame(game), 40))
  },
  onMessage(event) {
    const payload = event && event.detail && event.detail.data
    const last = Array.isArray(payload) ? payload[payload.length - 1] : payload
    if (last && last.type === 'gameError') this.setData({ status: String((last.data && last.data.error) || last.data) })
  },
  onError(event) {
    console.error('[go2wasm web-view]', event)
    this.setData({ status: '游戏页面加载失败' })
  },
  onUnload() {
    try {
      if (typeof wx.setDeviceOrientation === 'function') wx.setDeviceOrientation({ value: 'portrait' })
    } catch (error) {}
  }
})
