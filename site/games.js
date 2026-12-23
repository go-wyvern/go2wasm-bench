import { renderComparison } from './compare-games.js'
import { gameNames } from './game-names.js'

// Normalize once so the overview, histogram, ordering and table use identical samples.
const positive = n => Number.isFinite(n) && n > 0
const nonnegative = n => Number.isFinite(n) && n >= 0
const size = n => Number.isSafeInteger(n) && n > 0
const valid = (result, value, check = positive) => result?.status === 'ok' && check(value) ? value : null
const mean = a => a.length ? a.reduce((s,n)=>s+n,0)/a.length : null
const ratioText = value => value.toFixed(4)+'×'
const met = n => n != null && n >= 55
export function fpsTarget({wasmFps, ixgoFps}) {
  if (!positive(wasmFps) || !positive(ixgoFps)) return null
  return met(wasmFps) && (wasmFps > 58 || wasmFps >= ixgoFps)
}
const low = n => n != null && n < 55
const limits = [384,512,768,1024,2048,Infinity]
const binOf = n => n == null ? -1 : limits.findIndex(k=>n < k*1024)
const range = i => i === 0 ? '< '+limits[0] : i === limits.length-1 ? '≥ '+limits[i-1] : limits[i-1]+'–'+limits[i]

// Each point describes a single replay. Keep the companion measurements
// from the trial whose FPS is the median, including genuine zero GC counts.
function trials(run) {
  const a = run?.fpsSamples
  return run?.status==='ok' && Array.isArray(a) && a.length===3 && a.every(positive) ? a : null
}
const fpsRange = a => Math.min(...a).toFixed(1)+'–'+Math.max(...a).toFixed(1)
const trialList = a => a.map(n=>n.toFixed(2)).join(' · ')

// Older reports store native timings on the game itself. Keep those out of
// browser comparisons, even when one engine or a whole commit is missing.
export function gameRows(report, mode, workload, reference = report) {
  // Use one input per game for the whole chart. A missing or failed replay
  // leaves a gap, even when this commit also measured the startup screen.
  const identity = r => r && [r.sha256,r.firstTick,r.frames,r.fixedTimestep,r.confirmTick].join('/')
  const replays = new Map(reference.games.map(g=>[String(g.id),identity(g.replay)]))
  const recorded = report.runtimeConfig?.protocol === 'spx-input-replay-v1'
  const builds = new Map((report.browserCompile?.games ?? []).map(row=>[String(row.id),row]))
  return report.games.filter(g=>!g.suite || g.suite==='favorite').map(g=>{
    const id = String(g.id), digest = replays.get(id)
    const input = workload === 'auto' ? (digest ? 'replay' : 'idle') : workload
    let runs
    if (input === 'idle') runs = recorded ? g.idle : g.runtime
    else if (recorded && digest && identity(g.replay) === digest) runs = g.runtime
    return game(g,builds.get(id),mode,runs,input)
  })
}

// updateMeanMs sums the synchronous update callbacks per draw interval.
// Divide the window total by completed logic steps, even when draws coalesce.
function updateCost(run, replay) {
  if (!replay || run?.status !== 'ok' || !positive(run.updateMeanMs) ||
      !size(run.frames) || !size(run.updates) || run.firstDraw !== replay.firstTick ||
      run.lastTick !== replay.frames - 2 || run.updates !== run.lastTick - run.firstDraw) return null
  if (run.updateMsSamples != null) {
    const a = run.updateMsSamples
    return Array.isArray(a) && a.length === 3 && a.every(positive) ? [...a].sort((x,y)=>x-y)[1] : null
  }
  return run.updateMeanMs * run.frames / run.updates
}

function game(g, build, mode, runs, input) {
  const suffix = mode === 'setup' ? 'PrepareMs' : mode === 'total' ? 'TotalMs' : 'Ms'
  const stage = name => ({status:g[name+'Status'], reason:g[name+'Reason']})
  const wasm = stage('wasm')
  const goBytes = size(build?.goBytes) ? build.goBytes : valid(stage('xgo'),g.goBytes,size)
  const wasmBytes = valid(wasm,g.wasmBytes,size)
  const time = key => positive(build?.[key]) ? build[key] : null
  const ixRun = runs?.ixgo, wasmRun = runs?.go2wasm
  const replay = input === 'replay' ? g.replay : null
  const ixgoUpdate = updateCost(ixRun, replay), wasmUpdate = updateCost(wasmRun, replay)
  const sameMethod = !!ixRun?.updateMsSamples === !!wasmRun?.updateMsSamples
  const updateSavings = sameMethod && ixgoUpdate && wasmUpdate ? 100 * (1 - wasmUpdate / ixgoUpdate) : null
  const fps = r => size(r?.frames) && positive(r.elapsedMs) ? valid(r,r.fps) : null
  const heap = key => valid(wasmRun, wasmRun?.[key], nonnegative)
  return {
    id:String(g.id), wasm, ixRun, wasmRun, input, replay:g.replay,
    ixgoPrepareMs:time('ixgoPrepareMs'), wasmPrepareMs:time('wasmPrepareMs'),
    ixgoCompileMs:time('ixgoMs'), wasmCompileMs:time('wasmMs'),
    ixgoTotalMs:time('ixgoTotalMs'), wasmTotalMs:time('wasmTotalMs'),
    xgoMs:time('xgoMs'), goBytes, wasmBytes, sizeRatio:wasmBytes && goBytes ? wasmBytes/goBytes : null,
    ixgoMs:time('ixgo'+suffix), wasmMs:time('wasm'+suffix),
    ixgoFps:fps(ixRun), wasmFps:fps(wasmRun),
    ixgoUpdate, wasmUpdate, updateSavings,
    ixgoUps:valid(ixRun,ixRun?.logicHz), wasmUps:valid(wasmRun,wasmRun?.logicHz),
    ixgoSpeed:valid(ixRun,ixRun?.simulationSpeed), wasmSpeed:valid(wasmRun,wasmRun?.simulationSpeed),
    ixgoP90:valid(ixRun,ixRun?.p90Fps), wasmP90:valid(wasmRun,wasmRun?.p90Fps),
    allocBytesPerFrame:heap('allocBytesPerFrame'), allocsPerFrame:heap('allocsPerFrame'),
    gcCycles:heap('gcCycles'), gcMs:heap('gcMs'), gcMsPerFrame:heap('gcMsPerFrame')
  }
}

// Compare the same set of games at each commit. If any game is missing,
// leave a gap so that roster changes cannot move the ratio.
export function suiteSizes(rows, ids) {
  let wasmBytes = 0, goBytes = 0
  for (const id of ids) {
    const row = rows.get(id)
    if (!row?.sizeRatio) return null
    wasmBytes += row.wasmBytes
    goBytes += row.goBytes
  }
  return goBytes ? { wasmBytes, goBytes, ratio:wasmBytes/goBytes } : null
}

// Keep rates on paired games. Build times and the number reaching 55 FPS
// use each engine's valid samples, just like the overview above the charts.
export function suitePoint(report, rows, roster, median, input) {
  const group = roster.map(id=>rows.get(id)).filter(Boolean)
  const runs = group.filter(row=>row.input===input)
  const counts = {}
  const suite = suiteSizes(rows,roster)
  const sizes = group.map(g=>g.wasmBytes).filter(size)
  const result = {counts, total:roster.length, suitePoint:true, suite, suiteRatio:suite?.ratio,
    wasmBytes:sizes.length===roster.length ? sizes.reduce((s,v)=>s+v,0) : null}
  for (const name of ['ixgo','wasm']) {
    const host = report.hosts?.[name==='wasm' ? 'go2wasm' : 'ixgo']
    result[name+'Host'] = valid(host,host?.bytes,size)
    const times = group.map(g=>g[name+'Ms']).filter(positive)
    result[name+'Ms'] = times.length ? median(times) : null
    counts[name+'Ms'] = times.length
    const fps = runs.map(g=>g[name+'Fps']).filter(positive)
    result[name+'Hits'] = fps.length ? fps.filter(met).length : null
    counts[name+'Hits'] = fps.length
  }
  for (const suffix of ['Fps','Ups','P90','Speed']) {
    const keys = ['ixgo'+suffix,'wasm'+suffix]
    const pairs = runs.filter(g=>keys.every(k=>positive(g[k])))
    for (const key of keys) {
      result[key] = mean(pairs.map(g=>g[key]))
      counts[key] = pairs.length
    }
  }
  // Every game has the same weight, even if one recording is much longer.
  for (const key of ['allocsPerFrame','allocBytesPerFrame','gcCycles','gcMsPerFrame','gcMs']) {
    const values = runs.map(g=>g[key]).filter(nonnegative)
    result[key] = mean(values)
    counts[key] = values.length
  }
  return result
}

// Keep build and size history intact when a replay frequency is missing.
// For archived single-rate reports, retain only their original cadence.
export function atReplayRate(report,hz) {
  const alternate = hz===30 && report.runtimeConfig?.workload==='gameplay-v2'
  return {...report,games:report.games.map(g=>{
    const replay = alternate ? g.replay30 : g.replay
    const runtime = alternate ? g.runtime30 : g.runtime
    return replay?.fixedTimestep===1/hz ? {...g,replay,runtime} :
      {...g,replay:undefined,runtime:undefined}
  })}
}

const has60Hz = report => ['gameplay-v2','gameplay-v3'].includes(report.runtimeConfig?.workload)

export function replayHistory(snapshots,requested) {
  const latest = snapshots.at(-1)
  if (!has60Hz(latest)) return {archive:snapshots}
  // A historical selection must link to the last measured run at that rate.
  const last30 = snapshots.findLastIndex(r=>r.runtimeConfig?.workload==='gameplay-v2' ||
    r.games.some(g=>g.replay?.fixedTimestep===1/30))
  const hz = requested==='30' && last30>=0 ? 30 : 60
  const history = hz===30 ? snapshots.slice(0,last30+1) : snapshots
  return {hz,has30:last30>=0,archive:history.map(r=>atReplayRate(r,hz))}
}

