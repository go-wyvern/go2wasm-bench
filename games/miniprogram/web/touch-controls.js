(() => {
  'use strict'

  const canvas = document.getElementById('game-canvas')
  if (!canvas) return

  const ACTIONS = [
    ['up', '上'], ['down', '下'], ['left', '左'], ['right', '右'],
    ['space', 'Space'], ['actionA', 'A'], ['actionB', 'B'],
    ['actionC', 'C'], ['actionD', 'D']
  ]
  const DEFAULT_BINDINGS = {
    up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
    space: 'Space', actionA: 'KeyA', actionB: 'KeyB', actionC: 'KeyC', actionD: 'KeyD'
  }
  const LETTER_KEYS = Array.from({ length: 26 }, (_, index) => {
    const letter = String.fromCharCode(65 + index)
    return [`Key${letter}`, letter]
  })
  const KEY_OPTIONS = [
    ['ArrowUp', '↑ ArrowUp'], ['ArrowDown', '↓ ArrowDown'],
    ['ArrowLeft', '← ArrowLeft'], ['ArrowRight', '→ ArrowRight'],
    ['Space', 'Space'], ['Enter', 'Enter'], ['Escape', 'Esc'],
    ...LETTER_KEYS, ['ShiftLeft', 'Shift'], ['ControlLeft', 'Ctrl'], ['AltLeft', 'Alt']
  ]
  const STORAGE_KEY = 'go2wasm.runner.touch-controls.v2'
  const DEFAULT_LAYOUT_VERSION = 'touch-controls-v14'
  const JOYSTICK_SENSITIVITY_VERSION = 'pulse-v1'
  const DEFAULT_JOYSTICK_SENSITIVITY = 0.6
  const gameId = () => new URLSearchParams(location.search).get('gameId') || 'default'
  const runnerVersion = window.GO2WASM_RUNNER_VERSION || 'touch-controls-v1'
  const configuredPrefix = (window.GO2WASM_CDN && window.GO2WASM_CDN.engineBase) || ''
  const assetPrefix = configuredPrefix && !configuredPrefix.includes('your-cdn.example.com')
    ? (configuredPrefix.endsWith('/') ? configuredPrefix : configuredPrefix + '/') : ''
  const assetURL = name => `${assetPrefix}${name}?v=${encodeURIComponent(runnerVersion)}`

  let store = { profiles: {}, pointerModes: {}, layouts: {}, joystickSensitivities: {}, joystickModes: {} }
  try { store = { ...store, ...JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') } } catch {}
  if (store.layoutVersion !== DEFAULT_LAYOUT_VERSION) {
    store.layouts = {}
    store.layoutVersion = DEFAULT_LAYOUT_VERSION
  }
  if (store.joystickSensitivityVersion !== JOYSTICK_SENSITIVITY_VERSION) {
    store.joystickSensitivities = {}
    store.joystickSensitivityVersion = JOYSTICK_SENSITIVITY_VERSION
  }
  const profile = () => ({ ...DEFAULT_BINDINGS, ...(store.profiles[gameId()] || {}) })
  let bindings = profile()
  let pointerMode = store.pointerModes[gameId()] || 'off'
  let joystickSensitivity = Math.max(0.4, Math.min(1.4, Number(store.joystickSensitivities[gameId()] || DEFAULT_JOYSTICK_SENSITIVITY)))
  let joystickMode = store.joystickModes[gameId()] || 'joystick'
  let layout = store.layouts[gameId()] || null
  let capturingAction = null
  let layoutEditing = false
  let layoutDrag = null
  let runnerGames = []
  const activePointers = new Map()
  const cursor = { x: innerWidth / 2, y: innerHeight / 2 }
  let trackState = null
  let joystickActions = new Set()
  let joystickPointerId = null
  let joystickRepeatTimer = null
  const joystickPulseTimers = new Map()

  const style = document.createElement('style')
  style.textContent = `
    #runner-input-button{position:static;display:grid;place-items:center;width:40px;height:34px;margin:0;padding:0;border:0;border-left:1px solid rgba(45,55,72,.08);border-radius:0 18px 18px 0;background:transparent;box-shadow:none;color:#303846;text-align:center;cursor:pointer;z-index:1001}
    #runner-input-button:hover,#runner-input-button:focus-visible{background:rgba(15,23,42,.08);outline:none}
    #runner-touch-controls{position:fixed;inset:0;pointer-events:none;z-index:1000;touch-action:none}
    #runner-touch-controls[hidden],#runner-input-settings[hidden]{display:none}
    .runner-dpad{position:absolute;left:16px;bottom:32px;width:clamp(150px,20vw,320px);height:clamp(150px,20vw,320px);pointer-events:none}
    .runner-joystick-base{position:absolute;inset:0;border:1px solid rgba(255,255,255,.24);border-radius:50%;background:radial-gradient(circle at 50% 45%,rgba(90,109,157,.22),rgba(18,30,61,.18) 62%,rgba(10,18,39,.10));box-shadow:inset 0 0 0 8px rgba(255,255,255,.03),0 4px 10px rgba(0,0,0,.12);pointer-events:auto;touch-action:none;user-select:none;-webkit-user-select:none}
    .runner-joystick-base::after{content:"";position:absolute;inset:20%;border:1px solid rgba(255,255,255,.14);border-radius:50%;pointer-events:none}
    .runner-joystick-stick{position:absolute;left:50%;top:50%;width:42%;height:42%;border:1px solid rgba(255,255,255,.34);border-radius:50%;background:radial-gradient(circle at 35% 30%,rgba(126,148,203,.48),rgba(44,63,111,.46));box-shadow:0 3px 8px rgba(0,0,0,.16),inset 0 1px 2px rgba(255,255,255,.14);transform:translate(-50%,-50%);pointer-events:none}
    .runner-direction-pad{position:absolute;inset:0;pointer-events:none}
    .runner-pad-key{position:absolute;width:34%;height:34%;border:1px solid rgba(255,255,255,.3);border-radius:18px;background:rgba(40,55,94,.2);box-shadow:0 3px 8px rgba(0,0,0,.12),inset 0 1px 2px rgba(255,255,255,.1);backdrop-filter:blur(3px);color:#fff;font:700 clamp(17px,3vw,28px)/1 sans-serif;pointer-events:auto;touch-action:none;user-select:none;-webkit-user-select:none}
    .runner-pad-key[data-action=up]{left:33%;top:0}.runner-pad-key[data-action=down]{left:33%;bottom:0}.runner-pad-key[data-action=left]{left:0;top:33%}.runner-pad-key[data-action=right]{right:0;top:33%}
    .runner-pad-key:active,.runner-pad-key.is-pressed{background:rgba(49,91,234,.62);transform:scale(.95)}
    .runner-actions{position:absolute;right:16px;bottom:16px;width:clamp(210px,30vw,430px);height:clamp(170px,24vw,380px);pointer-events:none}
    .runner-action-key{position:absolute;width:clamp(42px,6vw,100px);height:clamp(42px,6vw,100px);border:1px solid rgba(255,255,255,.32);border-radius:50%;background:rgba(40,55,94,.24);box-shadow:0 4px 10px rgba(0,0,0,.14),inset 0 1px 2px rgba(255,255,255,.12);backdrop-filter:blur(3px);color:#fff;font:800 clamp(12px,2vw,26px)/1 sans-serif;pointer-events:auto;touch-action:none;user-select:none;-webkit-user-select:none}
    .runner-action-key[data-action=actionA]{right:2%;top:0}
    .runner-action-key[data-action=actionB]{right:23%;top:17%}
    .runner-action-key[data-action=actionC]{left:39%;bottom:0}
    .runner-action-key[data-action=actionD]{right:36%;top:46%}
    .runner-action-key[data-action=space]{right:0;bottom:25%;width:clamp(58px,8vw,126px);height:clamp(58px,8vw,126px);font-size:clamp(10px,1.5vw,18px);background:rgba(63,78,120,.28)}
    .runner-action-key:active,.runner-action-key.is-pressed{background:rgba(49,91,234,.78);transform:scale(.95)}
    #runner-trackpad{position:absolute;left:50%;bottom:10%;width:min(42vw,360px);height:min(23vh,180px);transform:translateX(-50%);border:1px dashed rgba(255,255,255,.65);border-radius:18px;background:rgba(18,30,61,.2);color:rgba(255,255,255,.72);font:14px/1 sans-serif;text-align:center;padding-top:12px;pointer-events:auto;touch-action:none;user-select:none;-webkit-user-select:none}
    #runner-input-settings{position:fixed;inset:0;z-index:1004;padding:56px 12px 12px;background:rgba(4,10,25,.54);display:flex;justify-content:flex-end;align-items:flex-start;font:14px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#15203d}
    .runner-input-panel{width:min(380px,calc(100vw - 24px));max-height:calc(100vh - 68px);overflow:auto;border-radius:18px;background:#fff;box-shadow:0 18px 60px rgba(0,0,0,.28);padding:18px}
    .runner-input-panel header{display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;font-size:19px;font-weight:700}
    .runner-input-panel header button{border:0;background:transparent;color:#15203d;font-size:26px;line-height:1;cursor:pointer}
    .runner-input-panel label{display:grid;gap:6px;margin:12px 0;color:#56627b;font-weight:600}
    .runner-input-panel select{width:100%;min-height:38px;border:1px solid #d5dceb;border-radius:9px;background:#fff;color:#15203d;padding:6px 9px;font:inherit}
    .runner-input-panel input[type=range]{width:100%;accent-color:#315bea}
    .runner-sensitivity-row{display:flex;align-items:center;gap:10px}
    .runner-sensitivity-row input{flex:1}
    .runner-sensitivity-value{min-width:44px;color:#315bea;font-weight:700;text-align:right}
    .runner-input-hint{margin:5px 0 12px;color:#6e7890;font-size:12px}
    .runner-binding{display:grid;grid-template-columns:42px 1fr 40px;align-items:center;gap:8px;margin:7px 0}
    .runner-binding strong{font-size:13px;color:#273553}
    .runner-binding button{min-height:36px;border:1px solid #d5dceb;border-radius:8px;background:#f7f9fd;color:#23345a;text-align:left;padding:5px 8px;font:12px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace;cursor:pointer}
    .runner-binding button.is-capturing{border-color:#315bea;background:#eef2ff;color:#315bea}
    .runner-binding select{min-height:36px;font-size:11px;padding:4px}
    .runner-input-actions{display:flex;gap:8px;margin-top:16px}
    .runner-input-actions button{flex:1;min-height:38px;border:0;border-radius:9px;background:#315bea;color:#fff;font-weight:700;cursor:pointer}
    .runner-input-actions button.secondary{background:#eef1f8;color:#42506e}
    .runner-input-actions button.layout-editing{background:#ef8b2c;color:#fff}
    .runner-input-toast{min-height:18px;margin-top:10px;color:#315bea;font-size:12px}
    #runner-touch-controls.layout-editing .runner-dpad,
    #runner-touch-controls.layout-editing .runner-action-key{outline:2px dashed rgba(49,91,234,.88);outline-offset:5px;cursor:grab}
    #runner-touch-controls.layout-editing .runner-dpad:active,
    #runner-touch-controls.layout-editing .runner-action-key:active{cursor:grabbing}
    @media(max-width:600px){#runner-input-button{right:154px}.runner-dpad{left:16px;bottom:32px}.runner-actions{right:16px;bottom:16px}.runner-binding{grid-template-columns:34px 1fr}.runner-binding select{grid-column:2}}
  `
  document.head.appendChild(style)

  const inputButton = document.createElement('button')
  inputButton.id = 'runner-input-button'
  inputButton.type = 'button'
  inputButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8.2a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6Zm8 3.8 2 1.1-1.8 3.1-2.1-.7a8 8 0 0 1-1.8 1.1l-.3 2.2h-3.6l-.3-2.2a8 8 0 0 1-1.8-1.1l-2.1.7-1.8-3.1 2-1.1a7.4 7.4 0 0 1 0-2.2l-2-1.1L8.2 5l2.1.7a8 8 0 0 1 1.8-1.1l.3-2.2H16l.3 2.2a8 8 0 0 1 1.8 1.1l2.1-.7L22 8.7l-2 1.1a7.4 7.4 0 0 1 0 2.2Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>'
  inputButton.title = '手柄设置'
  inputButton.setAttribute('aria-label', '手柄设置')
  const topActions = document.getElementById('runner-top-actions') || document.body
  topActions.appendChild(inputButton)

  const touchControls = document.createElement('div')
  touchControls.id = 'runner-touch-controls'
  touchControls.hidden = true
  touchControls.innerHTML = `
    <div class="runner-dpad" aria-label="方向摇杆">
      <div id="runner-joystick-base" class="runner-joystick-base" role="application" aria-label="拖动控制方向">
        <div id="runner-joystick-stick" class="runner-joystick-stick"></div>
      </div>
      <div class="runner-direction-pad" data-direction-pad hidden>
        <button class="runner-pad-key" data-action="up" aria-label="上">▲</button>
        <button class="runner-pad-key" data-action="left" aria-label="左">◀</button>
        <button class="runner-pad-key" data-action="right" aria-label="右">▶</button>
        <button class="runner-pad-key" data-action="down" aria-label="下">▼</button>
      </div>
    </div>
    <div class="runner-actions" aria-label="动作按键">
      <button class="runner-action-key" data-action="actionA" aria-label="A">A</button>
      <button class="runner-action-key" data-action="actionB" aria-label="B">B</button>
      <button class="runner-action-key" data-action="space" aria-label="Space">SPACE</button>
      <button class="runner-action-key" data-action="actionC" aria-label="C">C</button>
      <button class="runner-action-key" data-action="actionD" aria-label="D">D</button>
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
      <label>方向控制模式<select data-joystick-mode>
        <option value="joystick">摇杆</option>
        <option value="dpad">上下左右按键</option>
      </select></label>
      <label>摇杆灵敏度<div class="runner-sensitivity-row"><input data-sensitivity type="range" min="0.4" max="1.4" step="0.05"><output class="runner-sensitivity-value" data-sensitivity-value></output></div></label>
      <div class="runner-input-hint">数值越低，方向连点间隔越长，适合精细控制。</div>
      <div class="runner-input-hint">调整布局时可直接拖动摇杆或任意动作键。位置会按当前游戏保存。</div>
      <div class="runner-input-actions">
        <button type="button" data-toggle>显示手柄</button>
        <button type="button" class="secondary" data-layout-toggle>调整位置</button>
        <button type="button" class="secondary" data-reset>恢复默认</button>
      </div>
      <div class="runner-input-actions"><button type="button" data-save>保存到本地</button></div>
      <div class="runner-input-toast" data-toast></div>
    </div>
  `
  document.body.appendChild(settings)

  const gameSelect = settings.querySelector('[data-game]')
  const pointerSelect = settings.querySelector('[data-pointer]')
  const joystickModeSelect = settings.querySelector('[data-joystick-mode]')
  const sensitivityInput = settings.querySelector('[data-sensitivity]')
  const sensitivityValue = settings.querySelector('[data-sensitivity-value]')
  const bindingsBox = settings.querySelector('[data-bindings]')
  const toast = settings.querySelector('[data-toast]')
  const layoutToggle = settings.querySelector('[data-layout-toggle]')
  const trackpad = touchControls.querySelector('#runner-trackpad')
  const joystickBase = touchControls.querySelector('#runner-joystick-base')
  const joystickStick = touchControls.querySelector('#runner-joystick-stick')
  const directionPad = touchControls.querySelector('[data-direction-pad]')
  applyJoystickMode()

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
    store.joystickSensitivities[gameId()] = joystickSensitivity
    store.joystickModes[gameId()] = joystickMode
    if (layout) store.layouts[gameId()] = { ...layout }
    else delete store.layouts[gameId()]
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(store)) } catch {}
    toast.textContent = '已保存到本地'
  }
  function controlElements() {
    return [
      ['joystick', touchControls.querySelector('.runner-dpad')],
      ...Array.from(touchControls.querySelectorAll('.runner-action-key')).map(button => [button.dataset.action, button])
    ]
  }
  function applyControlPosition(element, position) {
    if (!element || !position) return
    element.style.position = 'fixed'
    element.style.left = `${position.x * 100}%`
    element.style.top = `${position.y * 100}%`
    element.style.right = 'auto'
    element.style.bottom = 'auto'
    element.style.transform = 'translate(-50%, -50%)'
  }
  function clearControlPosition(element) {
    if (!element) return
    element.style.position = ''
    element.style.left = ''
    element.style.top = ''
    element.style.right = ''
    element.style.bottom = ''
    element.style.transform = ''
  }
  function applyLayout() {
    for (const [id, element] of controlElements()) {
      if (layout && layout[id]) applyControlPosition(element, layout[id])
      else clearControlPosition(element)
    }
  }
  function setLayoutEditing(enabled) {
    layoutEditing = enabled
    touchControls.classList.toggle('layout-editing', enabled)
    layoutToggle.textContent = enabled ? '完成调整' : '调整位置'
    layoutToggle.classList.toggle('layout-editing', enabled)
    if (enabled) {
      setControlVisibility(true)
      settings.hidden = true
      applyLayout()
    } else {
      saveLocal()
    }
  }
  function beginLayoutDrag(event, element, id) {
    if (!layoutEditing) return
    event.preventDefault()
    event.stopPropagation()
    element.setPointerCapture?.(event.pointerId)
    const rect = element.getBoundingClientRect()
    layoutDrag = { id, element, pointerId: event.pointerId, offsetX: event.clientX - (rect.left + rect.width / 2), offsetY: event.clientY - (rect.top + rect.height / 2) }
  }
  function moveLayoutDrag(event) {
    if (!layoutDrag || event.pointerId !== layoutDrag.pointerId) return
    event.preventDefault()
    const element = layoutDrag.element
    const rect = element.getBoundingClientRect()
    const x = Math.max(rect.width / 2, Math.min(innerWidth - rect.width / 2, event.clientX - layoutDrag.offsetX))
    const y = Math.max(rect.height / 2, Math.min(innerHeight - rect.height / 2, event.clientY - layoutDrag.offsetY))
    layout = layout || {}
    layout[layoutDrag.id] = { x: x / innerWidth, y: y / innerHeight }
    applyControlPosition(element, layout[layoutDrag.id])
  }
  function endLayoutDrag(event) {
    if (!layoutDrag || event.pointerId !== layoutDrag.pointerId) return
    event.preventDefault()
    layoutDrag.element.releasePointerCapture?.(event.pointerId)
    layoutDrag = null
    saveLocal()
  }
  function releaseAllKeys() {
    for (const action of [...activePointers.keys()]) emitKey(action, false)
    for (const action of joystickActions) releaseJoystickPulse(action)
    activePointers.clear()
    joystickActions.clear()
    joystickPointerId = null
    clearJoystickRepeat()
    if (joystickStick) joystickStick.style.transform = 'translate(-50%,-50%)'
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
  function applyJoystickMode() {
    const dpad = joystickMode === 'dpad'
    joystickBase.hidden = dpad
    directionPad.hidden = !dpad
    joystickStick.style.transform = 'translate(-50%,-50%)'
    if (dpad) {
      joystickPointerId = null
      setJoystickActions(new Set())
    }
  }
  function bindControl(button) {
    const action = button.dataset.action
    button.addEventListener('pointerdown', event => {
      if (layoutEditing) return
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

  function setJoystickActions(next) {
    const changed = next.size !== joystickActions.size || Array.from(next).some(action => !joystickActions.has(action))
    for (const action of joystickActions) {
      if (!next.has(action)) releaseJoystickPulse(action)
    }
    for (const action of next) {
      if (!joystickActions.has(action)) pulseJoystickAction(action)
    }
    joystickActions = next
    if (changed) restartJoystickRepeat()
  }
  function releaseJoystickPulse(action) {
    const timer = joystickPulseTimers.get(action)
    if (timer !== undefined) clearTimeout(timer)
    joystickPulseTimers.delete(action)
    emitKey(action, false)
  }
  function pulseJoystickAction(action) {
    const oldTimer = joystickPulseTimers.get(action)
    if (oldTimer !== undefined) clearTimeout(oldTimer)
    emitKey(action, true)
    joystickPulseTimers.set(action, setTimeout(() => {
      joystickPulseTimers.delete(action)
      emitKey(action, false)
    }, 45))
  }
  function clearJoystickRepeat() {
    if (joystickRepeatTimer !== null) {
      clearInterval(joystickRepeatTimer)
      joystickRepeatTimer = null
    }
  }
  function restartJoystickRepeat() {
    clearJoystickRepeat()
    if (!joystickActions.size) return
    const delay = Math.round(360 / joystickSensitivity)
    joystickRepeatTimer = setInterval(() => {
      for (const action of joystickActions) pulseJoystickAction(action)
    }, delay)
  }
  function renderSensitivity() {
    sensitivityInput.value = String(joystickSensitivity)
    sensitivityValue.value = `${Math.round(joystickSensitivity * 100)}%`
    sensitivityValue.textContent = sensitivityValue.value
  }
  function updateJoystick(event) {
    const rect = joystickBase.getBoundingClientRect()
    const centerX = rect.left + rect.width / 2
    const centerY = rect.top + rect.height / 2
    const maxDistance = rect.width * .31
    const dx = event.clientX - centerX
    const dy = event.clientY - centerY
    const distance = Math.hypot(dx, dy) || 1
    const scale = Math.min(1, maxDistance / distance)
    const x = dx * scale
    const y = dy * scale
    joystickStick.style.transform = `translate(calc(-50% + ${x}px), calc(-50% + ${y}px))`
    const threshold = rect.width * .11
    const next = new Set()
    if (Math.abs(x) > threshold) next.add(x < 0 ? 'left' : 'right')
    if (Math.abs(y) > threshold) next.add(y < 0 ? 'up' : 'down')
    setJoystickActions(next)
  }
  joystickBase.addEventListener('pointerdown', event => {
    if (layoutEditing) return
    event.preventDefault()
    joystickPointerId = event.pointerId
    joystickBase.setPointerCapture?.(event.pointerId)
    updateJoystick(event)
  })
  joystickBase.addEventListener('pointermove', event => {
    if (event.pointerId !== joystickPointerId) return
    event.preventDefault()
    updateJoystick(event)
  })
  function endJoystick(event) {
    if (event.pointerId !== joystickPointerId) return
    event.preventDefault()
    joystickPointerId = null
    setJoystickActions(new Set())
    joystickStick.style.transform = 'translate(-50%,-50%)'
  }
  joystickBase.addEventListener('pointerup', endJoystick)
  joystickBase.addEventListener('pointercancel', endJoystick)

  for (const [id, element] of controlElements()) {
    element.addEventListener('pointerdown', event => beginLayoutDrag(event, element, id))
    element.addEventListener('pointermove', moveLayoutDrag)
    element.addEventListener('pointerup', endLayoutDrag)
    element.addEventListener('pointercancel', endLayoutDrag)
  }
  applyLayout()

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
  joystickModeSelect.addEventListener('change', () => {
    joystickMode = joystickModeSelect.value
    applyJoystickMode()
    saveLocal()
  })
  sensitivityInput.addEventListener('input', () => {
    joystickSensitivity = clamp(Number(sensitivityInput.value) || DEFAULT_JOYSTICK_SENSITIVITY, 0.4, 1.4)
    renderSensitivity()
  })
  settings.querySelector('[data-toggle]').addEventListener('click', () => setControlVisibility(touchControls.hidden))
  settings.querySelector('[data-reset]').addEventListener('click', () => {
    bindings = { ...DEFAULT_BINDINGS }
    pointerMode = 'off'
    joystickMode = 'joystick'
    joystickSensitivity = DEFAULT_JOYSTICK_SENSITIVITY
    layout = null
    applyLayout()
    pointerSelect.value = pointerMode
    joystickModeSelect.value = joystickMode
    applyJoystickMode()
    renderSensitivity()
    trackpad.hidden = true
    capturingAction = null
    renderBindings()
    saveLocal()
    toast.textContent = '已恢复默认配置'
  })
  settings.querySelector('[data-save]').addEventListener('click', saveLocal)
  layoutToggle.addEventListener('click', () => setLayoutEditing(!layoutEditing))
  settings.querySelector('[data-close]').addEventListener('click', () => { settings.hidden = true; capturingAction = null; releaseAllKeys() })
  settings.addEventListener('click', event => { if (event.target === settings) settings.hidden = true })
  inputButton.addEventListener('click', async () => {
    settings.hidden = false
    pointerSelect.value = pointerMode
    joystickModeSelect.value = joystickMode
    applyJoystickMode()
    renderSensitivity()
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
