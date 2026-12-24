App({
  onLaunch() {
    wx.onError(error => console.error('[go2wasm]', error))
  }
})