const environment = report => report.runtimeConfig?.runner === 'github-actions' ? 'runner' : 'local'

async function loadHistory(latest) {
  try {
    const response = await fetch('api/games-history.json')
    if (!response.ok) throw new Error()
    const {history} = await response.json()
    if (!Array.isArray(history) || !history.length ||
        history.some(r=>!Array.isArray(r.games) || !/^[a-f0-9]{40}$/.test(r.go2wasm))) throw new Error()
    // The two endpoints may come from different revisions of the Pages cache.
    if (!history.some(r=>r.go2wasm===latest.go2wasm && environment(r)===environment(latest))) {
      history.push(latest)
      history.sort((a,b)=>a.compilerCommitTime-b.compilerCommitTime)
    }
    return {history, offline:false}
  } catch {
    return {history:[latest], offline:true}
  }
}

export async function renderGames(latest, { $, root, lang, t, intro, revision, esc, median, duration, bytes, table, bench, docs }) {
  const pick = new URL(location.href).searchParams
  const [{history:reports, offline},control] = await Promise.all([
    loadHistory(latest),
    latest.publication ? null : fetch('api/sand-water.json').then(r => r.ok ? r.json() : null).catch(() => null)
  ])
  const sources = {runner:'GitHub Runner',local:t('Local Chrome','本地 Chrome')}
  const available = new Set(reports.map(environment))
  const requested = pick.get('env')
  const env = available.has(requested) ? requested : available.has('runner') ? 'runner' : 'local'
  const snapshots = reports.filter(r=>environment(r)===env)
  const {hz,has30,archive} = replayHistory(snapshots,pick.get('hz'))
  const report = archive.at(-1)
  const repeated = report.runtimeConfig?.repetitions===3
  const hasTrials = archive.some(r=>r.runtimeConfig?.repetitions===3)
  const envPicker = id => `<label>${t('Environment','测试环境')} <select id="${id}" data-env>
    ${Object.entries(sources).map(([value,label])=>`<option value="${value}"${env===value?' selected':''}${available.has(value)?'':' disabled'}>${label}</option>`).join('')}
  </select></label>`
  const runLink = r => {
    const id = r.runtimeConfig?.runId
    return environment(r)==='runner' && size(id) ?
      `<a href="https://github.com/go-wyvern/go2wasm/actions/runs/${id}">${t('Run','运行')} #${id} ↗</a>` : ''
  }
  const modes = {ready:t('Compile only','纯编译'), setup:t('Setup','准备耗时')}
  const initialMode = Object.hasOwn(modes,pick.get('build')) ? pick.get('build') : 'ready'
  const modePicker = id => `<label>${t('Build time','编译耗时')} <select id="${id}">
    ${Object.entries(modes).map(([value,label])=>`<option value="${value}">${label}</option>`).join('')}
  </select></label>`
  const complete = !!hz || report.runtimeConfig?.workload==='gameplay-v1'
  const ratePicker = id => has30 ? `<label class="replay-picker">${t('Replay','回放')}
    <select id="${id}" data-hz>
      <option value="60"${hz===60?' selected':''}>60 Hz</option>
      <option value="30"${hz===30?' selected':''}>30 Hz${snapshots.at(-1).runtimeConfig.workload==='gameplay-v3' ? t(' (archive)','（历史）') : ''}</option>
    </select></label>` : ''
  const inputs = {auto:t('Replay if available','优先回放'),replay:t('SPX Replay','SPX 回放'),idle:t('No input','无输入')}
  const workload = complete ? 'replay' : Object.hasOwn(inputs,pick.get('workload')) ? pick.get('workload') : 'auto'
  const workloadPicker = id => complete ? '' : `<label>${t('FPS input','帧率场景')} <select id="${id}" data-workload>
    ${Object.entries(inputs).map(([value,label])=>`<option value="${value}"${workload===value?' selected':''}>${label}</option>`).join('')}
  </select></label>`
  let games = gameRows(report,initialMode,workload)
  const compile = report.browserCompile
  const n = games.length
  const samples = key => games.map(g=>g[key]).filter(positive)
  const unavailable = t('Not measured','未测量')
  const missing = t('Incomplete measurement','数据不完整')
  const issue = r => {
    const s = r?.status
    if (s==='inactive_chase') return t('Chase obscured or incomplete','追逐被遮挡或未完成')
    if (s==='no_replay') return t('No recording','缺少回放')
    if (['incomplete_updates','missing_first_update','nonsequential_update'].includes(s)) return t('Missing logic updates','逻辑更新采样不完整')
    if (s==='incomplete_draws') return t('Incomplete replay window','回放采样区间不完整')
    if (s==='missing_materials') return t('Sand or water absent','未同时检出沙和水')
    if (s==='callback_limit') return t('Callback limit exceeded','回调槽位不足')
    if (s==='external_decl') return t('Unsupported external symbol','不支持的外部符号')
    if (s==='guest_missing') return t('No Guest module','未生成 Guest 模块')
    const text = !s ? unavailable : s === 'not_run' ? t('Not run','未运行') : s === 'ok' ? missing : s
    return esc(r?.reason && r.reason !== s ? text+' · '+r.reason : text)
  }
  function mainIssue(results) {
    const counts = new Map()
    for (const r of results) {
      const text = issue(r)
      counts.set(text,(counts.get(text)||0)+1)
    }
    const [text,count] = [...counts].sort((a,b)=>b[1]-a[1])[0] || [unavailable,0]
    return text + (count > 1 ? ' × '+count : '')
  }
  const engine = name => `<span class="engine">${name}</span>`
  const cell = (name,value,unit,note) => `<div class="measure">${engine(name)}
    <div class="big">${value ?? '—'} <small>${value == null ? '' : unit}</small></div>
    <p class="note">${note}</p></div>`
  const hosts = ['ixgo','go2wasm'].map(name=>{
    const host = report.hosts?.[name]
    const b = valid(host,host?.bytes,size)
    return cell(name==='ixgo' ? 'ixgo · ispx.wasm' : 'go2wasm · ispx.wasm',b?.toLocaleString(lang),'B',b ? (b/1048576).toFixed(2)+' MiB' : issue(host))
  })
  function compare(id,title,subtitle,keys,stages,aggregate,format,unit,group = games) {
    const paired = group.filter(g=>keys.every(key=>g[key]!=null))
    const cells = keys.map((key,i)=>{
      const values = group.map(g=>g[key]).filter(positive)
      const pair = aggregate(paired.map(g=>g[key]))
      const count = `${values.length} / ${group.length}${t(' games',' 款')}`
      let note = count
      if (id === 'builds' && pair != null && paired.length !== values.length) note += ` · ${t('Paired','配对')} ${format(pair)} ${unit}`
      if (!values.length) note += ' · '+(stages ? mainIssue(group.map(g=>g[stages[i]])) : unavailable)
      if (id === 'fps') {
        const hits = values.filter(met).length
        note += `<span class="fps-counts"><b>≥ 55 FPS · ${hits} / ${values.length}</b>
          ${t('Below','未达标')} ${values.length-hits} · ${t('Unmeasured or failed','未测或失败')} ${group.length-values.length}</span>`
      }
      const labels = ['ixgo','go2wasm']
      if (id === 'logic') {
        const speed = mean(paired.map(g=>g[i ? 'wasmSpeed' : 'ixgoSpeed']).filter(positive))
        if (speed != null) note += `<span class="sim-speed">${t('Simulation','模拟倍速')} · ${speed.toFixed(2)}×</span>`
      }
      const summary = id==='builds' ? aggregate(values) : pair
      return cell(labels[i],summary == null ? null : format(summary),unit,note)
    })
    return `<div><h3>${title}</h3><p class="note">${subtitle} · ${t('Paired','配对')} ${paired.length} / ${group.length}</p></div>
      ${cells.join('')}`
  }
  const time = v => v.toFixed(v<10 ? 3 : 2)
  const rate = v => low(v) && v.toFixed(2)==='55.00' ? '&lt;55' : v.toFixed(2)
  const fpsSummary = ['replay','idle'].map(input=>{
    const group = games.filter(g=>g.input===input)
    if (!group.length) return ''
    const label = hz ? hz+' Hz' : inputs[input]
    const paired = repeated ? t('Mean across paired games using the median FPS trial','取三轮中 FPS 居中的一轮，对配对游戏求均值') :
      t('Mean of paired games','仅统计双端有效的游戏')
    const draws = compare('fps',t('Draw rate','绘制帧率')+' · '+label,paired,
      ['ixgoFps','wasmFps'],['ixRun','wasmRun'],mean,rate,'FPS',group)
    const logic = hz ? compare('logic',t('SPX logic','SPX 逻辑更新')+' · '+label,paired,
      ['ixgoUps','wasmUps'],['ixRun','wasmRun'],mean,v=>v.toFixed(2),'UPS',group) : ''
    return `<div class="compare" data-input="${input}">${draws}</div>` +
      (logic ? `<div class="compare">${logic}</div>` : '')
  }).join('')
  const sizes = samples('wasmBytes')
  const counts = limits.map((_,i)=>sizes.filter(v=>binOf(v)===i).length)
  const byID = t('Game ID','游戏编号')
  const options = {id:byID,xgoMs:'XGo → Go (ms)',goBytes:t('Go bytes','Go 字节'),ixgoMs:'ixgo (ms)',wasmMs:'go2wasm (ms)',
    ixgoFps:'ixgo '+(repeated ? t('Median FPS','中位 FPS') : t('Avg FPS','平均 FPS')),
    wasmFps:'go2wasm '+(repeated ? t('Median FPS','中位 FPS') : t('Avg FPS','平均 FPS')),
    ...(hz ? {updateSavings:t('Update time saved','逻辑更新耗时降幅'),ixgoUps:'ixgo '+t('Logic UPS','逻辑 UPS'),wasmUps:'go2wasm '+t('Logic UPS','逻辑 UPS')} : {}),
    ixgoP90:'ixgo P90 FPS',wasmP90:'go2wasm P90 FPS',wasmBytes:t('Guest size','Guest 体积'),
    sizeRatio:'Wasm / Go'}
  const fpsFilters = {
    all:[t('All FPS results','全部帧率结果'),()=>true],
    below:[t('Missed FPS target','帧率未达标'),g=>fpsTarget(g)===false],
    'ixgo-low':['ixgo < 55 FPS',g=>low(g.ixgoFps)],
    'go2wasm-low':['go2wasm < 55 FPS',g=>low(g.wasmFps)],
    met:[t('Met FPS target','帧率达标'),g=>fpsTarget(g)===true],
    'ixgo-missing':['ixgo · '+t('Unmeasured or failed','未测或失败'),g=>g.ixgoFps==null],
    'go2wasm-missing':['go2wasm · '+t('Unmeasured or failed','未测或失败'),g=>g.wasmFps==null]
  }
  const chosen = new URLSearchParams()
  if (hz) chosen.set('hz',hz)
  if (!complete && workload!=='auto') chosen.set('workload',workload)
  if (available.has(requested)) chosen.set('env',env)
  for (const key of ['game','from','to','metric','view']) if (pick.has(key)) chosen.set(key,pick.get(key))
  const pairPicker = prefix=>`
    <label>A · ${t('Baseline','基准提交')}<select id="${prefix}-from" disabled></select></label>
    <label>B · ${t('Compare','对照提交')}<select id="${prefix}-to" disabled></select></label>`
  const title = t('Game history by commit','按提交查看游戏历史')
  const platform = report.runtimeConfig?.platform
  const device = platform === 'darwin' ? 'macOS' : platform === 'linux' ? 'Linux' : esc(platform || '')
  const {replayPending=[]} = latest.publication || {}
  // Historical reports can still include a retired combined-time threshold.
  const active = group => Object.fromEntries(Object.entries(group || {})
    .map(([id,fields])=>[id,fields.filter(k=>k!=='total')]).filter(([,fields])=>fields.length))
  const withinTolerance = active(latest.publication?.withinTolerance)
  const belowTarget = active(latest.publication?.belowTarget)
  const pairedBuilds = games.filter(g=>positive(g.wasmCompileMs) && positive(g.ixgoCompileMs))
  const half = pairedBuilds.filter(g=>2*g.wasmCompileMs <= g.ixgoCompileMs).length
  const savings = games.map(g=>g.updateSavings).filter(Number.isFinite)
  const reduced = savings.filter(v=>v>0).length
  const updateMethod = games.some(g=>g.updateSavings != null && g.wasmRun.updateMsSamples)
    ? t('Median update time across three runs.', '更新耗时单独取三轮中位数。')
    : t('This archive retains the median FPS trial.', '此归档只保留 FPS 居中轮次的更新耗时。')
  const savingsLabel = v => v.toFixed(2)+'%'
  const pending = replayPending.map(g=>`#${esc(g.id)} · go2wasm ${g.wasmFPS.toFixed(2)} / ixgo ${g.ixgoFPS.toFixed(2)} FPS`)
  const metricNames = {compile:t('Compile only','纯编译'),fps:'FPS',size:t('Guest size','Guest 体积')}
  const metricList = fields => fields.map(k=>metricNames[k]).join(' / ')
  const links = group => Object.entries(group).map(([id,fields])=>
    `<a href="?lang=${lang}&game=${esc(id)}#game-history">#${esc(id)}</a> · ${metricList(fields)}`)
  const exceptions = links(withinTolerance)
  const misses = links(belowTarget)
  const metAll = n-exceptions.length-misses.length
  const sub = latest.publication ? t(
    `CI tested ${latest.publication.total} games. Of the ${n} shown, ${metAll} met every target, ${exceptions.length} were within tolerance and ${misses.length} missed the CI limits. ${sources[env]} · ${device}.`,
    `云端测试 ${latest.publication.total} 款，展示 ${n} 款。其中 ${metAll} 款全部达标，${exceptions.length} 款在容差内，${misses.length} 款超出容差。${sources[env]} · ${device}。`
  ) : n + t(` Favorite games from SPXBench. ${sources[env]} · ${device}. Trends compare commits within this environment.`,
    ` 款来自 SPXBench 的 Favorite 游戏。测试环境为 ${sources[env]} · ${device}，历史趋势只对比同一环境下的提交。`)
  const renderer = env === 'runner' ? t(' Chrome uses SwiftShader for software rendering. Shared runner load can affect FPS.',
    ' Chrome 使用 SwiftShader 软件渲染，Runner 负载会影响帧率。') : ''
  const benchSHA = report.provenance?.benchSHA
  const benchSource = /^[a-f0-9]{40}$/.test(benchSHA) ? `<a href="${bench}/commit/${benchSHA}">bench ${benchSHA.slice(0,7)}</a>` : ''
  const spxSHA = report.provenance?.spxSHA
  const spxSource = /^[a-f0-9]{40}$/.test(spxSHA) ?
    `<a href="https://github.com/go-wyvern/spx/commit/${spxSHA}">ispx ${spxSHA.slice(0,7)}</a>` : ''
  root.innerHTML = intro(sub+renderer,
    `<span>go2wasm ${revision(report.go2wasm)}</span><span>ixgo ${esc(compile?.ixgo ?? report.ixgo)}</span><span>SPX Web ${esc(report.spx)}</span>${benchSource}${spxSource}<span>${esc(report.go)}</span>${compile ? `<span>${esc(compile.browser)}${compile.headless ? t(' (headless)','（无头模式）') : ''} · Web Worker</span>` : ''}${runLink(report)}`) +
    `<section class="panel" id="comparison">
      <div class="section-head"><h2>${t('Engine comparison','引擎对比')}</h2>${envPicker('environment')} ${modePicker('build-mode')} ${workloadPicker('workload')} ${ratePicker('hz')}
        <div class="links"><a href="#suite-history">${t('Suite history','总览趋势')} ↓</a><a href="#game-deltas">${t('Changes by game','各游戏变化对比')} ↓</a><a href="#game-history">${title} ↓</a><a href="${report.go2wasm===latest.go2wasm && env===environment(latest)?'api/games.json':'api/games-history.json'}">JSON ↓</a><a href="${bench}/tree/main/games">${t('Methodology','测试方法')} ↗</a></div>
      </div>
      ${misses.length ? `<p class="note" id="cloud-misses"><span class="tag fail">${t('Missed targets','未达标')}</span> ${misses.join(' · ')}</p>` : ''}
      ${exceptions.length ? `<p class="note" id="cloud-tolerance"><span class="tag tolerance">${t('Within tolerance','容差内')}</span> ${exceptions.join(' · ')}</p>` : ''}
      ${pending.length ? `<p class="note" id="replay-pending"><span class="tag fail">${t('Replay pending · play unavailable','回放待核验 · 暂停试玩')}</span> ${pending.join(' · ')}</p>` : ''}
      <div class="compare" id="hosts">
        <div><h3>${t('Host size','宿主体积')}</h3><p class="note">${t('Raw bytes','原始字节数')}</p></div>
        ${hosts.join('')}</div>
      <div class="compare" id="builds"></div>
      ${compile?.protocol==='paired-ispx-v1' && pairedBuilds.length ? `<p class="note" id="compile-goal">${t(
        `Compile goal · ${half} of ${pairedBuilds.length} games took at most half the ixgo time. Admission requires faster compilation.`,
        `纯编译优化目标 · ${pairedBuilds.length} 款中有 ${half} 款耗时不超过 ixgo 的一半。验收仍以快于 ixgo 为准。`)}</p>` : ''}
      <div id="fps">${fpsSummary}</div>
      ${hz && savings.length ? `<p id="update-summary"><strong>${t('Time per logic update','单次逻辑更新耗时')}</strong> · ${t(
        `go2wasm took less time in ${reduced} of ${savings.length} games. The median reduction was ${savingsLabel(median(savings))}.`,
        `${savings.length} 款中，go2wasm 有 ${reduced} 款耗时更低。逐款降幅的中位数为 ${savingsLabel(median(savings))}。`)}
        </p><p class="note">${updateMethod} ${t('Divide total SPX callback time by completed updates in the same replay window. This includes host calls and scheduler waits. Negative savings mean slower updates.',
        '相同回放区间内，SPX 更新回调总耗时除以逻辑更新次数，包含宿主调用与调度等待。降幅为负表示耗时增加。')}</p>` : ''}
      <div class="scope">
        ${latest.publication ? `<p class="note">${t('Reach at least 55 FPS. From 55 through 58 FPS, match ixgo. Above 58 FPS there is no relative requirement. CI flags missed FPS targets without blocking play. First publication still requires matching replay checks, size limits and pure compilation within 110% of ixgo.',
          '帧率至少 55 FPS，55 至 58 FPS 须不低于 ixgo，超过 58 FPS 即达标。云端帧率未达标会标注，仍可试玩。首次上线须通过回放、体积和编译检查，云端纯编译上限为 ixgo 的 110%。')}</p>` : ''}
        <p class="note">${t('Compile only compares CompileFile with ixgo’s LoadFile + NewInterp on identical Go source. Pure compilation must beat ixgo. The optimization goal is 50% of ixgo or less. Setup measures one-time initialization and is shown separately. Timings exclude Worker startup, module loading and XGo → Go.',
          '纯编译对比同一份 Go 源码的 CompileFile 与 ixgo 的 LoadFile + NewInterp。纯编译须快于 ixgo，优化目标为 ixgo 的 50% 以内。准备耗时单列，反映 ispx.Init 的一次性开销。各项均不含 Worker 启动、模块加载和 XGo → Go。')}
          ${compile?.protocol==='paired-ispx-v1' ? t('Each pair uses a fresh Chrome process and two instrumented SPX Hosts. Setup includes context creation and dependency preparation for both backends.',
          '每轮独立启动 Chrome，使用两份加了计时的 ispx.wasm。两端的准备耗时都包含创建上下文和准备依赖。') : t('Legacy results use the original setup and sampling windows.', '历史数据沿用当时的准备和采样口径。')}</p>
        ${workload!=='replay' && report.idleConfig?.reusedFrom ? `<p class="note">${t('Unchanged host and guest bytes. No-input FPS measurements from', '宿主与游戏模块逐字节一致，无输入帧率沿用')} ${revision(report.idleConfig.reusedFrom)} ${t('were retained.', '的浏览器实测。')}</p>` : ''}
        <p class="note">${t('Both players use the official SPX 4.0.4 renderer. The current go2wasm player uses the same measured SPX host for live builds and precompiled games. Each game has its own game.wasm.',
          '两套配置都使用官方 SPX 4.0.4 渲染器。当前 go2wasm 播放器的实时编译与预编译模式共用实测的 SPX 宿主，每款游戏独立加载对应的 game.wasm。')}</p>
        <p class="note">${hz ? t(
          'FPS counts WebGL draws. UPS counts completed SPX engine updates per second. Simulation speed is UPS divided by the replay rate. At 1× one simulated second takes one real second. Script loops can span several updates.',
          'FPS 统计每秒绘制帧数，UPS 统计每秒完成的 SPX 引擎逻辑更新次数。模拟倍速等于 UPS 除以回放频率，1× 表示模拟时间与真实时间同步。一轮脚本可能跨多次更新。')
          : complete ? t(
          'Both players use the same input window for each game. Each update advances the replay clock by 1/30 s. FPS counts draws, and a script loop may span several draws. Interactive play can render between steps. Random game events may differ. Failed runs leave gaps.',
          '每款游戏的两端使用相同操作和采样区间。每次更新推进 1/30 秒的回放时间。FPS 统计绘制帧，一轮脚本可能跨多帧，试玩时两次逻辑更新之间也能绘制新帧。游戏内随机事件可能不同。测试失败留空。')
          : workload==='auto' ? t('Games with recordings use SPX Replay. Others use a 3 s sample without input after a 1 s warm-up. The two groups have separate averages. A failed replay leaves a gap.',
          '有录制的游戏使用 SPX 回放。其余游戏预热 1 秒后，采集 3 秒无输入画面。两组分别统计均值，回放失败留空。') : workload==='idle' ? t('No input · 1 s warm-up, 3 s sample. This may measure only the menu.','无输入 · 预热 1 秒，采集 3 秒。可能只测到菜单画面。') :
          t('SPX Replay · Both players receive the same input. FPS uses real draw intervals during replay. Missing recordings are excluded.',
            'SPX 回放 · 两端使用相同的输入，按回放期间的实际绘制间隔计算 FPS。缺少回放的游戏不计入统计。')} maxFPS 90.</p>
      </div>
      <p class="note">XGo → Go · P50 ${duration(median(samples('xgoMs')))} · ${t('Paired results include only games with valid samples on both engines.', '配对值只统计两边都有有效测量的游戏。')}</p>
    </section>
    <section class="panel" id="suite-history" tabindex="-1">
      <div class="section-head"><h2>${t('Suite history by commit','全部游戏的提交趋势')}</h2>
        ${envPicker('suite-environment')} ${modePicker('suite-build-mode')} ${workloadPicker('suite-workload')} ${ratePicker('suite-hz')}
      </div>
      <div class="history-options paired-selects">
        ${pairPicker('suite')}
        <label hidden>${t('Input','输入')}<select id="suite-view">
          <option value="engines">${inputs.replay}</option>
        </select></label>
      </div>
      <p class="note suite-note" id="suite-context"></p>
      <div id="suite-plots" class="commit-plots"></div>
      <div class="links"><a href="#game-deltas">${t('Compare all games','查看各游戏变化')} ↓</a><a href="#game-history">${title} ↓</a></div>
    </section>
    <section class="panel metrics" id="guest-sizes">
      <div class="section-head"><div><h2>${t('game.wasm size distribution','game.wasm 体积分布')}</h2>
        <p>${sizes.length} / ${n} ${t('full game modules','个完整游戏模块')}${sizes.length ? ' · P50 '+bytes(median(sizes)) : ''}</p></div>
        <button type="button" id="all-sizes" hidden>${t('Clear size filter','清除体积筛选')} ×</button>
      </div>
      ${sizes.length ? `<div id="bins" role="group" aria-label="${t('Filter by Guest size','按 Guest 体积筛选')}">
        ${counts.map((count,i)=>`<button type="button" data-bin="${i}" aria-controls="results" aria-pressed="false" ${count ? '' : 'disabled'}>
          <span class="col">${count}<i style="--share:${100*count/Math.max(...counts)}%"></i></span>
          <span>${esc(range(i))} <small>KiB</small></span></button>`).join('')}</div>
        <p class="note details">${t('Select a bar to filter the table. Each range excludes its upper limit.',
          '点击柱形筛选下方明细。每个区间不含上限。')}</p>` :
        `<p class="note">${t('No successful full game build reported a Guest size. Host bytes are excluded.',
          '暂无成功编译且记录了 Guest 体积的完整游戏。宿主体积不计入分布。')} ${mainIssue(games.map(g=>g.wasm))}</p>`}
    </section>
    <section class="panel" id="game-history" tabindex="-1">
      <div class="section-head"><h2>${title}</h2>${envPicker('history-environment')} ${modePicker('history-build-mode')} ${workloadPicker('history-workload')} ${ratePicker('history-hz')}
        <div class="links"><a id="history-play" href="play/" target="_blank" rel="noopener">${t('Compare in this browser','在此浏览器中对比')} ↗</a><a id="history-demo" href="${docs}showcase.html">${t('Play online','在线试玩')} ↗</a><a href="api/games-history.json">JSON ↓</a><a href="#games">${t('All results','游戏明细')} ↓</a></div></div>
      <div class="history-options">
        <label>${byID}<select id="history-game">${[...games].sort((a,b)=>Number(a.id)-Number(b.id)).map(g=>
          `<option value="${esc(g.id)}">${esc(g.id)} · ${esc(gameNames[g.id]?.[lang==='zh'?1:0]??'')}</option>`).join('')}</select></label>
        ${pairPicker('history')}
      </div>
      <p id="history-context" class="note" role="status">${t('Loading history…','加载历史记录中…')}</p>
      <div id="game-timings"></div>
      ${hasTrials ? `<p class="note details">${t(
        'Each engine runs three replays per game. The draw rate chart shows the median and the vertical bars span the lowest to highest FPS. Other runtime metrics use the same trial as the median. Older commits have a single run.',
        '每款游戏在每个引擎上回放三轮。绘制帧率取中位数，竖线表示最低至最高 FPS。其他运行指标来自 FPS 居中的一轮。早期提交仅测一轮。')}</p>` : ''}
      <div id="game-plots" class="commit-plots"></div>
      <details class="diagnostics"><summary>${t('Replay diagnostics','回放诊断')}</summary>
        <div id="frame-cost"></div>
        <div id="controls-study"></div>
      </details>
      <p class="note details">${t(
        `Wasm / Go divides game.wasm bytes by the bytes of Go source generated by XGo. A lower value means less Wasm per byte of Go. The suite uses the two totals for all ${n} games. Incomplete commits leave a gap. The host and assets are excluded.`,
        `Wasm / Go 将 game.wasm 字节数除以 XGo 生成的 Go 源码字节数。比值越小，每字节 Go 对应的 Wasm 越少。全套曲线用 ${n} 款游戏的两项总字节数相除，缺测时留空。宿主与资源不计入。`)}</p>
      <p class="note details">${t('Charts run from oldest to newest. Click a point to select B. Missing data and changes in timing protocol break the line.',
        '提交从旧到新排列。点击图表可设置 B，缺测或计时口径变化时曲线断开。')}</p>
    </section>
    <section class="panel" id="games">
      <div class="filters"><h2>${t('Game results','游戏明细')} <span class="note" role="status" id="matches"></span></h2>
        ${modePicker('table-build-mode')} ${workloadPicker('table-workload')} ${ratePicker('table-hz')}
        <input type="search" id="search" inputmode="numeric" maxlength="16" aria-label="${byID}" placeholder="${t('Find game ID','搜索游戏编号')}">
        <select id="fps-filter" aria-label="${t('Filter by FPS','按帧率筛选')}">
          ${Object.entries(fpsFilters).map(([v,[label]])=>`<option value="${v}">${esc(label)}</option>`).join('')}
        </select>
        <select id="sort" aria-label="${t('Sort by','排序方式')}">
          ${Object.entries(options).map(([v,label])=>`<option value="${v}">${label} ${v==='id'?'↑':'↓'}</option>`).join('')}
        </select>
      </div>
      <div id="results"></div>
      <p class="note details">${compile ? t(`Build times are medians of ${esc(compile.runs)} browser builds per game. `, `每款游戏在浏览器中编译 ${esc(compile.runs)} 次，取耗时中位数。`) : ''}${repeated ? t('Each median FPS includes the range across three replays. ', '中位 FPS 下方列出三轮回放的最低和最高值。') : ''}${t('A dash indicates no valid sample.', '横线表示没有有效样本。')}</p>
    </section>
    <section class="panel" id="game-deltas" tabindex="-1">
      <div class="section-head"><h2>${t('Changes by game','各游戏变化对比')}</h2>
        ${envPicker('delta-environment')} ${modePicker('delta-build-mode')} ${workloadPicker('delta-workload')} ${ratePicker('delta-hz')}
      </div>
      <div class="history-options paired-selects delta-commits">${pairPicker('delta')}</div>
      <div id="delta-content"></div>
    </section>`

  function outcome(g) {
    if (g.input==='replay' && g.ixRun?.status === 'no_replay' && g.wasmRun?.status === 'no_replay' &&
        g.ixgoCompileMs && g.wasmCompileMs && g.wasmBytes) return `<span class="tag absent">${t('No replay','缺少回放')}</span>`
    const errors = [
      ['XGo → Go',null,g.xgoMs],['ixgo',null,g.ixgoCompileMs],['go2wasm',null,g.wasmCompileMs],['game.wasm',g.wasm,g.wasmBytes],
      ['ixgo FPS',g.ixRun,g.ixgoFps],['go2wasm FPS',g.wasmRun,g.wasmFps],
      ['ixgo P90',null,g.ixgoFps==null || g.ixgoP90],['go2wasm P90',null,g.wasmFps==null || g.wasmP90]
    ].filter(([,r,value])=>value == null)
    if (!errors.length && belowTarget[g.id]) return `<span class="tag fail">${t('Missed targets','未达标')}</span><small>${metricList(belowTarget[g.id])}</small>`
    if (!errors.length && withinTolerance[g.id]) return `<span class="tag tolerance">${t('Within tolerance','容差内')}</span><small>${metricList(withinTolerance[g.id])}</small>`
    if (!errors.length && (g.ixRun?.retry || g.wasmRun?.retry)) return `<details><summary class="tag">${t('Retested','已复测')}</summary>
      <p>${g.ixRun?.retry ? 'ixgo' : 'go2wasm'} · ${t('Blank first capture. A fresh run passed.','首次采样画布为纯色，重新启动后通过。')}</p></details>`
    if (!errors.length) return `<span class="tag">${t('Complete','完整')}</span>`
    const failed = errors.some(([,r])=>r?.status && !['ok','not_run'].includes(r.status))
    const label = failed ? t('Failed','失败') : t('Incomplete','缺数据')
    return `<details><summary class="tag ${failed?'fail':'absent'}">${label}</summary>${errors.map(([name,r])=>
      `<p><b>${name}</b> · ${issue(r)}</p>`).join('')}</details>`
  }
  function fpsCell(fps,r) {
    if (fps == null) return '—'
    const values = trials(r)
    const range = values ? `<small title="${trialList(values)} FPS">${fpsRange(values)}</small>` : ''
    return `<span title="${r.frames} ${t('frames','帧')} / ${duration(r.elapsedMs)}">${rate(fps)}</span>${range}`
  }
  const updateCell = g => g.updateSavings == null ? '—' :
    `<strong>${savingsLabel(g.updateSavings)}</strong><small>ixgo ${g.ixgoUpdate.toFixed(2)} → go2wasm ${g.wasmUpdate.toFixed(2)} ms</small>`
  const logicCell = (ups,speed) => ups == null ? '—' :
    `${ups.toFixed(2)}<small>${speed == null ? '—' : speed.toFixed(2)+'×'}</small>`
  const search = $('search'), sort = $('sort'), fpsFilter = $('fps-filter')
  for (const control of document.querySelectorAll('[data-env],[data-workload],[data-hz]')) {
    control.onchange = () => {
      const url = new URL(location.href)
      if (control.hasAttribute('data-env')) {
        url.searchParams.set('env',control.value)
        url.searchParams.delete('from')
        url.searchParams.delete('to')
      } else if (control.hasAttribute('data-hz')) {
        url.searchParams.set('hz',control.value)
        url.hash = control.closest('section').id
      } else if (control.value === 'auto') url.searchParams.delete('workload')
      else url.searchParams.set('workload',control.value)
      location.assign(url.href)
    }
  }
  const mode = $('build-mode')
  const controls = [mode,$('history-build-mode'),$('table-build-mode'),$('suite-build-mode'),$('delta-build-mode')]
  search.value = pick.get('id') || ''
  if (Object.hasOwn(options,pick.get('sort'))) sort.value = pick.get('sort')
  if (Object.hasOwn(fpsFilters,pick.get('fps'))) fpsFilter.value = pick.get('fps')
  let bin = counts[pick.get('bin')] > 0 ? Number(pick.get('bin')) : -1
  const buttons = document.querySelectorAll('#bins button')
  const selection = $('history-game')
  selection.value = [pick.get('game'),search.value,games[0]?.id].find(id=>games.some(g=>g.id===id)) || ''
  function share(hash = location.hash) {
    const params = new URLSearchParams(chosen)
    params.set('lang',lang)
    params.set('build',mode.value)
    if (search.value) params.set('id',search.value)
    if (sort.value!=='id') params.set('sort',sort.value)
    if (fpsFilter.value!=='all') params.set('fps',fpsFilter.value)
    if (bin >= 0) params.set('bin',bin)
    history.replaceState(null,'','?'+params+hash)
    params.set('lang',t('zh','en'))
    document.querySelector('.tools a').href = '?'+params+hash
  }
  function render() {
    search.value = search.value.replace(/\D/g,'').slice(0,16)
    const key = sort.value
    const passes = fpsFilters[fpsFilter.value][1]
    const list = games.filter(g=>passes(g) && g.id.includes(search.value) && (bin < 0 || binOf(g.wasmBytes) === bin))
    list.sort((a,b)=>(key === 'id' ? 0 : (b[key]??-Infinity)-(a[key]??-Infinity)) || Number(a.id)-Number(b.id))
    const rows = list.map(g=>[
      `<a href="${docs}showcase.html?game=${encodeURIComponent(g.id)}">${esc(g.id)} ↗</a>
       <button type="button" data-history="${esc(g.id)}" aria-controls="game-history">${t('History','历史')}</button>`,
      timeOrDash(g.xgoMs),g.goBytes?.toLocaleString(lang) ?? '—',timeOrDash(g.ixgoMs),timeOrDash(g.wasmMs),
      g.input==='replay' ? inputName(g.replay,t) : inputs[g.input],fpsCell(g.ixgoFps,g.ixRun),fpsCell(g.wasmFps,g.wasmRun),
      ...(hz ? [updateCell(g),logicCell(g.ixgoUps,g.ixgoSpeed),logicCell(g.wasmUps,g.wasmSpeed)] : []),
      fpsCell(g.ixgoP90,g.ixRun),fpsCell(g.wasmP90,g.wasmRun),bytes(g.wasmBytes),g.sizeRatio ? ratioText(g.sizeRatio) : '—',outcome(g)
    ])
    $('matches').textContent = list.length+' / '+n+(bin<0 ? '' : ' · '+range(bin)+' KiB')
    const headers = Object.values(options).map(label=>label.replace(/^(ixgo|go2wasm) /,'$1<br>'))
    headers.splice(5,0,t('FPS input','帧率场景'))
    $('results').innerHTML = rows.length ? table([...headers,t('Status','状态')],rows)
      : `<p>${t('No games match these filters.','没有符合筛选条件的游戏。')}</p>`
    buttons.forEach((button,i)=>button.setAttribute('aria-pressed',bin===i))
    $('all-sizes').hidden = bin < 0
    share()
  }
  selection.onchange = ()=>{
    chosen.set('game',selection.value)
    share('#game-history')
  }
  $('results').onclick = e=>{
    const button = e.target.closest('button[data-history]')
    if (!button) return
    selection.value = button.dataset.history
    selection.dispatchEvent(new Event('change'))
    $('game-history').focus({preventScroll:true})
    $('game-history').scrollIntoView()
  }
  const timeOrDash = value => value == null ? '—' : time(value)
  buttons.forEach((button,i)=>button.onclick=()=>{bin=bin===i ? -1 : i; render()})
  $('all-sizes').onclick=()=>{bin=-1; render()}
  search.oninput = sort.onchange = fpsFilter.onchange = render
  function updateMode(value) {
    for (const control of controls) control.value = value
    $('builds').innerHTML = compare('builds',t('Browser build time · P50','浏览器编译耗时 · P50'),'Web Worker · '+modes[value],
      ['ixgoMs','wasmMs'],null,median,time,'ms')
    render()
  }
  updateMode(initialMode)
  for (const control of controls) control.onchange = ()=>{
    games = gameRows(report,control.value,workload)
    updateMode(control.value)
  }
  if (n) gameHistory(report, { $, lang, t, esc, revision, issue, selection, chosen, share, docs, mode, controls, modes, workload, inputs, hz, archive, offline, runLink, control, table, median, bench })
}

