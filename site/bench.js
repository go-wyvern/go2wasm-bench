const $ = id => document.getElementById(id)
const root = $('root')
const url = new URL(location.href)
const games = url.pathname.endsWith('/games.html')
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
const title = games ? t('SPX compilation','SPX 编译对照') : t('Compiler benchmarks','编译器基准测试')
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
  const pick = url.searchParams
  const main = t('Full games','完整游戏')
  const expr = t('Arithmetic modules','算术模块')
  const wasmtime = t('Wasm build','Wasm 编译')
  const errorTime = t('Time to error','至报错')
  const byID = t('Game ID','游戏编号')
  const n = report.games.length
  root.innerHTML = intro(n + t(' local XBP projects. Both compilers receive the same Go source from XGo. The figures below show medians across projects.',' 个本地 XBP 项目。两个编译器接收同一份 XGo 生成的 Go 源码。下方展示各项耗时的中位数。'),
    `<span>go2wasm ${revision(report.go2wasm)}</span><span>ixgo ${esc(report.ixgo)}</span><span>SPX ${esc(report.spx)}</span><span>${esc(report.go)} · ${esc(report.platform)}</span>`) +
  `<div class="filters">
    <div class="switch" role="group" aria-label="${t('Comparison','比较对象')}">
      <button id="full">${main}</button><button id="expressions">${expr}</button>
    </div>
    <a href="${home}#trends">${t('Wasm size and run time by commit','按提交查看 Wasm 体积和运行耗时')} →</a>
  </div>
    <div id="stats" class="stats" aria-live="polite"></div>
    <div id="context"></div>
    <section class="panel">
      <div class="section-head"><h2 id="tabletitle"></h2>
      <div class="links"><a href="api/games.json">JSON ↓</a>
      <a href="${bench}/tree/main/games">${t('Methodology','测试方法')} ↗</a></div></div>
      <div class="filters"><input type="search" id="search" inputmode="numeric" maxlength="16" aria-label="${byID}" placeholder="${t('Find game ID','搜索游戏编号')}">
        <select id="sort" aria-label="${t('Sort by','排序方式')}">
          <option value="id">${byID} ↑</option>
          <option value="goBytes">Go ${t('bytes','字节')} ↓</option>
          <option value="ixgoMs">ixgo ↓</option>
          <option value="wasmMs">go2wasm ↓</option>
        </select>
      </div>
      <div id="results"></div>
      <p class="note details">${t('Times in ms. Each stage ran once to warm up, then ', '单位为毫秒。每阶段预热一次，再测 ')}${report.runs}${t(' times for the median. Loading, setup and validation are excluded. No game code was executed.', ' 次取中位数。加载、初始化、验证不计时，未执行游戏代码。')}</p>
    </section>
    <section class="panel"><h2>${t('Sample and scope','样本与范围')}</h2>
      <p class="details note">${t('Each project was converted with sb2xbp and measured in its own process. Only compilation was timed. The archives and scripts stay local.','项目均使用 sb2xbp 转换，分别在独立进程中测量。这里只测编译耗时，游戏归档和脚本仅保留在本地。')}
      <a href="${bench}/tree/main/corpus">${t('Manifest and conversion notes','清单与转换说明')} ↗</a></p>
    </section>`
  const search = $('search'), sort = $('sort')
  search.value = (pick.get('id')||'').replace(/[^0-9]/g,'').slice(0,16)
  if (['goBytes','ixgoMs','wasmMs'].includes(pick.get('sort'))) sort.value = pick.get('sort')
  let arithmetic = pick.get('mode') === 'expressions'
  let current
  function render() {
    $('full').setAttribute('aria-pressed', !arithmetic)
    $('expressions').setAttribute('aria-pressed', arithmetic)
    const rows = report.games
    current = arithmetic ? rows.map(g=>({id:g.id,...g.expressions})) : rows
    const good = (key)=>current.filter(r=>r[key+'Status']==='ok')
    const med = (key)=>ms(median(good(key).map(g=>g[key+'Ms'])))
    const ok = good('wasm')
    const both = ok.filter(r=>r.ixgoStatus==='ok')
    const failed = current.filter(r=>r.wasmStatus && !['ok','not_run'].includes(r.wasmStatus))
    const skipped = current.length - failed.length - ok.length
    const failures = ms(median(failed.map(g=>g.wasmMs)))
    const causes = new Map()
    for (const row of failed) {
      const reason = row.wasmReason || row.wasmStatus
      causes.set(reason, (causes.get(reason) || 0) + 1)
    }
    const reasons = [...causes].sort((a,b)=>b[1]-a[1]).slice(0,3)
      .map(([reason,total])=>`<code>${esc(reason)}</code> × ${total}`).join(' · ')
    const count = current.reduce((n,r)=>n+(r.count||0),0)
    const set = r=>r.length+' / '+rows.length
    const value = key => arithmetic ? ms(median(both.map(r=>r[key+'Ms']))) : med(key)
    const unit = s=>s==='—'?'':'ms'
    const timings = (label,key)=>stat(label, value(key),unit(value(key)),set(good(key))+' '+t('built','编译成功'))
    $('stats').innerHTML = (arithmetic ? stat(t('Paired modules','双端通过'),both.length,'/ '+rows.length,count+' '+t('expressions','个表达式')) :
      stat(t('XGo → Go','XGo → Go'),med('xgo'),'ms',set(good('xgo'))+' '+t('converted','转换成功'))) +
      timings('ixgo → interp','ixgo') + timings('go2wasm → Wasm','wasm')
    const warning = failed.length ? `<p class="note">${reasons}</p>
      <p class="note">${t('Median time to error ', '到报错的中位数为 ')}<b>${failures}${unit(failures) ? ' ms' : ''}</b>${t('. Failed attempts are excluded from build times and speed comparisons.','。失败耗时单列，不计入成功构建耗时或速度对比。')}</p>` : ''
    $('context').innerHTML = arithmetic ?
      `<section class="panel metrics"><h3>${t('Isolated arithmetic only','只测独立算术表达式')}</h3>
      <p class="note">${t('Up to 128 arithmetic expressions per game become parameterized functions. Medians include only pairs that compiled on both sides. These modules exclude SPX, events and rendering. A dash means no eligible sample.','每个项目最多提取 128 个算术表达式，封装为带参数的函数。中位数仅统计两端都通过的模块，不含 SPX、事件与渲染。横线表示没有可用样本。')}</p></section>` :
      `<section class="panel ${failed.length?'warn':'metrics'}"><h3>${t('Full SPX builds','整游戏构建')} · ${failed.length} ${t('Wasm failures','个 Wasm 失败项')}</h3>
      <p class="note">${t('ixgo uses registered native SPX packages. go2wasm compiles their source.','ixgo 使用预注册的原生 SPX 包，go2wasm 需编译这些依赖。')}${skipped ? ' '+skipped+t(' not run.', ' 项未运行。') : ''}</p>
      ${warning}</section>`
    sort.options[3].text = (arithmetic || !failed.length ? wasmtime : ok.length ? t('Wasm attempt','Wasm 耗时') : errorTime)+' ↓'
    renderRows()
  }
  function renderRows() {
    const digits = search.value.replace(/[^0-9]/g,'').slice(0,16)
    if (search.value !== digits) search.value = digits
    const list = current.filter(r=>r.id.includes(digits))
    const key = sort.value
    list.sort((a,b)=>key==='id'?Number(a.id)-Number(b.id):(b[key]??-1)-(a[key]??-1))
    const header = [byID,arithmetic?t('Expressions','表达式'):t('XGo (ms)','XGo (ms)'),t('Go bytes','Go 字节'),'ixgo (ms)',wasmtime+' (ms)',t('Status','状态')]
    header.push(arithmetic ? t('Wasm size','Wasm 体积') : errorTime+' (ms)')
    const rows = list.map(r=>[esc(r.id),arithmetic?r.count??'—':r.xgoStatus==='ok'?ms(r.xgoMs):status(r.xgoStatus),
      r.goBytes?.toLocaleString(lang)??'—',r.ixgoStatus==='ok'?ms(r.ixgoMs):status(r.ixgoStatus),r.wasmStatus==='ok'?ms(r.wasmMs):'—',status(r.wasmStatus),
      arithmetic?bytes(r.wasmBytes):['ok','not_run'].includes(r.wasmStatus)?'—':ms(r.wasmMs)])
    $('tabletitle').textContent = (arithmetic ? expr : main) + ' · ' + rows.length
    $('results').innerHTML = rows.length ? table(header,rows) : `<p>${t('No matching ID.','没有匹配的游戏编号。')}</p>`
    const params = new URLSearchParams({lang})
    if (search.value) params.set('id',search.value)
    if (arithmetic) params.set('mode','expressions')
    if (key!=='id') params.set('sort',key)
    history.replaceState(null,'','?'+params)
    params.set('lang',t('zh','en'))
    document.querySelector('.tools a').href = '?'+params
  }
  $('full').onclick = ()=>{arithmetic=false;render()}
  $('expressions').onclick = ()=>{arithmetic=true;render()}
  search.oninput = sort.onchange = renderRows
  render()
}
try {
  await (games ? gamePage() : overview())
  if (['#trends','#sizes','#stdlib'].includes(location.hash)) $(location.hash.slice(1))?.scrollIntoView()
} catch (error) {
  root.textContent = t('Could not load this report. Reload the page.','报告加载失败，请刷新重试。')
  console.error(error)
}
