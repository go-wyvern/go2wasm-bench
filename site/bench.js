const $ = id => document.getElementById(id)
const root = $('root')
const url = new URL(location.href)
const assets = new URL(import.meta.url).search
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
function table(head, rows) {
  return `<div class="scroll" tabindex="0"><table><thead><tr>${head.map(x=>`<th scope="col">${x}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(row=>`<tr>${row.map(x=>`<td>${x}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
}
function revision(sha) {
  return `<a href="${compiler}/commit/${esc(sha)}">${esc(sha.slice(0,7))}</a>`
}
async function data(name) {
  const res = await fetch('api/'+name+'.json', {cache:'no-cache'})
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
const suites = [
  ['run', t('Single-file runs','单文件运行'), 'testdir.csv',
    t('Run each eligible Go test file and check its output against the expected result.','逐个运行符合条件的 Go 测试文件，核对实际输出与预期结果。')],
  ['compile', t('Compile only','仅编译'), 'testdir.csv',
    t('Build each eligible file into Wasm. These tests stop after compilation.','将符合条件的文件编译成 Wasm，用例到编译完成为止。')],
  ['examples', t('Library examples','标准库示例'), 'examples.csv',
    t('Run Go standard library examples with reference output and compare their results.','执行有预期输出的 Go 标准库示例，逐项核对结果。')],
  ['stdlib', t('Standard library imports and initialization','标准库包导入与初始化'), 'stdlib.csv',
    t('Import each public js/wasm package separately and run an empty main to check initialization.','逐个空导入 js/wasm 公开包，运行空 main 检查初始化。')]
]
// Use the tested release even when the upstream default branch moves.
const goRelease = 'https://github.com/golang/go/'
function sourceLink(item, label) {
  const path = item.source ? 'blob/go1.26.0/'+item.source : 'tree/go1.26.0/src/'+item.package
  return `<a class="go-source" href="${esc(goRelease+path)}" target="_blank" rel="noopener noreferrer"
    title="${t('Go 1.26.0 source','Go 1.26.0 官方源码')}">${esc(label)}<span aria-hidden="true"> ↗</span></a>`
}
const reasons = {
  PASS:t('Passed','通过'), BUILD:t('Build constraint','构建条件排除'),
  NO_OUTPUT:t('No reference output','无预期输出'), NO_PLAY:t('No runnable example','无可运行示例'),
  UNAVAILABLE:t('Unavailable','未提供'), FAIL:t('Failed','失败')
}
const excluded = new Set(['BUILD','NO_OUTPUT','NO_PLAY','UNAVAILABLE'])
function casePanel([key,title,csv,note], summary, items) {
  const library = key==='stdlib'
  const field = library ? t('Package','包名') : key==='examples' ? t('Example','示例') : t('File','文件')
  const prompt = library ? t('Find a package','搜索包名') : key==='examples' ?
    t('Find a package or example','搜索包名或示例名') : t('Find a file','搜索文件名')
  const label = state=>reasons[state] ?? state
  const states = [...new Set(items.map(p=>p.result))].sort((a,b)=>Number(b==='PASS')-Number(a==='PASS'))
  const skipped = items.filter(p=>excluded.has(p.result)).length
  const failed = items.length-summary.passed-skipped
  const columns = [field,t('Status','状态'),'Wasm']
  if (key!=='compile') columns.push(t('Run time','运行耗时'))
  return `<section class="panel case-list" id="${key}" hidden>
    <div class="section-head">
      <h2>${title}</h2>
      <div class="links"><a href="${home}&amp;workload=${key}#trends">${t('View trends','查看趋势')} ↗</a><a href="api/${csv}">${csv} ↓</a></div>
    </div>
    <p class="note">${note}</p>
    <p class="meta">${summary.passed} ${reasons.PASS} · ${skipped} ${library ? reasons.UNAVAILABLE : t('Excluded','排除')} · ${failed} ${reasons.FAIL}</p>
    <div class="filters">
      <input type="search" placeholder="${prompt}" aria-label="${prompt}">
      <select aria-label="${t('Status','状态')}">
        <option value="">${t('All statuses','全部状态')}</option>
        ${states.map(v=>`<option value="${esc(v)}">${esc(label(v))}</option>`).join('')}
      </select>
      <span class="note" role="status"></span>
    </div>
    ${table(columns,[])}
  </section>`
}

function filterCases(key,items) {
  const panel = $(key)
  const input = panel.querySelector('input'), state = panel.querySelector('select')
  const body = panel.querySelector('tbody')
  const name = p=>p.name ?? p.package
  const rows = items.map(p=>{
    const cls = p.result==='PASS' ? '' : excluded.has(p.result) ? 'absent' : 'fail'
    const cells = [sourceLink(p,name(p)),`<span class="tag ${cls}">${esc(reasons[p.result] ?? p.result)}</span>`,bytes(p.bytes)]
    if (key!=='compile') cells.push(duration(p.runMs))
    return `<tr>${cells.map(v=>`<td>${v}</td>`).join('')}</tr>`
  })
  function filter() {
    const query = input.value.trim().toLowerCase()
    const matches = rows.filter((_,i)=>name(items[i]).toLowerCase().includes(query) &&
      (!state.value || state.value===items[i].result))
    body.innerHTML = matches.join('')
    panel.querySelector('.scroll').scrollTop = 0
    panel.querySelector('[role="status"]').textContent = matches.length ?
      matches.length+' / '+items.length : t('No matches','无匹配结果')
  }
  input.oninput = state.onchange = filter
  filter()
}

function selectSuite(suiteCases) {
  const cards = document.querySelectorAll('.stats a')
  const active = Array.from(cards).find(card=>card.hash===location.hash) || cards[0]
  for (const card of cards) {
    const panel = $(card.hash.slice(1))
    panel.hidden = card!==active
    if (panel.hidden) {
      card.removeAttribute('aria-current')
    } else {
      card.setAttribute('aria-current','true')
      if (!panel.dataset.ready) {
        filterCases(panel.id, suiteCases[panel.id])
        panel.dataset.ready = '1'
      }
    }
  }
}

function runLink(source) {
  if (!source.id) return t('Local baseline','本地基线')
  const ok = source.conclusion === 'success'
  return `<a href="${compiler}/actions/runs/${source.id}" class="tag${ok?'':' fail'}">CI · ${ok?t('Passed','通过'):t('Failed','失败')} ↗</a>`
}
const utc = source => esc((source.committedAt || source.date).slice(0,16).replace('T',' '))
async function overview() {
  const [history,cases] = await Promise.all([data('history'),data('cases')])
  const [m] = history
  if (cases.sha!==m.sha) throw new Error(t('Report update in progress. Refresh to retry.','报告正在更新，请刷新页面。'))
  if (m.stdlib) cases.stdlib = m.stdlib.items
  const visible = suites.filter(([key])=>cases[key])
  const source = m.source
  const cv = source.coverage
  const coverage = cv ? `<span>${t('Go statement coverage','Go 语句覆盖率')} ${(cv.covered/cv.total*100).toFixed(1)}%</span>` : ''
  const cards = visible.map(([key,label])=>{
    const s = m[key], total = s.eligible ?? s.total
    const name = key==='stdlib' ? t('Library imports and init','标准库包导入与初始化') : label
    const rate = 100 * s.passed / total
    return `<a class="stat" href="#${key}" aria-controls="${key}">
      <h3>${name}</h3><div class="big">${s.passed} <small>/ ${total}</small></div>
      <div class="case-action"><span>${rate.toFixed(s.passed===total?0:1)}% ${t('passed','通过')}</span>
        <span>${t('View cases','查看用例')} ↓</span></div>
      <div class="progress"><i style="width:${rate}%"></i></div></a>`
  })
  const historyRows = history.map(r=>[revision(r.sha), utc(r.source), esc(r.source.platform),runLink(r.source),
    r.run.passed+'/'+r.run.eligible, r.stdlib ? r.stdlib.passed+'/'+r.stdlib.total : '—',
    `<a href="${home}&amp;range=all&amp;commit=${r.sha}#trends">${bytes(r.run.medianBytes)}</a>`,
    duration(r.run.medianRunMs),bytes(r.compile.medianBytes),bytes(r.examples.medianBytes),
    `<a href="${bench}/tree/main/reports/${r.sha}">CSV ↗</a>`])
  root.innerHTML = intro(t('Original Go programs compiled directly from SSA to WebAssembly.','从 Go SSA 直接生成 WebAssembly，对照 Go 官方用例的预期结果。'),
    `<span>go2wasm ${revision(m.sha)}</span><span>${esc(source.platform)}</span><span>${utc(source)} UTC</span>${runLink(source)}${coverage}`) +
    `<div class="stats${m.stdlib?" with-library":""}">${cards.join('')}</div>
    ${visible.map(s=>casePanel(s,m[s[0]],cases[s[0]])).join('')}
    <section id="trends" class="panel"></section>
    <section class="panel"><div class="section-head"><h2>${t('Compiler history','编译器历史')}</h2><a href="api/history.json">JSON ↓</a></div>
      ${table([t('Commit','提交'),t('Date (UTC)','时间 (UTC)'),t('Platform','平台'),'CI',t('Runs passed','运行通过'),t('Library imports and init','标准库导入与初始化'),t('Wasm P50','运行用例体积 P50'),t('Run P50','运行耗时 P50'),t('Compile-only P50','仅编译体积 P50'),t('Examples P50','示例体积 P50'),t('Reports','报告')],historyRows)}
      <div class="details note">${t('P50 is the median among successful measurements. The sample excludes programs rejected by js/wasm build constraints. Matching output does not guarantee complete Go compatibility.','P50 为对应指标在通过项中的中位数。样本按 js/wasm 构建条件筛选，输出一致不代表完整支持 Go。')}
      <a href="${docs}compatibility.html">${t('Scope and limits','范围与限制')} ↗</a></div>
    </section>`
  selectSuite(cases)
  window.addEventListener('hashchange', () => {
    if (visible.some(([key])=>location.hash==='#'+key)) {
      selectSuite(cases)
      $(location.hash.slice(1)).scrollIntoView({block:'nearest'})
    }
  })
  const { trends } = await import('./trends.js'+assets)
  trends($('trends'), history, {t, esc, revision, duration, utc, bench})
}

async function gamePage() {
  const report = await data('games')
  if (report.publication && !report.games.length) {
    const {total, measured} = report.publication
    const run = report.runtimeConfig.runId
    const meta = `<span>go2wasm ${revision(report.go2wasm)}</span>
      <a href="${compiler}/actions/runs/${run}" target="_top">${t('Run','运行')} #${run} ↗</a>`
    const checks = [
      [t('Compile only','纯编译'),t('Pure compilation must beat ixgo. The optimization goal is 50% of ixgo or less. Setup measures one-time initialization and is shown separately.',
        '纯编译须快于 ixgo，优化目标为 ixgo 的 50% 以内。准备耗时单列，反映 ispx.Init 的一次性开销。')],
      [t('Guest size','Guest 体积'),t('game.wasm at most 5× the generated Go source.',
        'game.wasm 不超过生成的 Go 源码的 5 倍。')],
      [t('Gameplay','运行帧率'),t('With 60 Hz input and a 90 FPS cap, reach 55 FPS and match ixgo, or exceed 58 FPS.',
        '60 Hz 输入、上限 90 FPS。至少 55 FPS，超过 58 FPS 可免与 ixgo 比较。55 至 58 FPS 须不低于 ixgo。')],
      [t('First release','首次上线'),t('CI allows up to 110% of ixgo’s pure compilation time. FPS misses are flagged and do not prevent play.',
        '云端纯编译上限为 ixgo 的 110%。帧率未达标会标注，仍可试玩。')],
      [t('Correctness','正确性'),t('Matching frames and game state at every fixed tick, plus working real-time input.',
        '固定时钟下逐帧画面与游戏状态一致，实时输入有效且运行无错误。')]
    ]
    root.innerHTML = intro(t('Published games stay visible with missed performance targets marked while correctness checks pass.',
      '已上线的游戏通过正确性检查后继续展示，并标注未达标的性能指标。'),meta) +
      `<section class="panel eligibility"><div class="section-head">
        <h2>${t('No games to show','暂无可展示的游戏')}</h2><span class="tag">0 / ${total}</span></div>
        <p class="note">${t('Of '+total+' games tested in CI, '+measured+' met all measured targets.',
          '云端测试 '+total+' 款游戏，其中 '+measured+' 款同时满足耗时、体积和帧率要求。')}</p>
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
  const { renderGames } = await import('./games.js'+assets)
  return renderGames(report, { $, root, lang, t, intro, revision, esc, median, duration, bytes, table, bench, docs })
}
try {
  await (games ? gamePage() : overview())
  if (['#trends','#run','#compile','#examples','#stdlib'].includes(location.hash)) $(location.hash.slice(1))?.scrollIntoView()
} catch (error) {
  root.textContent = t('Could not load this report. Reload the page.','报告加载失败，请刷新重试。')
  console.error(error)
}