// Report setup and pure compilation independently of the selected chart.
export function timingHistory(archive,points,id,{t,revision,table,runLink}) {
  const ms = value => positive(value) ? value.toFixed(2) : '—'
  const headings = [t('Commit','提交'),t('Protocol','口径'),'XGo → Go',
    ...['go2wasm','ixgo'].flatMap(name=>[t('Compile','纯编译'),t('Setup','准备')].map(stage=>name+'<br>'+stage)),
    t('Compile / ixgo','纯编译 / ixgo'), t('Replay','回放')]
  const rows = archive.map((report,i)=>{
    const point = points[i]
    const paired = report.browserCompile?.protocol==='paired-ispx-v1'
    const exceptions = report.publication?.withinTolerance?.[id] || []
    const ratio = (wasm, ixgo) => {
      if (!paired || !positive(wasm) || !positive(ixgo)) return '—'
      const pct = wasm / ixgo * 100
      const passes = wasm < ixgo
      let label = pct.toFixed(1)
      if (label === '100.0' && wasm !== ixgo) label = wasm < ixgo ? '&lt;100' : '&gt;100'
      if (!passes && exceptions.includes('compile')) {
        return `<span class="tag tolerance">${label}% · ${t('Within tolerance','容差内')}</span>`
      }
      const missed = !passes && report.publication?.belowTarget?.[id]?.includes('compile')
      return `<span class="tag${passes?'':' fail'}">${label}%${missed ? t(' · Missed target',' · 未达标') : ''}</span>`
    }
    const replay = point.input==='replay' && point.ixRun && point.wasmRun ?
      (point.ixRun.status==='ok' && point.wasmRun.status==='ok' ? t('Completed','完成') : t('Incomplete','未完成')) : '—'
    return [revision(report.go2wasm),paired ? t('First build','首次编译') : report.browserCompile ? t('Legacy','历史') : '—',
      ms(point.xgoMs),...['wasm','ixgo'].flatMap(k=>['CompileMs','PrepareMs'].map(s=>ms(point[k+s]))),
      ratio(point.wasmCompileMs,point.ixgoCompileMs),
      replay+(runLink(report) ? `<small>${runLink(report)}</small>` : '')]
  }).reverse()
  return `<details open><summary>${t('Browser timings by commit','按提交查看浏览器耗时')} · #${id} · ms</summary>
    <p class="note">${t('Newest first. Pure compilation must beat ixgo. The optimization goal is 50% of ixgo or less. Setup measures one-time initialization and is shown separately. Legacy protocols are shown separately. Replay completion does not verify matching frames.',
      '最新提交在前。纯编译须快于 ixgo，优化目标为 ixgo 的 50% 以内。准备耗时单列，反映 ispx.Init 的一次性开销。历史口径单独标记。回放完成仅说明运行结束，逐帧一致性需另行验证。')}</p>
    ${table(headings,rows)}</details>`
}

