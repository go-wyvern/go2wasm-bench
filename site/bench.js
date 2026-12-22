const $ = id => document.getElementById(id)
const root = $('root')
const url = new URL(location.href)
const games = document.body.classList.contains('games-page')
const lang = url.searchParams.get('lang') === 'zh' || (!url.searchParams.has('lang') && navigator.language.startsWith('zh')) ? 'zh' : 'en'
const t = (en, zh) => lang === 'zh' ? zh : en
const bench = 'https://github.com/go-wyvern/go2wasm-bench'
const compiler = 'https://github.com/go-wyvern/go2wasm'
const docs = 'https://go-wyvern.github.io/go2wasm/' + t('','zh-CN/')
const home = './?lang=' + lang
const gameLink = 'games.html?lang=' + lang
const esc = v => String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const duration = n => n == null ? '—' : ms(n)+' ms'
const kib = n => n == null ? '—' : n < 1024 ? n+' B' : (n/1024).toFixed(1)+' KiB'
const bytes = n => n == null ? '—' : `<span title="${n.toLocaleString(lang)} B">${kib(n)}</span>`
const ms = n => n == null ? '—' : n.toFixed(n < 10 ? 3 : 2)
function median(values) {
  const a = values.filter(Number.isFinite).sort((a,b) => a-b)
  return a.length ? (a[(a.length-1)>>1] + a[a.length>>1])/2 : null
}
function stat(name, value, unit, note, ratio) {
  const line = ratio == null ? '' : `<div class="progress"><i style="width:${100*ratio}%"></i></div>`
  return `<div class="stat"><h3>${name}</h3><div class="big">${value} <small>${unit}</small></div><p class="note">${note}</p>${line}</div>`
}
function table(head, rows) {
  return `<div class="scroll" tabindex="0"><table><thead><tr>${head.map(x=>`<th scope="col">${x}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(row=>`<tr>${row.map(x=>`<td>${x}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
}
function revision(sha) {
  return `<a href="${compiler}/commit/${esc(sha)}">${esc(sha.slice(0,7))}</a>`
}
function status(label) {
  if (label === 'ok' || label === 'pass') return `<span class="tag">${t('Pass','通过')}</span>`
  if (!label) return '—'
  if (label === 'not_run') return t('Not run','未运行')
  return `<span class="tag fail">${esc(label)}</span>`
}
async function data(name) {
  const res = await fetch('api/'+name+'.json')
  if (!res.ok) throw new Error(name + ' ' + res.status)
  return res.json()
}
document.documentElement.lang = t('en','zh-CN')
const title = games ? t('SPX game benchmarks','SPX 游戏基准测试') : t('Compiler benchmarks','编译器基准测试')
document.title = title + ' · go2wasm'
const other = new URL(location.href)
other.searchParams.set('lang', t('zh','en'))
$('nav').innerHTML = `<a class="logo" href="${home}"><img src="mark.svg" alt="">go2wasm <span>Bench</span></a>
  <nav><a href="${home}" ${games?'':'aria-current="page"'}>${t('Overview','总览')}</a>
  <a href="${gameLink}" ${games?'aria-current="page"':''}>${t('SPX games','SPX 游戏')}</a></nav>
  <div class="tools"><a href="${esc(other.href)}">${t('中文','English')}</a><a href="${bench}">GitHub ↗</a></div>`
$('foot').innerHTML = `<a href="${docs}">go2wasm ↗</a><div class="links"><a href="${bench}#reproduce">${t('Reproduce','复现测试')}</a><a href="${compiler}/actions/workflows/ci.yml">CI ↗</a></div>`
function intro(sub, meta) {
  return `<div class="intro"><div class="eyebrow">${games ? 'SPX / XBP' : 'GO 1.26.0 / JS · WASM'}</div><h1>${title}</h1><p>${sub}</p><div class="meta">${meta}</div></div>`
}
function packageRows(items, prev) {
  const max = Math.max(1,...items.map(p=>p.bytes || 0))
  return [...items].sort((a,b)=>(b.bytes||0)-(a.bytes||0)).map(p=>{
    const before = prev?.find(a=>a.package===p.package && a.version===p.version)?.bytes
    const d = p.bytes-before
    return [`<a href="https://pkg.go.dev/${esc(p.package)}" title="${esc(p.package)}">${esc(p.name)}</a>`,
      esc(p.version), `<a href="${home}&amp;workload=pkg-${encodeURIComponent(p.name)}#trends"><span class="bar"><i style="width:${100*(p.bytes||0)/max}%"></i></span>${bytes(p.bytes)}</a>`,
      bytes(p.gzip), Number.isFinite(d) ? (d>0?'+':'')+d+' B' : '—',duration(p.runMs), status(p.result)]
  })
}

function libraryPanel(s) {
  if (!s) return ''
  const states = {PASS:t('Passed','通过'), UNAVAILABLE:t('Unavailable','未提供'), FAIL:t('Failed','失败')}
  const prompt = t('Find a package','搜索包名')
  const badges = {PASS:'', FAIL:'fail', UNAVAILABLE:'absent'}
  const rows = s.items.map(p => [
    esc(p.package),
    `<span class="tag ${badges[p.result]}">${states[p.result]}</span>`,
    bytes(p.bytes),duration(p.runMs)
  ])
  return `<section class="panel" id="stdlib">
    <div class="section-head">
      <h2>${t('Standard library imports and initialization','标准库包导入与初始化')}</h2>
      <div class="links"><a href="${home}&amp;workload=stdlib#trends">${t('View trends','查看趋势')} ↗</a><a href="api/stdlib.csv">stdlib.csv ↓</a></div>
    </div>
    <p class="note">${t('Each public js/wasm package is imported on its own. The SDK runs an empty main to check initialization. This does not test the full API.',
      '分别空导入每个公开的 js/wasm 标准库包，运行空的 main 检查初始化。通过此项不代表支持该包的全部 API。')}</p>
    <p class="meta">${s.passed} ${states.PASS} · ${s.unavailable} ${states.UNAVAILABLE} · ${s.failed} ${states.FAIL}</p>
    <details>
      <summary>${t('Package results','包明细')} (${s.total})</summary>
      <div class="filters">
        <input id="pkg-name" type="search" placeholder="${prompt}" aria-label="${prompt}">
        <select id="pkg-state" aria-label="${t('Status','状态')}">
          <option value="">${t('All statuses','全部状态')}</option>
          ${Object.entries(states).map(([v,label])=>`<option value="${v}">${label}</option>`).join('')}
        </select>
        <span id="pkg-count" class="note" role="status"></span>
      </div>
      ${table([t('Package','包名'),t('Status','状态'),'Wasm',t('Run time','运行耗时')],rows)}
    </details>
  </section>`
}
function filterLibrary(items) {
  const input = $('pkg-name'), state = $('pkg-state')
  const rows = $('stdlib').querySelectorAll('tbody tr')
  function filter() {
    const query = input.value.trim().toLowerCase()
    let count = 0
    rows.forEach((row,i)=>{
      const p = items[i]
      row.hidden = !p.package.includes(query) || (state.value!=='' && state.value!==p.result)
      if (!row.hidden) count++
    })
    $('pkg-count').textContent = count ? count + ' / ' + items.length : t('No matches','无匹配的包')
  }
  input.oninput = state.onchange = filter
  filter()
}

function runLink(source) {
  if (!source.id) return t('Local baseline','本地基线')
  const ok = source.conclusion === 'success'
  return `<a href="${compiler}/actions/runs/${source.id}" class="tag${ok?'':' fail'}">CI · ${ok?t('Passed','通过'):t('Failed','失败')} ↗</a>`
}
const utc = source => esc((source.committedAt || source.date).slice(0,16).replace('T',' '))
async function overview() {
  const history = await data('history')
  const [m,prev] = history
  const source = m.source
  const cv = source.coverage
  const coverage = cv ? `<span>${t('Go statement coverage','Go 语句覆盖率')} ${(cv.covered/cv.total*100).toFixed(1)}%</span>` : ''
  const label = [t('Single-file runs','单文件运行'),t('Compile only','仅编译'),t('Library examples','标准库示例')]
  const cards = [m.run,m.compile,m.examples].map((s,i) =>
    stat(label[i],s.passed,'/ '+s.eligible, (s.passed/s.eligible*100).toFixed(s.passed===s.eligible?0:1)+'% '+t('passed','通过'), s.passed/s.eligible))
  if (m.stdlib) {
    const s = m.stdlib
    cards.push(stat(`<a href="#stdlib">${t('Library imports and init','标准库包导入与初始化')}</a>`,s.passed,'/ '+s.total,
      (s.passed/s.total*100).toFixed(1)+'% '+t('passed','通过'),s.passed/s.total))
  }
  const runs = m.run
  const historyRows = history.map(r=>[revision(r.sha), utc(r.source), esc(r.source.platform),runLink(r.source),
    r.run.passed+'/'+r.run.eligible, r.stdlib ? r.stdlib.passed+'/'+r.stdlib.total : '—',
    `<a href="${home}&amp;range=all&amp;commit=${r.sha}#trends">${bytes(r.run.medianBytes)}</a>`,
    duration(r.run.medianRunMs),bytes(r.compile.medianBytes),bytes(r.examples.medianBytes),
    `<a href="${bench}/tree/main/reports/${r.sha}">CSV ↗</a>`])
  root.innerHTML = intro(t('Original Go programs compiled directly from SSA to WebAssembly.','从 Go SSA 直接生成 WebAssembly，对照 Go 官方用例的预期结果。'),
    `<span>go2wasm ${revision(m.sha)}</span><span>${esc(source.platform)}</span><span>${utc(source)} UTC</span>${runLink(source)}${coverage}`) +
    `<div class="stats${m.stdlib?" with-library":""}">${cards.join('')}</div>
    <section id="trends" class="panel"></section>
    <section class="panel metrics" id="sizes">
      <div class="section-head"><div><h2>${t('Wasm size distribution','Wasm 体积分布')}</h2>
        <p>${t('Raw bytes of passing single-file runs, grouped by module size.','按模块大小分组，统计通过的单文件运行用例。')}</p></div>
        <div class="links"><a href="api/testdir.csv">testdir.csv ↓</a><a href="api/examples.csv">examples.csv ↓</a></div></div>
      <div class="big">${kib(runs.medianBytes)} <small>${t('median','中位数')}</small></div>
      <p class="note">${t('Range','范围')} ${kib(runs.minBytes)} – ${kib(runs.maxBytes)} · ${runs.passed} ${t('modules','个模块')}</p>
      <div id="chart"></div>
    </section>
    ${libraryPanel(m.stdlib)}
    <section class="panel"><div class="section-head"><div><h2>${t('Open-source packages','开源包实测')}</h2>
      <p>${t('Each wrapper checks a native result, then runs Check in saved Wasm.','先校验原生结果，再从保存的 Wasm 调用 Check 核对输出。')}</p></div>
      <div class="links"><a href="${bench}/tree/main/packages">${t('Wrappers','封装源码')} ↗</a><a href="api/packages.json">JSON ↓</a></div></div>
      ${table([t('Package','开源包'),t('Version','版本'),'Wasm','gzip',t('Change','变化'),t('Run time','运行耗时'),t('Status','状态')],packageRows(m.packages.items,prev?.packages.items))}
      <p class="details note">${t('Includes the wrapper and linked runtime. Change compares raw bytes with the previous archived compiler for the same package version.','体积含封装代码和运行时。变化量比较当前和上一份归档中相同包版本的 Wasm 字节数。')}</p>
    </section>
    <section class="panel"><div class="section-head"><h2>${t('Compiler history','编译器历史')}</h2><a href="api/history.json">JSON ↓</a></div>
      ${table([t('Commit','提交'),t('Date (UTC)','时间 (UTC)'),t('Platform','平台'),'CI',t('Runs passed','运行通过'),t('Library imports and init','标准库导入与初始化'),t('Wasm P50','运行用例体积 P50'),t('Run P50','运行耗时 P50'),t('Compile-only P50','仅编译体积 P50'),t('Examples P50','示例体积 P50'),t('Reports','报告')],historyRows)}
      <div class="details note">${t('P50 is the median among successful measurements. The sample excludes programs rejected by js/wasm build constraints. Matching output does not guarantee complete Go compatibility.','P50 为对应指标在通过项中的中位数。样本按 js/wasm 构建条件筛选，输出一致不代表完整支持 Go。')}
      <a href="${docs}compatibility.html">${t('Scope and limits','范围与限制')} ↗</a></div>
    </section>`
  if (m.stdlib) filterLibrary(m.stdlib.items)
  const { trends } = await import('./trends.js')
  trends($('trends'), history, {t, esc, revision, duration, utc, bench})
  const bins = ['< 1','1–16','16–64','64–128','128–256','256–512','≥ 512']
  const max = Math.max(1,...m.runBins)
  $('chart').innerHTML = `<div class="plot">${m.runBins.map(n=>`<div class="col">${n}<i style="height:${n/max*117}px"></i></div>`).join('')}</div>
    <div class="ticks">${bins.map(b=>`<span>${esc(b)}<br>KiB</span>`).join('')}</div>`
}

async function gamePage() {
  const report = await data('games')
  if (report.publication && !report.games.length) {
    const {total, measured} = report.publication
    const run = report.runtimeConfig.runId
    const meta = `<span>go2wasm ${revision(report.go2wasm)}</span>
      <a href="${compiler}/actions/runs/${run}" target="_top">${t('Run','运行')} #${run} ↗</a>`
    const checks = [
      [t('First build','首次编译'),t('The median of setup plus compilation must be below 50% of ixgo. Compilation alone must be faster than ixgo.',
        '首次准备加编译的中位数须低于 ixgo 的 50%，纯编译中位数须低于 ixgo。')],
      [t('Guest size','Guest 体积'),t('game.wasm at most 5× the generated Go source.',
        'game.wasm 不超过生成的 Go 源码的 5 倍。')],
      [t('Gameplay','运行帧率'),t('At least 55 FPS and at least as fast as ixgo with 60 Hz input and a 90 FPS cap.',
        '60 Hz 输入、帧率上限 90，实测至少 55 FPS 且不低于 ixgo。')],
      [t('Cloud tolerance','云端发布容差'),t('After strict local review, the CI limits are 55% of ixgo for the first build, 110% for compilation alone and at least 90% of ixgo FPS with a 55 FPS minimum.',
        '本地严格达标后，云端首次合计上限为 ixgo 的 55%，纯编译上限为 110%，帧率至少为 ixgo 的 90% 且不低于 55 FPS。')],
      [t('Local verification','本地验证'),t('Matching frames and game state at every fixed tick, plus working real-time input.',
        '固定时钟下逐帧画面与游戏状态一致，实时输入有效且运行无错误。')]
    ]
    root.innerHTML = intro(t('Publication requires strict local review and passing the CI limits.',
      '只展示本地严格达标且通过云端发布检查的游戏。'),meta) +
      `<section class="panel eligibility"><div class="section-head">
        <h2>${t('No games qualify yet','暂无达标游戏')}</h2><span class="tag">0 / ${total}</span></div>
        <p class="note">${t('Of '+total+' games tested, '+measured+' met all measured targets. Games are added individually after local review.',
          '本次测试 '+total+' 个游戏，其中 '+measured+' 个同时满足耗时、体积和帧率要求。完成本地验证后可逐个上线。')}</p>
        <dl>${checks.map(([name,rule])=>`<div><dt>${name}</dt><dd>${rule}</dd></div>`).join('')}</dl>
        <a target="_top" href="${home}">${t('Go compatibility overview','查看 Go 兼容性总览')} →</a>
      </section>`
    const frame = window.frameElement
    if (frame?.id === 'spx-player' && url.searchParams.get('embed') === '1') {
      // The same-origin docs normally dismiss their loader on game selection.
      // There is no game to select or announce when this list is empty.
      frame.ownerDocument.getElementById('player-status')?.setAttribute('hidden','')
      document.querySelector('header').hidden = true
      $('foot').hidden = true
      new ResizeObserver(() => {
        frame.style.height = Math.ceil(document.body.getBoundingClientRect().height + 24)+'px'
      }).observe(document.body)
    }
    return
  }
  const { renderGames } = await import('./games.js')
  return renderGames(report, { $, root, lang, t, intro, revision, esc, median, duration, bytes, table, bench, docs })
}
try {
  await (games ? gamePage() : overview())
  if (['#trends','#sizes','#stdlib'].includes(location.hash)) $(location.hash.slice(1))?.scrollIntoView()
} catch (error) {
  root.textContent = t('Could not load this report. Reload the page.','报告加载失败，请刷新重试。')
  console.error(error)
}
