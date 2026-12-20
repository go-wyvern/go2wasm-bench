// Size and time use the same commit axis and independent linear scales.
export function trends(panel, history, {t, esc, revision, duration, utc, bench}) {
  const byId = id => panel.querySelector('#'+id)
  const params = new URL(location.href)
  const packages = [...new Set(history.flatMap(r => r.packages.items.map(p => p.name)))].sort()
  const choices = new Map([
    ['run', t('Go single-file runs','Go 单文件运行')],
    ['examples', t('Standard library examples','标准库示例')],
    ['stdlib', t('Library imports and initialization','标准库包导入与初始化')],
    ...packages.map(name => ['pkg-'+name, name]),
  ])
  const subjects = [...choices].map(([key,name]) =>
    (key==='pkg-'+packages[0] ? `<optgroup label="${t('Open-source packages','开源包')}">` : '') +
    `<option value="${esc(key)}">${esc(name)}</option>`).join('') + (packages.length ? '</optgroup>' : '')
  const sizeLabel = t('Wasm size','Wasm 体积')
  const timeLabel = t('Run time','运行耗时')
  const missing = t('No measurement','未采集')
  const plot = (id,label) => `<div class="trend-plot" id="${id}">
    <h3>${label}</h3><div class="reading"></div>
    <svg role="img" aria-label="${label}"></svg>
  </div>`
  panel.innerHTML = `
    <div class="section-head">
      <h2>${t('Trends by commit','提交趋势')}</h2>
      <div class="trend-options">
        <select id="subject" aria-label="${t('Workload','测试对象')}">${subjects}</select>
        <select id="range" aria-label="${t('Commits','提交范围')}">
          <option value="12">${t('Last 12','最近 12 次')}</option>
          <option value="30">${t('Last 30','最近 30 次')}</option>
          <option value="all">${t('All commits','全部提交')}</option>
        </select>
      </div>
    </div>
    <div class="trend-pair">${plot('size-chart',sizeLabel)}${plot('time-chart',timeLabel)}</div>
    <div class="trend-focus">
      <div class="steps">
        <button id="older" aria-label="${t('Previous commit','上一个提交')}">←</button>
        <button id="newer" aria-label="${t('Next commit','下一个提交')}">→</button>
      </div>
      <div id="commit" aria-live="polite"></div>
      <a href="api/history.json">JSON ↓</a>
    </div>
    <p class="note details" id="method"></p>`
  const subject = byId('subject'), range = byId('range')
  if (choices.has(params.searchParams.get('workload'))) subject.value = params.searchParams.get('workload')
  if (['12','30','all'].includes(params.searchParams.get('range'))) range.value = params.searchParams.get('range')
  let points, selected, focus
  function read(report) {
    if (subject.value.startsWith('pkg-')) {
      const p = report.packages.items.find(p => 'pkg-'+p.name === subject.value)
      return {report, size:p?.bytes, time:p?.result==='pass' ? p.runMs : null, version:p?.version}
    }
    const s = report[subject.value]
    if (!s) return {report}
    return {report, size:s.medianBytes, time:s.medianRunMs, count:s.passed, timed:s.timed ?? s.passed}
  }
  function select(i) {
    selected = i
    const p = points[i], r = p.report
    for (const update of focus) update(i)
    const sample = p.version ? esc(p.version) : p.count == null ? '' :
      p.count+' '+t('passed','项通过') + (p.time == null ? '' : ' · '+p.timed+' '+t('timed','项计时'))
    const replayId = subject.value==='stdlib' ? r.stdlib?.replayId : r.replayId
    const replay = replayId && p.time != null ?
      `<a href="${bench}/actions/runs/${replayId}">${t('Remeasured','历史补测')} ↗</a>` : ''
    byId('commit').innerHTML = `${revision(r.sha)} <span>${utc(r.source)} UTC</span>
      <span>${esc(r.source.platform)}</span><span>${sample}</span>${replay}`
    byId('older').disabled = i===0
    byId('newer').disabled = i===points.length-1
  }

  function draw(id, key, isSize) {
    const box = byId(id)
    const svg = box.querySelector('svg')
    const values = points.map(p => p[key])
    const measured = values.filter(Number.isFinite)
    const width = Math.round(svg.clientWidth), height = 186
    const start = 70, end = width-30, top = 16, base = height-34
    const last = points.length-1
    const x = i => last ? start + (end-start)*i/last : (start+end)/2
    const unit = isSize ? (Math.max(...measured)>=1024 ? 'KiB' : 'B') : 'ms'
    const factor = unit==='KiB' ? 1024 : 1
    const low = measured.length ? Math.min(...measured)/factor : 0
    const high = measured.length ? Math.max(...measured)/factor : 1
    // Keep a visible range for flat series. Never draw a missing time at 0.
    const span = Math.max(high-low, high*0.002, 0.001)
    const floor = Math.max(0,(low+high)/2 - span*0.66)
    const ceiling = Math.max(high+span*0.16, floor+span*1.32)
    const y = v => base-(base-top)*(v/factor-floor)/(ceiling-floor)
    const precision = Math.max(0,Math.min(5,Math.ceil(-Math.log10((ceiling-floor)/4))+1))
    const axis = Array.from({length:5}, (_,i)=>{
      const v = floor+(ceiling-floor)*i/4
      const py = base-(base-top)*i/4
      return `<line x1="${start}" x2="${end}" y1="${py}" y2="${py}"/>
        <text x="${start-11}" y="${py+4}" text-anchor="end">${+v.toFixed(precision)}</text>`
    }).join('')
    const labelCount = Math.max(2, Math.floor((end-start)/65)+1)
    const visible = new Set(Array.from({length:labelCount}, (_,i)=>Math.round(i*last/(labelCount-1))))
    const labels = [...visible].map(i =>
      `<text x="${x(i)}" y="${base+23}" text-anchor="middle">${esc(points[i].report.sha.slice(0,7))}</text>`).join('')
    const format = v => !Number.isFinite(v) ? missing :
      isSize ? v.toLocaleString('en-US')+' B' : duration(v)
    let line = '', dots = ''
    for (let i=0; i<=last; i++) {
      const v = values[i]
      if (!Number.isFinite(v)) continue
      const join = i>0 && Number.isFinite(values[i-1]) &&
        (!points[i].version || points[i].version===points[i-1].version) &&
        (isSize || points[i].report.source.platform===points[i-1].report.source.platform)
      line += (join ? 'L' : 'M') + x(i)+' '+y(v)+' '
      dots += `<circle cx="${x(i)}" cy="${y(v)}" r="3.5"><title>${points[i].report.sha.slice(0,7)} · ${format(v)}</title></circle>`
    }
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`)
    svg.innerHTML = `${measured.length ? axis : ''}${labels}
      <path d="${line}" fill="none"/>${dots}
      <line class="guide" y1="${top}" y2="${base}"/><circle class="cursor" r="5"/>
      ${measured.length ? '' : `<text text-anchor="middle" x="${width/2}" y="80">${missing}</text>`}`
    const guide = svg.querySelector('.guide'), cursor = svg.querySelector('.cursor')
    function pointAt(event) {
      const px = event.clientX-svg.getBoundingClientRect().left
      const i = Math.min(last, Math.max(0, Math.round((px-start)*last/(end-start))))
      if (i !== selected) select(i)
    }
    svg.onpointermove = pointAt
    svg.onclick = event => { pointAt(event); share() }
    return i => {
      const v = values[i]
      guide.setAttribute('x1', x(i))
      guide.setAttribute('x2', x(i))
      cursor.style.display = Number.isFinite(v) ? '' : 'none'
      cursor.setAttribute('cx', x(i))
      if (Number.isFinite(v)) cursor.setAttribute('cy', y(v))
      const value = Number.isFinite(v) ?
        `${(v/factor).toFixed(isSize ? (factor===1 ? 0 : 2) : v<10 ? 3 : 2)} <small>${unit}</small>` : '—'
      box.querySelector('.reading').innerHTML = value +
        `<span>${!Number.isFinite(v) ? missing : factor>1 ? format(v) : ''}</span>`
    }
  }
  function paint() {
    if (!panel.clientWidth) return
    focus = [draw('size-chart','size',true), draw('time-chart','time',false)]
    select(selected)
  }
  function render() {
    points = history.slice(0,range.value==='all' ? history.length : Number(range.value)).reverse().map(read)
    const sha = params.searchParams.get('commit')
    selected = points.findIndex(p => p.report.sha === sha)
    if (selected<0) selected = points.length-1
    byId('method').textContent = (subject.value.startsWith('pkg-') ?
      t('Raw module size and median of three Check calls after one warm-up. ',
        '展示模块原始体积，Check 预热一次后测三次取中位数。') :
      subject.value==='stdlib' ?
      t('Medians across packages that passed a blank import and ran an empty main. ',
        '每个点取成功空导入并运行空 main 的标准库包的中位数。') :
      t('Each point shows medians across passing cases. One timed call per case. ',
        '每个点取通过用例的中位数，每个用例计时一次。')) +
      t('SDK time includes Wasm loading, initialization and execution. Go compilation is excluded. Runner load can affect times. Gaps denote missing data.',
        '运行耗时包含 SDK 加载、初始化和执行 Wasm，不含 Go 源码编译。机器负载会影响计时。缺少数据处留空。')
    paint()
  }
  function share() {
    params.searchParams.set('commit', points[selected].report.sha)
    for (const [key,control] of [['workload',subject],['range',range]]) {
      params.searchParams.set(key,control.value)
    }
    params.hash = 'trends'
    window.history.replaceState(null,'',params)
    const langLink = document.querySelector('.tools a')
    const other = new URL(params)
    other.searchParams.set('lang',new URL(langLink.href).searchParams.get('lang'))
    langLink.href = other.href
  }
  byId('older').onclick = () => { select(selected-1); share() }
  byId('newer').onclick = () => { select(selected+1); share() }
  subject.onchange = range.onchange = () => { render(); share() }
  render()
  new ResizeObserver(paint).observe(panel.querySelector('.trend-pair'))
}
