// Attach after startGame installs the SPX dispatcher. As in browser/measure.cjs, count at most one
// submission to the canvas per completed SPX update. Require a new Guest
// tick as well, so a paused script or the idle engine cannot inflate FPS.
export function monitorFrames(win, onDraw, onUpdate) {
  const canvas = win.document.getElementById('game-canvas')
  const gl = canvas?.getContext('webgl2') || canvas?.getContext('webgl')
  if (!gl || typeof win.gdspx_dispatch !== 'function') {
    throw new Error('SPX frame monitor requires a running WebGL engine')
  }

  let pending = false
  let lastGuest = win.ispx_guest_updates || 0
  let output = gl.getParameter(gl.FRAMEBUFFER_BINDING) === null
  const undo = []

  // WebGL methods normally live on the prototype. Restore the exact
  // previous binding without overwriting a newer engine's callbacks.
  function wrap(obj, name, after) {
    const original = obj[name]
    if (typeof original !== 'function') return
    const own = Object.hasOwn(obj, name)
    function wrapped(...args) {
      const result = original.apply(this, args)
      after(args)
      return result
    }
    obj[name] = wrapped
    undo.push(() => {
      if (obj[name] !== wrapped) return
      if (own) obj[name] = original
      else delete obj[name]
    })
  }

  function cleanup() {
    while (undo.length) undo.pop()()
  }

  function draw() {
    if (!pending || !output) return
    pending = false
    const guest = win.ispx_guest_updates
    if (!(guest > 0) || guest === lastGuest || win.ispx_guest_error) return
    lastGuest = guest
    if (win.document.hidden || gl.isContextLost()) return
    onDraw(performance.now())
  }

  try {
    wrap(win, 'gdspx_dispatch', ([event]) => {
      if (event !== 'OnEngineUpdate') return
      pending = true
      if (!win.document.hidden && !win.ispx_guest_error) onUpdate?.()
    })
    wrap(gl, 'bindFramebuffer', ([target, fb]) => {
      if (target !== gl.READ_FRAMEBUFFER) output = fb == null
    })
    for (const method of ['drawArrays', 'drawElements', 'drawElementsInstanced', 'drawArraysInstanced', 'blitFramebuffer']) {
      wrap(gl, method, draw)
    }
  } catch (error) {
    cleanup()
    throw error
  }
  return cleanup
}