// Reports arrive in commit order. A missing measurement occupies its own
// position on the x axis, including when a game was absent from an old run.
function gameHistory(current, { $, lang, t, esc, revision, issue, selection, chosen, share, docs, mode, controls, modes, workload, inputs, hz, archive, offline, runLink, control, table, median, bench }) {
  const from = $('history-from'), to = $('history-to'), plots = $('game-plots')
  const last = archive.length-1
  const ids = archive.map(r=>r.go2wasm)
  const sha = i=>esc(ids[i].slice(0,7))
  for (const control of [from,to]) {
    ids.forEach((id,i)=>control.add(new Option(`${i+1} · ${id.slice(0,7)}`,id)))
    control.disabled = !last
  }
  to.value = ids.includes(chosen.get('to')) ? chosen.get('to') : ids[last]
  from.value = ids.includes(chosen.get('from')) ? chosen.get('from') : ids[Math.max(0,to.selectedIndex-1)]
  if (last && from.value===to.value) from.selectedIndex = to.selectedIndex===0 ? 1 : to.selectedIndex-1
  const metrics = [
    ['build',t('Browser build · P50','浏览器编译 · P50'),'ms',['ixgoMs','wasmMs']],
    ['average',t('Draw rate','绘制帧率'),'FPS',['ixgoFps','wasmFps']],
    ['guest','game.wasm','B',['wasmBytes']],
    ['ratio',t('game.wasm / generated Go','game.wasm / 生成的 Go 源码'),'×',['sizeRatio','suiteRatio']]
  ]
  const series = {ixgoFps:'ixRun',wasmFps:'wasmRun',ixgoHost:'ixgoFile',wasmHost:'wasmFile',wasmBytes:'wasm'}
  // B determines which historical input is being compared. Returning to
  // a previous recording restores its series without splicing two workloads.
  let reference
  function index() {
    const selected = archive[to.selectedIndex]
    reference = hz && selected.games.some(g=>g.replay) ? selected : current
    return archive.map(report=>new Map(gameRows(report,mode.value,workload,reference).map(g=>[g.id,g])))
  }
  let rows = index()
  const roster = [...rows[last].keys()]
  function read(report,i) {
    const row = rows[i].get(selection.value)
    const ixgoFile = report.hosts?.ixgo, wasmFile = report.hosts?.go2wasm
    const suite = suiteSizes(rows[i],roster)
    return {...row,ixgoFile,wasmFile,suite,suiteRatio:suite?.ratio,
      ixgoHost:valid(ixgoFile,ixgoFile?.bytes,size),wasmHost:valid(wasmFile,wasmFile?.bytes,size)}
  }
  function reason(point,key) {
    if (key==='suiteRatio') return t('Incomplete suite','样本不全')
    if (point.suitePoint) return t('No data','缺测')
    if (!point.id && !key.endsWith('Host')) return t('Game absent','未收录该游戏')
    if (key==='sizeRatio') return point.wasmBytes ? t('No Go size','缺少 Go 体积') : issue(point.wasm)
    if (key.endsWith('Ms')) return t('Not measured','未测量')
    const result = point[series[key]]
    return issue(result)
  }
  const format = (value,unit)=>unit==='speed' ? value.toFixed(2)+'×' : unit==='×' ? ratioText(value) :
    !unit ? value.toLocaleString(lang,{maximumFractionDigits:1}) : unit==='B' ? value.toLocaleString(lang,{maximumFractionDigits:1})+' B' :
    value.toFixed(unit==='ms' && value<10 ? 3 : 2)+' '+unit
  const seriesClass = key => key==='sizeRatio' || key==='suiteRatio' ? key : key.startsWith('ixgo') ? 'ixgo' : 'go2wasm'
  const label = key => key==='sizeRatio' ? t('Game','单款') : key==='suiteRatio' ? t('Suite','全套') : seriesClass(key)
  function ratioDetail(p,key) {
    const row = key==='suiteRatio' ? p.suite : p
    return format(row.wasmBytes,'B')+' / '+format(row.goBytes,'B')
  }
  function changed(a,b,unit) {
    if (a == null || b == null) return '—'
    const change = b-a
    if (change===0) return t('Same','不变')
    const sign = change>0 ? '+' : '−'
    if (unit==='B' && Math.abs(change)>=1024) {
      const mib = Math.abs(change)>=1048576
      const short = format(Math.abs(change)/(mib?1048576:1024),mib?'MiB':'KiB')
      return `<span title="${sign}${format(Math.abs(change),unit)}">${sign}${short}</span>`
    }
    if (unit==='B' || a===0) return sign+format(Math.abs(change),unit)
    const pct = Math.abs(change/a)*100
    const diff = sign+(pct<.01 ? '&lt;0.01' : pct.toFixed(2))+'%'
    return `<span title="${sign}${format(Math.abs(change),unit)}">${diff}</span>`
  }
  const drawTrials = (p,key) => key.endsWith('Fps') ? trials(p[series[key]]) : null
  function readings(key,unit,a,b) {
    const value = p=>{
      if (p[key]==null) return `<span class="unavailable">— ${reason(p,key)}</span>`
      const text = format(p[key],unit)
      if (unit==='B' && p[key]>=1048576) return `<span title="${text}">${format(p[key]/1048576,'MiB')}</span>`
      if (p.suitePoint && unit!=='×') {
        const n = p.counts[key]
        return n==null ? text : `${text}<small>${n} / ${p.total} ${t('games','款')}</small>`
      }
      const samples = drawTrials(p,key)
      if (samples) return `${text}<small title="${trialList(samples)} FPS">${fpsRange(samples)}</small>`
      return unit==='×' ? `<span title="${ratioDetail(p,key)}">${text}</span>` : text
    }
    return `<tr><th scope="row"><span class="engine ${seriesClass(key)}">${label(key)}</span></th>
      ${last ? `<td>${value(a)}</td>` : ''}
      <td>${value(b)}</td>${last ? `<td>${changed(a[key],b[key],unit)}</td>` : ''}</tr>`
  }

  let points
  function drawCharts(prefix,metrics,points) {
    for (const [name,title,unit,keys] of metrics) {
      const panel = $(prefix+'-'+name)
      const svg = panel.querySelector('svg')
      const width = Math.max(svg.clientWidth,220), start = 58, end = width-26
      const base = 120, top = 14
      const x = i=>last ? start+(end-start)*i/last : (start+end)/2
      const values = points.flatMap(p=>keys.flatMap(k=>drawTrials(p,k) ?? p[k])).filter(nonnegative)
      const max = values.length ? Math.max(...values) : 1, min = values.length ? Math.min(...values) : 0
      const factor = unit!=='B' ? 1 : max>=1048576 ? 1048576 : max>=1024 ? 1024 : 1
      const axisUnit = unit==='speed' ? '×' : factor===1048576 ? 'MiB' : factor===1024 ? 'KiB' : unit
      panel.querySelector('small').textContent = values.length && (unit!=='FPS' || hz) ? axisUnit : ''
      const span = Math.max(max-min,max*.04) || 1
      let lower = Math.max(0,(max+min)/2-span*.64), upper = (max+min)/2+span*.64
      const y = v=>base-(base-top)*(v-lower)/(upper-lower)
      const ticks = [0,1,2].map(i=>{
        const v = lower+(upper-lower)*i/2
        return `<line x1="${start}" x2="${end}" y1="${y(v)}" y2="${y(v)}"/>
          <text x="${start-9}" y="${y(v)+4}" text-anchor="end">${Number((v/factor).toPrecision(4))}</text>`
      })
      const n = Math.max(1,Math.floor((end-start)/84))
      const indices = new Set(Array.from({length:n+1},(_,i)=>Math.round(i*last/n)))
      const marks = [...indices].map(i=>`<text x="${x(i)}" y="143" text-anchor="middle">${sha(i)}</text>`)
      const paths = keys.map(key=>{
        let line = '', dots = '', join = false
        points.forEach((p,i)=>{
          const v = p[key]
          if (v==null) {join=false;return}
          if (name==='build' && i && archive[i-1].browserCompile?.protocol !== archive[i].browserCompile?.protocol) join=false
          line += `${join?'L':'M'}${x(i)} ${y(v)} `
          join = true
          const active = i===to.selectedIndex || (last && i===from.selectedIndex)
          const samples = drawTrials(p,key)
          const detail = p.counts?.[key]!=null ? ` · ${p.counts[key]} / ${p.total} ${t('games','款')}` : samples ? ' · '+trialList(samples) : unit==='×' ? ' · '+ratioDetail(p,key) : ''
          if (samples) {
            const px = x(i)+(key==='ixgoFps' ? -1.5 : 1.5)
            dots += `<line class="fps-range" x1="${px}" x2="${px}" y1="${y(Math.min(...samples))}" y2="${y(Math.max(...samples))}"/>`
          }
          dots += `<circle cx="${x(i)}" cy="${y(v)}" r="${active?4.5:3}"><title>${sha(i)} · ${label(key)} · ${format(v,unit)}${detail}</title></circle>`
        })
        return `<g class="${seriesClass(key)}"><path d="${line}" fill="none"/>${dots}</g>`
      })
      const guides = [from,to].map(control=>{
        if (!last && control===from) return ''
        const cx = x(control.selectedIndex)
        return `<line class="guide" x1="${cx}" x2="${cx}" y1="${top}" y2="${base}"/>`
      })
      const empty = t('No measurements','暂无测量值')
      svg.setAttribute('viewBox',`0 0 ${width} 154`)
      svg.setAttribute('aria-label',title+(axisUnit ? ' · '+axisUnit : ''))
      svg.innerHTML = marks.join('')+(values.length ?
        ticks.join('')+guides.join('')+paths.join('') :
        `<text x="${width/2}" y="74" text-anchor="middle">${empty}</text>`)
      svg.onclick = event=>{
        if (!last) return
        const dx = event.clientX-svg.getBoundingClientRect().left-start
        const i = Math.max(0,Math.min(last,Math.round(dx*last/(end-start))))
        if (i===from.selectedIndex) from.value = to.value
        to.selectedIndex = i
        refresh(prefix==='history' ? '#game-history' : '#suite-history')
      }
    }
  }
  const sections = [['history','#game-history'], ['suite','#suite-history'], ['delta','#game-deltas']]
  const suiteView = $('suite-view')
  if (chosen.get('view')==='heap') chosen.delete('view')
  const groups = [...new Set([...rows[last].values()].map(g=>g.input))]
  if (groups.length>1) {
    // The older local data can mix recorded and idle games. Never average
    // those together, even if the per-game picker is set to automatic.
    suiteView.parentElement.hidden = false
    suiteView.add(new Option(inputs.idle,'idle'))
    if (chosen.get('view')==='idle') suiteView.value = 'idle'
  }
  const overview = [
    ['host',t('Host size','宿主体积'),'B',['ixgoHost','wasmHost']],
    ...metrics.filter(([id])=>id==='build' || id==='average'),
    ['ratio',t('Total Wasm / generated Go','Wasm / 生成的 Go 总体积'),'×',['suiteRatio']]
  ]
  let suitePoints
  function paint(container,prefix,defs,data,input) {
    const a = from.selectedIndex, b = to.selectedIndex
    container.innerHTML = defs.map(([name,title,unit,keys])=>{
      const suffix = name==='build' ? modes[mode.value] :
        ['FPS','UPS','speed'].includes(unit) || name==='hits' ? (hz ? hz+' Hz' : input) : ''
      return `<section id="${prefix}-${name}"><h3>${title}${suffix ? ' · '+suffix : ''} <small></small></h3><svg role="img"></svg>
        <table aria-label="${title}"><thead><tr><th scope="col">${unit==='×' ? t('Scope','范围') : t('Engine','引擎')}</th>
          ${last ? `<th scope="col">A</th><th scope="col">B</th><th scope="col">${t('Change','变化')}</th>` :
            `<th scope="col">${sha(b)}</th>`}</tr></thead>
        <tbody>${keys.map(k=>readings(k,unit,data[a],data[b])).join('')}</tbody></table></section>`
    }).join('')
    drawCharts(prefix,defs,data)
  }

  function refreshSuite() {
    for (const [prefix] of sections) {
      $(prefix+'-from').value=from.value
      $(prefix+'-to').value=to.value
    }
    const input = groups.length===1 ? groups[0] : suiteView.value==='idle' ? 'idle' : 'replay'
    suitePoints = archive.map((r,i)=>suitePoint(r,rows[i],roster,median,input))
    const note = t('Build times use each engine’s median. FPS averages paired games with matching input.',
      '编译耗时取各引擎的中位数。FPS 取双端有效且回放输入一致的游戏均值。')
    $('suite-context').textContent = note + ' ' + t('Select a point to set B. Only matching replay inputs are compared.', '点击曲线可选择 B，只对比回放输入一致的样本。')
    paint($('suite-plots'),'suite',overview,suitePoints,inputs[input])
    renderComparison($('delta-content'), {
      a:rows[from.selectedIndex], b:rows[to.selectedIndex], roster, from:from.value, to:to.value,
      lang,t,esc,names:gameNames,metric:chosen.get('metric') || 'fps',
      onMetric(metric) {
        if (metric==='fps') chosen.delete('metric')
        else chosen.set('metric',metric)
        share('#game-deltas')
      },
      onGame(id) {
        selection.value=id
        selection.dispatchEvent(new Event('change'))
        $('game-history').focus({preventScroll:true})
        $('game-history').scrollIntoView()
      }
    })
  }
  suiteView.onchange = ()=>{
    if (suiteView.value==='engines') chosen.delete('view')
    else chosen.set('view',suiteView.value)
    refreshSuite()
    share('#suite-history')
  }
  function refresh(hash) {
    $('history-play').href = 'play/?game='+encodeURIComponent(selection.value)+'&lang='+lang+'#comparison'
    $('history-demo').href = docs+'showcase.html?game='+encodeURIComponent(selection.value)
    if (hz && reference!==archive[to.selectedIndex]) rows = index()
    points = archive.map(read)
    const a = from.selectedIndex, b = to.selectedIndex
    $('history-context').innerHTML = (offline ? t('Archive unavailable. Showing the current report. ','历史归档暂不可用，展示当前报告。') : '')+
      (last ? `A ${revision(ids[a])} → B ${revision(ids[b])} · ${archive.length} ${t('commits','次提交')}` :
        `${revision(ids[b])} · ${t('One recorded commit. Changes require a second commit.','仅有一次提交，暂不计算变化。')}`)
    const input = reference.games.find(g=>String(g.id)===selection.value)?.replay
    const idle = workload==='idle' || (workload==='auto' && !input)
    if (runLink(archive[b])) {
      const links = last ? 'A '+runLink(archive[a])+' · B '+runLink(archive[b]) : runLink(archive[b])
      $('history-context').insertAdjacentHTML('beforeend',' · '+links)
    }
    const versions = [a,b].map(i=>archive[i].runtimeConfig?.chrome)
    if (versions.every(Boolean) && versions[0]!==versions[1]) {
      $('history-context').append(' · Chrome '+versions.join(' → '))
    }
    if (last && runLink(archive[b])) {
      const hashes = r => [
        r.browserCompile?.compilerSHA256, r.browserCompile?.ixgoHostSHA256 ?? r.browserCompile?.ixcompilerSHA256,
        r.runtimeConfig?.engine?.sha256, r.hosts?.ixgo?.sha256, r.hosts?.go2wasm?.sha256,
        r.games.find(g=>String(g.id)===selection.value)?.wasmSHA256
      ]
      const other = hashes(archive[b])
      if (hashes(archive[a]).every((digest,i)=>digest && digest===other[i])) {
        $('history-context').append(t(' · Identical compiler and game binaries. Runner load can affect timings and FPS.',
          ' · 编译器和游戏的 Wasm 文件完全相同，Runner 负载会影响耗时和帧率。'))
      }
    }
    if (archive[a].targetOrder !== archive[b].targetOrder) {
      $('history-context').append(t(' · The SPX adapter changed between runs',' · 两次测试的 SPX 适配器不同'))
    }
    if (idle && selection.value==='30746682' && [a,b].some(i=>archive[i].hosts && !archive[i].targetOrder)) {
      $('history-context').append(t(' · In early runs, the particle loop stopped while the engine continued drawing. Those FPS values only describe rendering.',
        ' · 早期适配器会提前结束粒子循环，对应的 FPS 仅表示画面绘制速度。'))
    }
    const config = r => idle ? r.idleConfig ?? r.runtimeConfig : r.runtimeConfig
    const sampleTime = cfg => (hz===30 && cfg?.workload==='gameplay-v2' ? cfg.measuredAt30 : cfg?.measuredAt)?.ixgo
    const left = sampleTime(config(archive[a]))
    const right = sampleTime(config(archive[b]))
    if (idle) $('history-context').append(t(' · No input',' · 无输入'))
    else {
      const name = inputName(input,t)+(hz ? ' · '+hz+' Hz' : '')
      $('history-context').append(' · '+name+(input ? ' · tick '+input.firstTick+'–'+(input.frames-2) : ''))
      if (hz===60 && [a,b].some(i=>!has60Hz(archive[i]))) {
        $('history-context').append(t(' · Earlier runs used 30 Hz. Switch to 30 Hz to see their FPS.',
          ' · 早期录制只有 30 Hz，切换到 30 Hz 可查看历史帧率。'))
      }
      if (selection.value==='329220332' && input) {
        $('history-context').append(input.kind==='adapted' ?
          t(' · Four lane changes during the chase. Incomplete runs are excluded.', ' · 追逐中换道四次，未完成的回放不计入。') :
          t(' · This older input can reach the menu during measurement. It does not measure a continuous chase.', ' · 这版旧输入在采样期间可能回到菜单，不能代表持续追逐。'))
      }
      if (selection.value==='720243438') {
        $('history-context').append(t(' · This game randomly chooses the number of balls. Identical controls can result in different workloads.',
          ' · 游戏会随机选择弹球数量，相同操作下两端的计算量仍可能不同。'))
      }
    }
    if (idle && last && (config(archive[b])?.reusedFrom === archive[a].go2wasm ||
        config(archive[a])?.reusedFrom === archive[b].go2wasm)) {
      $('history-context').append(t(' · Both snapshots use the same FPS readings for identical binaries', ' · 产物一致，A 和 B 共用同一次帧率测量'))
    } else if (idle && last && left && left === right && archive[a].hosts?.ixgo?.sha256 === archive[b].hosts?.ixgo?.sha256) {
      $('history-context').append(t(' · Same ixgo FPS sample for A and B',' · A 和 B 共用同一次 ixgo 帧率测量'))
    }
    $('game-timings').innerHTML = timingHistory(archive, points, selection.value, {t, revision, table, runLink})
    $('frame-cost').innerHTML = idle ? '' :
      (hz ? logicPanel(points[b],sha(b),hz,t,table) : '') + frameCost(points[b],sha(b),t,esc)
    $('controls-study').innerHTML = runLink(current) && control?.id===selection.value && !idle ?
      controlStudy(control,t,revision,bench,table,median) : ''
    $('frame-cost').parentElement.hidden = !$('frame-cost').innerHTML && !$('controls-study').innerHTML
    paint(plots,'history',metrics,points,idle ? inputs.idle : inputs.replay)
    refreshSuite()
    if (hash) {
      chosen.set('game',selection.value)
      if (last) {
        chosen.set('from',from.value)
        chosen.set('to',to.value)
      }
      share(hash)
    }
  }
  for (const [prefix,anchor] of sections) {
    for (const end of ['from','to']) {
      const control = $(prefix+'-'+end)
      const target = end==='from' ? from : to
      const other = target===from ? to : from
      if (target!==control) {
        control.innerHTML=target.innerHTML
        control.disabled=target.disabled
      }
      control.onchange = ()=>{
        target.value=control.value
        if (target.value===other.value) other.selectedIndex = target.selectedIndex ? target.selectedIndex-1 : 1
        refresh(anchor)
      }
    }
  }
  selection.onchange = ()=>refresh('#game-history')
  for (const control of controls) control.addEventListener('change', ()=>{
    rows = index()
    refresh()
  })
  refresh()
  let previousWidth = plots.clientWidth
  new ResizeObserver(()=>{
    if (plots.clientWidth!==previousWidth) {
      previousWidth = plots.clientWidth
      drawCharts('history',metrics,points)
      drawCharts('suite',overview,suitePoints)
    }
  }).observe(plots)
  if (['#comparison','#game-history','#games','#suite-history','#game-deltas'].includes(location.hash)) $(location.hash.slice(1)).scrollIntoView()
}

