// One Godot canvas and compiled application per player. SPX keeps them alive
// between stopGame and initGame, which also removes the old project's files.
// A replacement guest must wait for the previous SPX runtime reset callback.
export function createSession(screen) {
  let current

  function discard(engine) {
    if (current === engine) current = null
    engine.owner = null
    engine.frame.remove()
  }

  function close() {
    if (current) discard(current)
  }

  function release(run, broken = false) {
    const engine = current
    if (!engine || engine.owner?.run !== run) return
    if (broken || !engine.ready) return discard(engine)
    // Detach callbacks first. stopGame itself sends an onGameExit event.
    engine.owner = null
    // An inert iframe can still receive keyboard input if already focused.
    if (document.activeElement === engine.frame) engine.frame.blur()
    engine.frame.inert = true
    const win = engine.frame.contentWindow
    engine.stopping = (async () => {
      let timer
      try {
        // A paused dispatcher cannot deliver the runtime reset. Use our
        // pause state because 4.0.4's isGamePaused omits the output pointer.
        if (run.paused) win.resumeGame()
        await Promise.race([
          win.stopGame(),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(Error('SPX stop timed out')), 3000)
          })
        ])
      } catch (error) {
        console.warn('Discarding SPX after failed stop', error)
        discard(engine)
      } finally {
        clearTimeout(timer)
      }
    })()
  }

  async function acquire(run, options) {
    const {signal} = run.controller
    if (current?.stopping) await current.stopping
    signal.throwIfAborted()
    const {key, urls, config, onProgress, onReuse} = options
    if (current?.ready && current.key === key && !current.owner) {
      current.owner = {run, options}
      run.frame = current.frame
      run.frame.inert = false
      onReuse()
      return run.frame.contentWindow
    }

    close()
    const frame = run.frame = document.createElement('iframe')
    const engine = current = {key, frame, owner: {run, options}}
    frame.title = 'SPX'
    frame.allow = 'autoplay'
    try {
      await new Promise((resolve, reject) => {
        frame.onload = resolve
        frame.onerror = () => reject(Error('Could not load SPX runner'))
        signal.addEventListener('abort', () => reject(signal.reason), {once:true})
        frame.src = 'runner.html'
        screen.append(frame)
      })
      signal.throwIfAborted()
      const win = frame.contentWindow
      function fail(error) {
        const owner = engine.owner
        discard(engine)
        owner?.options.onError(error instanceof Error ? error : Error(String(error)))
      }
      win.onGameError(fail)
      win.onEngineCrash(fail)
      win.onGameExit(code => engine.owner?.options.onExit(code))
      win.document.getElementById('game-canvas').addEventListener('webglcontextlost', () => fail(Error('Lost WebGL context')))
      const progress = e => onProgress(e.detail.progress)
      win.addEventListener('onProgress', progress)
      await win.initEngine(urls, config)
      win.removeEventListener('onProgress', progress)
      signal.throwIfAborted()
      engine.ready = true
      return win
    } catch (error) {
      discard(engine)
      throw error
    }
  }

  return {acquire, release, close}
}
