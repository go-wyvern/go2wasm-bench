(() => {
  'use strict'

  const canvas = document.getElementById('game-canvas')
  if (!canvas) return

  const ACTIONS = [
    ['up', '上'], ['down', '下'], ['left', '左'], ['right', '右'],
    ['actionA', 'A'], ['actionB', 'B']
  ]
  const DEFAULT_BINDINGS = {
    up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
    actionA: 'Space', actionB: 'KeyZ'
  }
  const KEY_OPTIONS = [
    ['ArrowUp', '↑ ArrowUp'], ['ArrowDown', '↓ ArrowDown'],
    ['ArrowLeft', '← ArrowLeft'], ['ArrowRight', '→ ArrowRight'],
    ['Space', 'Space'], ['Enter', 'Enter'], ['Escape', 'Esc'],
    ['KeyZ', 'Z'], ['KeyX', 'X'], ['KeyA', 'A'], ['KeyS', 'S'],
    ['KeyD', 'D'], ['KeyW', 'W'], ['KeyE', 'E'],
    ['ShiftLeft', 'Shift'], ['ControlLeft', 'Ctrl']
  ]
  const STORAGE_KEY = 'go2wasm.runner.touch-controls.v1'
  const gameId = () => new URLSearchParams(location.search).get('gameId') || 'default'
  const runnerVersion = window.GO2WASM_RUNNER_VERSION || 'touch-controls-v1'
  const configuredPrefix = (window.GO2WASM_CDN && window.GO2WASM_CDN.engineBase) || ''
  const assetPrefix = configuredPrefix && !configuredPrefix.includes('your-cdn.example.com')
    ? (configuredPrefix.endsWith('/') ? configuredPrefix : configuredPrefix + '/') : ''
  const assetURL = name => `${assetPrefix}${name}?v=${encodeURIComponent(runnerVersion)}`

  let store = { profiles: {}, pointerModes: {} }
  try { store = { ...store, ...JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') } } catch {}
  const profile = () => ({ ...DEFAULT_BINDINGS, ...(store.profiles[gameId()] || {}) })
  let bindings = profile()
  let pointerMode = store.pointerModes[gameId()] || 'off'
  let capturingAction = null
  let runnerGames = []
  const activePointers = new Map()
  const cursor = { x: innerWidth / 2, y: innerHeight / 2 }
  let trackState = null

  const style = document.createElement('style')
  style.textContent = `
    #runner-input-button{position:fixed;top:8px;right:154px;width:34px;height:34px;padding:0;border:1px solid rgba(255,255,255,.42);border-radius:50%;background:rgba(48,48,52,.82);box-shadow:0 1px 5px rgba(0,0,0,.24);color:#fff;font-size:17px;line-height:32px;text-align:center;cursor:pointer;z-index:1001}
    #runner-touch-controls{position:fixed;inset:0;pointer-events:none;z-index:1000;touch-action:none}
    #runner-touch-controls[hidden],#runner-input-settings[hidden]{display:none}
    .runner-dpad{position:absolute;left:clamp(16px,5vw,54px);bottom:clamp(18px,7vh,56px);width:clamp(132px,22vw,210px);height:clamp(132px,22vw,210px);pointer-events:none}
    .runner-pad-key{position:absolute;width:34%;height:34%;border:1px solid rgba(255,255,255,.5);border-radius:18px;background:rgba(18,30,61,.62);box-shadow:0 3px 12px rgba(0,0,0,.2);color:#fff;font:700 clamp(17px,3vw,28px)/1 sans-serif;pointer-events:auto;touch-action:none;user-select:none;-webkit-user-select:none}
    .runner-pad-key:active,.runner-pad-key.is-pressed{background:rgba(49,91,234,.84);transform:scale(.95)}
    .runner-pad-key[data-action=up]{left:33%;top:0}.runner-pad-key[data-action=down]{left:33%;bottom:0}.runner-pad-key[data-action=left]{left:0;top:33%}.runner-pad-key[data-action=right]{right:0;top:33%}
    .runner-actions{position:absolute;right:clamp(16px,5vw,54px);bottom:clamp(22px,8vh,64px);display:flex;gap:clamp(10px,2vw,22px);align-items:flex-end;pointer-events:none}
    .runner-action-key{width:clamp(54px,9vw,90px);height:clamp(54px,9vw,90px);border:1px solid rgba(255,255,255,.54);border-radius:50%;background:rgba(18,30,61,.68);box-shadow:0 3px 14px rgba(0,0,0,.24);color:#fff;font:800 clamp(18px,3vw,30px)/1 sans-serif;pointer-events:auto;touch-action:none;user-select:none;-webkit-user-select:none}
    .runner-action-key:active,.runner-action-key.is-pressed{background:rgba(49,91,234,.9);transform:scale(.95)}
    #runner-trackpad{position:absolute;left:50%;bottom:10%;width:min(42vw,360px);height:min(23vh,180px);transform:translateX(-50%);border:1px dashed rgba(255,255,255,.65);border-radius:18px;background:rgba(18,30,61,.2);color:rgba(255,255,255,.72);font:14px/1 sans-serif;text-align:center;padding-top:12px;pointer-events:auto;touch-action:none;user-select:none;-webkit-user-select:none}
    #runner-input-settings{position:fixed;inset:0;z-index:1004;padding:56px 12px 12px;background:rgba(4,10,25,.54);display:flex;justify-content:flex-end;align-items:flex-start;font:14px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#15203d}
    .runner-input-panel{width:min(380px,calc(100vw - 24px));max-height:calc(100vh - 68px);overflow:auto;border-radius:18px;background:#fff;box-shadow:0 18px 60px rgba(0,0,0,.28);padding:18px}
    .runner-input-panel header{display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;font-size:19px;font-weight:700}
    .runner-input-panel header button{border:0;background:transparent;color:#15203d;font-size:26px;line-height:1;cursor:pointer}
    .runner-input-panel label{display:grid;gap:6px;margin:12px 0;color:#56627b;font-weight:600}
    .runner-input-panel select{width:100%;min-height:38px;border:1px solid #d5dceb;border-radius:9px;background:#fff;color:#15203d;padding:6px 9px;font:inherit}
    .runner-input-hint{margin:5px 0 12px;color:#6e7890;font-size:12px}
    .runner-binding{display:grid;grid-template-columns:42px 1fr 40px;align-items:center;gap:8px;margin:7px 0}
    .runner-binding strong{font-size:13px;color:#273553}
    .runner-binding button{min-height:36px;border:1px solid #d5dceb;border-radius:8px;background:#f7f9fd;color:#23345a;text-align:left;padding:5px 8px;font:12px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace;cursor:pointer}
    .runner-binding button.is-capturing{border-color:#315bea;background:#eef2ff;color:#315bea}
    .runner-binding select{min-height:36px;font-size:11px;padding:4px}
    .runner-input-actions{display:flex;gap:8px;margin-top:16px}
    .runner-input-actions button{flex:1;min-height:38px;border:0;border-radius:9px;background:#315bea;color:#fff;font-weight:700;cursor:pointer}
    .runner-input-actions button.secondary{background:#eef1f8;color:#42506e}
    .runner-input-toast{min-height:18px;margin-top:10px;color:#315bea;font-size:12px}
    @media(max-width:600px){#runner-input-button{right:154px}.runner-dpad{left:14px;bottom:42px}.runner-actions{right:14px;bottom:48px}.runner-binding{grid-template-columns:34px 1fr}.runner-binding select{grid-column:2}}
  `
  document.head.appendChild(style)

  const inputButton = document.createElement('button')
  inputButton.id = 'runner-input-button'
  inputButton.type = 'button'
  inputButton.textContent = '🎮'
  inputButton.title = '手柄设置'
  inputButton.setAttribute('aria-label', '手柄设置')
  document.body.appendChild(inputButton)

  const touchControls = document.createElement('div')
  touchControls.id = 'runner-touch-controls'
  touchControls.hidden = true
  touchControls.innerHTML = `
    <div class="runner-dpad">
      <button class="runner-pad-key" data-action="up" aria-label="上">▲</button>
      <button class="runner-pad-key" data-action="left" aria-label="左">◀</button>
      <button class="runner-pad-key" data-action="right" aria-label="右">▶</button>
      <button class="runner-pad-key" data-action="down" aria-label="下">▼</button>
    </div>
    <div class="runner-actions">
      <button class="runner-action-key" data-action="actionB" aria-label="B">B</button>
      <button class="runner-action-key" data-action="actionA" aria-label="A">A</button>
    </div>
    <div id="runner-trackpad" hidden>触控板</div>
  `
  document.body.appendChild(touchControls)

  const settings = document.createElement('div')
  settings.id = 'runner-input-settings'
  settings.hidden = true
  settings.innerHTML = `
    <div class="runner-input-panel" role="dialog" aria-label="手柄设置">
      <header><span>手柄设置</span><button type="button" data-close aria-label="关闭">×</button></header>
      <label>当前游戏<select data-game></select></label>
      <div class="runner-input-hint">点击左侧按键名称后，可用实体键盘重新绑定。也可以直接从右侧列表选择。</div>
      <div data-bindings></div>
      <label>虚拟鼠标模式<select data-pointer>
        <option value="off">关闭</option>
        <option value="mouse">虚拟鼠标</option>
        <option value="drag">拖动模式</option>
      </select></label>
      <div class="runner-input-actions">
        <button type="button" data-toggle>显示手柄</button>
        <button type="button" class="secondary" data-reset>恢复默认</button>
      </div>
      <div class="runner-input-actions"><button type="button" data-save>保存到本地</button></div>
      <div class="runner-input-toast" data-toast></div>
    </div>
  `
  document.body.appendChild(settings)

  const gameSelect = settings.querySelector('[data-game]')
  const pointerSelect = settings.querySelector('[data-pointer]')
  const bindingsBox = settings.querySelector('[data-bindings]')
  const toast = settings.querySelector('[data-toast]')
  const trackpad = touchControls.querySelector('#runner-trackpad')

  function keyLabel(code) {
    return (KEY_OPTIONS.find(item => item[0] === code) || [code, code])[1]
  }
  function codeToKey(code) {
    if (code === 'Space') return ' '
    if (code.startsWith('Key')) return code.slice(3).toLowerCase()
    if (code === 'Escape') return 'Escape'
    if (code === 'ShiftLeft') return 'Shift'
    if (code === 'ControlLeft') return 'Control'
    return code
  }
  function saveLocal() {
    store.profiles[gameId()] = { ...bindings }
    store.pointerModes[gameId()] = pointerMode
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(store)) } catch {}
    toast.textContent = '已保存到本地'
  }
  function releaseAllKeys() {
    for (const action of [...activePointers.keys()]) emitKey(action, false)
    activePointers.clear()
    touchControls.querySelectorAll('.is-pressed').forEach(button => button.classList.remove('is-pressed'))
  }
  function emitKey(action, pressed) {
    const code = bindings[action]
    if (!code) return
    canvas.focus({ preventScroll: true })
    canvas.dispatchEvent(new KeyboardEvent(pressed ? 'keydown' : 'keyup', {
      bubbles: true, cancelable: true, code, key: codeToKey(code),
      repeat: false, composed: true
    }))
  }
  function setControlVisibility(visible) {
    touchControls.hidden = !visible
    if (!visible) releaseAllKeys()
    settings.querySelector('[data-toggle]').textContent = visible ? '隐藏手柄' : '显示手柄'
  }
  function bindControl(button) {
    const action = button.dataset.action
    button.addEventListener('pointerdown', event => {
      event.preventDefault()
      button.setPointerCapture?.(event.pointerId)
      let pointers = activePointers.get(action)
      if (!pointers) activePointers.set(action, pointers = new Set())
      pointers.add(event.pointerId)
      button.classList.add('is-pressed')
      if (pointers.size === 1) emitKey(action, true)
    })
    const release = event => {
      event.preventDefault()
      const pointers = activePointers.get(action)
      if (!pointers) return
      pointers.delete(event.pointerId)
      if (!pointers.size) {
        activePointers.delete(action)
        button.classList.remove('is-pressed')
        emitKey(action, false)
      }
    }
    button.addEventListener('pointerup', release)
    button.addEventListener('pointercancel', release)
  }
  touchControls.querySelectorAll('[data-action]').forEach(bindControl)

  function renderBindings() {
    bindingsBox.replaceChildren()
    for (const [action, label] of ACTIONS) {
      const row = document.createElement('div')
      row.className = 'runner-binding'
      const title = document.createElement('strong')
      title.textContent = label
      const capture = document.createElement('button')
      capture.type = 'button'
      capture.dataset.action = action
      capture.textContent = capturingAction === action ? '请按键…' : keyLabel(bindings[action])
      if (capturingAction === action) capture.classList.add('is-capturing')
      capture.addEventListener('click', () => {
        capturingAction = capturingAction === action ? null : action
        renderBindings()
      })
      const select = document.createElement('select')
      select.setAttribute('aria-label', `${label}键位`)
      for (const [code, text] of KEY_OPTIONS) {
        const option = document.createElement('option')
        option.value = code
        option.textContent = text
        option.selected = code === bindings[action]
        select.appendChild(option)
      }
      select.addEventListener('change', () => { bindings[action] = select.value; renderBindings() })
      row.append(title, capture, select)
      bindingsBox.appendChild(row)
    }
  }
  window.addEventListener('keydown', event => {
    if (!capturingAction) return
    event.preventDefault()
    event.stopPropagation()
    bindings[capturingAction] = event.code || event.key
    capturingAction = null
    renderBindings()
  }, true)

  function renderGames() {
    const current = gameId()
    gameSelect.replaceChildren()
    const list = runnerGames.length ? runnerGames : [{ id: current, name: current }]
    for (const game of list) {
      const option = document.createElement('option')
      option.value = game.id
      option.textContent = game.name || game.id
      option.selected = String(game.id) === String(current)
      gameSelect.appendChild(option)
    }
  }
  async function loadGames() {
    if (runnerGames.length) return
    try {
      const response = await fetch(assetURL('games.json'))
      if (response.ok) runnerGames = await response.json()
    } catch {}
    renderGames()
  }
  gameSelect.addEventListener('change', () => {
    saveLocal()
    const id = gameSelect.value
    if (typeof window.navigateToGame === 'function') window.navigateToGame(id)
    else location.href = '?gameId=' + encodeURIComponent(id)
  })
  pointerSelect.addEventListener('change', () => {
    pointerMode = pointerSelect.value
    trackpad.hidden = pointerMode === 'off'
  })
  settings.querySelector('[data-toggle]').addEventListener('click', () => setControlVisibility(touchControls.hidden))
  settings.querySelector('[data-reset]').addEventListener('click', () => {
    bindings = { ...DEFAULT_BINDINGS }
    pointerMode = 'off'
    pointerSelect.value = pointerMode
    trackpad.hidden = true
    capturingAction = null
    renderBindings()
    saveLocal()
    toast.textContent = '已恢复默认配置'
  })
  settings.querySelector('[data-save]').addEventListener('click', saveLocal)
  settings.querySelector('[data-close]').addEventListener('click', () => { settings.hidden = true; capturingAction = null; releaseAllKeys() })
  settings.addEventListener('click', event => { if (event.target === settings) settings.hidden = true })
  inputButton.addEventListener('click', async () => {
    settings.hidden = false
    pointerSelect.value = pointerMode
    trackpad.hidden = pointerMode === 'off'
    renderBindings()
    await loadGames()
  })

  function emitMouse(type, x, y, buttons = 0) {
    canvas.dispatchEvent(new MouseEvent(type, {
      bubbles: true, cancelable: true, composed: true,
      clientX: x, clientY: y, screenX: x, screenY: y,
      button: 0, buttons
    }))
  }
  function clamp(value, min, max) { return Math.max(min, Math.min(max, value)) }
  trackpad.addEventListener('pointerdown', event => {
    if (pointerMode === 'off') return
    event.preventDefault()
    trackpad.setPointerCapture?.(event.pointerId)
    trackState = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false }
    if (pointerMode === 'drag') { emitMouse('mousedown', cursor.x, cursor.y, 1) }
  })
  trackpad.addEventListener('pointermove', event => {
    if (!trackState || trackState.id !== event.pointerId || pointerMode === 'off') return
    event.preventDefault()
    const dx = event.clientX - trackState.x
    const dy = event.clientY - trackState.y
    if (Math.abs(dx) + Math.abs(dy) > 3) trackState.moved = true
    trackState.x = event.clientX
    trackState.y = event.clientY
    cursor.x = clamp(cursor.x + dx * 1.5, 0, innerWidth)
    cursor.y = clamp(cursor.y + dy * 1.5, 0, innerHeight)
    emitMouse('mousemove', cursor.x, cursor.y, pointerMode === 'drag' ? 1 : 0)
  })
  function endTrack(event) {
    if (!trackState || trackState.id !== event.pointerId) return
    event.preventDefault()
    if (pointerMode === 'mouse' && !trackState.moved) {
      emitMouse('mousedown', cursor.x, cursor.y, 1)
      emitMouse('mouseup', cursor.x, cursor.y, 0)
      emitMouse('click', cursor.x, cursor.y, 0)
    } else if (pointerMode === 'drag') {
      emitMouse('mouseup', cursor.x, cursor.y, 0)
    }
    trackState = null
  }
  trackpad.addEventListener('pointerup', endTrack)
  trackpad.addEventListener('pointercancel', endTrack)

  window.addEventListener('blur', releaseAllKeys)
  document.addEventListener('visibilitychange', () => { if (document.hidden) releaseAllKeys() })
  window.addEventListener('resize', () => { cursor.x = innerWidth / 2; cursor.y = innerHeight / 2 })

  renderBindings()
  pointerSelect.value = pointerMode
  trackpad.hidden = pointerMode === 'off'
  const touchDevice = navigator.maxTouchPoints > 0 || 'ontouchstart' in window
  if (touchDevice) setControlVisibility(true)
})()