function inputName(input,t) {
  if (!input) return t('No replay','缺少回放')
  if (input.kind==='sand-water') return t('Sand and water','沙水混合')
  if (input.kind==='scripted') return t('Scripted play','脚本试玩')
  if (input.kind==='adapted') return t('Edited replay','调整录制')
  return t('SPXBench recording','SPXBench 录制')
}

function logicPanel(row,sha,hz,t,table) {
  if (row.ixgoUps == null && row.wasmUps == null) return ''
  const pair = [row.ixRun,row.wasmRun]
  const samples = pair.map(trials)
  const reading = (key,unit='') => pair.map(r=>{
    const n = valid(r,r?.[key],v=>Number.isFinite(v) && v>=0)
    return n == null ? '—' : n.toFixed(2)+unit
  })
  const rows = [
    [samples.some(Boolean) ? t('Median FPS','中位 FPS') : t('Draw rate','绘制帧率'),...reading('fps',' FPS')],
    ...(samples.some(Boolean) ? [[t('FPS by replay','各轮 FPS'),...samples.map(a=>a ? trialList(a) : '—')]] : []),
    [t('SPX logic','SPX 逻辑更新'),...reading('logicHz',' UPS')],
    [t('Simulation speed','模拟倍速'),...reading('simulationSpeed','×')]
  ]
  const activity = row.id==='257' ? t('Number movement','数字下移') :
    row.id==='30746682' ? t('Particle redraws','粒子完整绘制') : ''
  if (activity) {
    const rates = reading('activityHz',t('/s',' 次/秒'))
    rows.push([activity,...rates.map((rate,i)=>{
      const run = pair[i]
      if (!Number.isSafeInteger(run?.activityCount) || !positive(run.logicElapsedMs)) return rate
      return rate+'<small>'+run.activityCount+' / '+(run.logicElapsedMs/1000).toFixed(2)+' s</small>'
    })])
  }
  const explanation = row.id==='257' ? t('Each update with a visible 5-pixel drop counts once. Random lanes and collisions can change how long each number stays visible.',
    '每次更新有可见数字下移 5 像素就计一次。随机落点和碰撞会影响数字的可见时长。') :
    row.id==='30746682' ? t('The last stroke of the left border marks one board redraw. Physics steps are not counted.',
    '以左边框的最后一笔标记粒子画面完成一次重绘。这个计数只反映画面重绘，不能直接推算物理步数。') : ''
  return `<div class="logic-panel">
    ${table([sha+' · '+hz+' Hz','ixgo','go2wasm'],rows)}
    <p class="note">${t('UPS counts SPX updates. At 1× the replay clock runs in real time. One script loop can span several updates.',
      'UPS 统计 SPX 引擎更新。1× 表示回放与真实时间同步。一轮游戏脚本可能跨多次更新。')} ${explanation}</p>
  </div>`
}

function frameCost(row,sha,t,esc) {
  const pair = [['ixgo',row.ixRun],['go2wasm',row.wasmRun]]
  const usable = pair.filter(([,r])=>valid(r,r?.updateMeanMs))
  if (!usable.length) return ''
  const scale = Math.max(1000/55,...usable.map(([,r])=>r.elapsedMs/r.frames))
  const ms = v => v.toFixed(2)+' ms'
  const device = usable[0][1]
  const bars = usable.map(([name,r])=>{
    const frame = r.elapsedMs/r.frames
    const update = r.updateMeanMs
    return `<div class="frame-row">
      <strong>${name}</strong>
      <div class="frame-info"><div class="frame-track" aria-hidden="true">
        <i style="width:${100*update/scale}%"></i><b style="width:${100*(frame-update)/scale}%"></b>
        <em style="left:${100*(1000/55)/scale}%"></em>
      </div>
      <span>${t('Update','更新')} ${ms(update)} · ${t('Other','其他')} ${ms(frame-update)} · P90 ${ms(r.frameTimeP90Ms)}</span></div>
      <div class="frame-total"><strong>${ms(frame)}</strong><span>${r.fps.toFixed(2)} FPS</span></div></div>`
  }).join('')
  return `<div class="frame-cost"><div class="frame-heading"><h3>${t('Mean frame time','平均帧耗时')} · ${sha}</h3>
    <span class="note" title="${esc(device.renderer)}">${device.renderer.includes('SwiftShader')?'SwiftShader · ':''}${device.buffer.join(' × ')} · ${t('55 FPS budget','55 FPS 预算')} ${ms(1000/55)}</span></div>
    ${bars}
    <p class="note">${t('The dark segment adds all SPX update callbacks between consecutive draws. The rest includes rendering, browser scheduling and waiting for refresh. P90 is the 90th percentile of frame times.',
      '深色为每个绘制帧间隔内 SPX 更新回调的总耗时。其余时间包括渲染、浏览器调度和等待刷新。P90 表示帧耗时的第 90 百分位。')}</p></div>`
}

function controlStudy(data,t,revision,bench,table,median) {
  const modes = [
    ['pointer',t('Real-time mouse','实时鼠标')],
    ['replay',t('Fixed replay · 30 Hz','固定回放 · 30 Hz')]
  ]
  const rows = modes.map(([mode,label])=>{
    const values = ['ixgo','go2wasm'].map(name=>{
      const samples = data.samples.filter(r=>r.mode===mode && r.player===name)
      const value = key => median(samples.map(r=>r[key])).toFixed(2)
      const area = key => Number(median(samples.map(r=>r.materialPixels[key]))).toLocaleString('en-US')
      const coverage = samples.every(r=>r.materialPixels)
        ? `<span>${t('Sand','沙')} ${area('sand')} px</span><span>${t('Water','水')} ${area('water')} px</span>` : ''
      return `<strong>${value('fps')} FPS</strong><span>${t('Update','更新')} ${value('updateMeanMs')} ms</span>${coverage}`
    })
    return [label,...values]
  })
  const rev = /^[0-9a-f]{40}$/.test(data.go2wasm) ? ' · '+data.go2wasm.slice(0,7) : ''
  return `<details class="control-study">
    <summary>${t('Previous scheduler · Sand and water control','旧调度 · 沙水混合对照实验')}${rev}</summary>
    <div class="frame-heading">
    <div class="links">${revision(data.go2wasm)}
      <a href="${bench}/actions/runs/${Number(data.runId)}">${t('Run','运行')} #${Number(data.runId)} ↗</a>
      <a href="api/sand-water.json">JSON ↓</a></div></div>
    <p class="note">${t('Medians of three rounds on one Linux runner. Both players followed the same mouse path. This experiment is separate from the commit series.',
      '同一台 Linux Runner 上交替运行两端，沿同一鼠标轨迹投放沙水。每列取三轮中位数，单独展示，不计入提交曲线。')}</p>
    ${table([t('Input','输入')+' · 480 × 360','ixgo','go2wasm'], rows)}
    <p class="note">${t('FPS counts draws. Sand and water show the visible area in pixels after timing. Different areas can indicate different progress under the same input.',
      'FPS 统计绘制帧。沙和水的数值是计时结束后各自占据的像素面积。相同输入下，面积差异提示两端游戏进度可能不同。')}</p>
  </details>`
}
