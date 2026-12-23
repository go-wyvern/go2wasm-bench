import test from 'node:test'
import { runInNewContext } from 'node:vm'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inputFor } from './replay.cjs'
import { atReplayRate, localHistory, replayHistory, gameRows, suitePoint, suiteSizes, timingHistory, fpsTarget, pairedMetric, suiteMeasurements } from '../../site/games.js'
import { compareGame } from '../../site/compare-games.js'
import { gameNames } from '../../site/game-names.js'
import { monitorFrames } from '../player/fps.js'

test('observe actual SPX activity independently of update and rendering counts', () => {
  const window = {}
  class GdspxFuncs {
    gdspx_sprite_set_type_name() {}
    gdspx_sprite_batch_update_transforms() {}
    gdspx_pen_batch_update_commands() { return 42 }
  }
  runInNewContext(readFileSync(new URL('./probes.cjs', import.meta.url), 'utf8'), {window, GdspxFuncs})
  const api = new GdspxFuncs()
  const batch = values => ({data: new Float32Array(values), count: values.length})
  const movement = window.installProbe('257')
  const move = (y, visible = 1) => api.gdspx_sprite_batch_update_transforms(
    batch([1, 0, 1, 0, y, 0, 0, 0, 0, 0, visible]))
  api.gdspx_sprite_set_type_name(1, 0, 'Game_Numbers')
  move(20)
  assert.equal(movement(), 0)
  move(15)
  move(10)
  assert.equal(movement(), 1)
  move(5, 0)
  move(0)
  assert.equal(movement(), 1)
  const chase = window.installProbe('329220332')
  const steer = (y, x = -150, visible = 1) => {
    api.gdspx_sprite_batch_update_transforms(batch([1, 0, 4, x, y, 0, 0, 0, 0, 0, visible]))
    return chase()
  }
  assert.equal(steer(-100), null)
  api.gdspx_sprite_set_type_name(4, 0, 'Characters')
  assert.equal(steer(0, 0), null) // Character selection
  assert.equal(steer(-100), 0)
  assert.equal(steer(-60), 0)
  assert.equal(steer(-22.5), 1)
  assert.equal(chase(), 1)
  assert.equal(steer(-100), 2)
  assert.equal(steer(-22.5), 3)
  assert.equal(steer(-100), 4)
  assert.equal(steer(-100, -160), null) // Knockback
  assert.equal(steer(-100, -150, 0), null)
  assert.equal(steer(-100), 0)
  api.gdspx_sprite_set_type_name(9, 0, 'Thumbnail')
  api.gdspx_sprite_batch_update_transforms(batch([1, 0, 9, 0, 0, 0, 0, 0, 0, 0, 1]))
  assert.equal(chase(), null)
  api.gdspx_sprite_batch_update_transforms(batch([0, 1, 9]))
  assert.equal(chase(), 0)
  api.gdspx_sprite_batch_update_transforms(batch([0, 1, 4]))
  assert.equal(chase(), null)
  const board = window.installProbe('30746682')
  const stroke = (op, x, y) => api.gdspx_pen_batch_update_commands(batch([1, op, 0, 0, x, y, 0, 0, 0]))
  stroke(1, -200, 140)
  stroke(1, -200, -100)
  assert.equal(board(), 0)
  stroke(2, 0, 0)
  stroke(1, -200, 140)
  assert.equal(stroke(1, -200, -100), 42)
  assert.equal(board(), 1)
  api.gdspx_pen_batch_update_commands(batch([1]))
  assert.equal(board(), null)
})

function fixture(onUpdate) {
  const gl = {
    FRAMEBUFFER: 1, READ_FRAMEBUFFER: 2,
    getParameter() { return null },
    isContextLost() { return false },
    bindFramebuffer() {},
    drawArrays() { return this },
    blitFramebuffer() {}
  }
  const win = {
    document: { getElementById: () => ({getContext: () => gl}) },
    gdspx_dispatch(event) { return event }
  }
  const frames = []
  const cleanup = monitorFrames(win, time => frames.push(time), onUpdate)
  function tick() {
    assert.equal(win.gdspx_dispatch('OnEngineUpdate'), 'OnEngineUpdate')
  }
  return { gl, win, tick, frames, cleanup }
}

test('count completed updates independently of canvas submissions', () => {
  let updates = 0
  const {gl, win, tick, frames, cleanup} = fixture(() => updates++)
  tick()
  tick()
  win.gdspx_dispatch('Other')
  gl.drawArrays()
  gl.drawArrays()
  assert.equal(updates, 2)
  assert.equal(frames.length, 1)
  cleanup()
  tick()
  assert.equal(updates, 2)
})

test('only count output after a completed engine update', () => {
  const {gl, win, tick, frames} = fixture()
  assert.equal(gl.drawArrays(), gl)
  tick()
  gl.bindFramebuffer(gl.FRAMEBUFFER, {})
  gl.drawArrays()
  assert.equal(frames.length, 0)
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, {})
  gl.blitFramebuffer()
  gl.drawArrays()
  win.gdspx_dispatch('Other')
  gl.drawArrays()
  assert.equal(frames.length, 1)
  tick()
  gl.drawArrays()
  assert.equal(frames.length, 2)
  assert.ok(frames[1] >= frames[0])
})

test('ignore hidden or context-lost frames and restore methods on disposal', () => {
  const {gl, win, tick, frames, cleanup} = fixture()
  win.document.hidden = true
  tick()
  gl.drawArrays()
  win.document.hidden = false
  gl.isContextLost = () => true
  tick()
  gl.drawArrays()
  gl.isContextLost = () => false
  tick()
  gl.drawArrays()
  assert.equal(frames.length, 1)
  const replacement = () => 'new engine'
  win.gdspx_dispatch = replacement
  cleanup()
  cleanup()
  assert.equal(win.gdspx_dispatch, replacement)
  gl.drawArrays()
  assert.equal(frames.length, 1)
})

test('SPX replay keeps missing inputs separate and times the sand/water interaction', () => {
  assert.equal(inputFor(undefined, '257'), null)
  const sample = inputFor(undefined, '30746682')
  assert.equal(inputFor(undefined, '30746682').info.sha256, sample.info.sha256)
  const {frames} = JSON.parse(sample.data)
  assert.equal(sample.info.frames, frames.length)
  assert.deepEqual(frames.filter(f => f.state.buttons && f.state.mouse.y === -115 &&
    f.mouseEvents?.[0].pressed).map(f => f.state.mouse.x), [13,-43,13,-43])
  const first = sample.info.firstTick
  assert.equal(first, 268)
  assert.equal(frames[first].mouseEvents[0].pressed, true)
  assert.equal(frames[first].state.mouse.y, 95)
  assert.equal(frames.at(-1).state.buttons, 0)
})

test('every Favorite has an active measurement window and a pinned input', () => {
  const inputs = JSON.parse(readFileSync(new URL('./inputs.json', import.meta.url), 'utf8'))
  const ids = readFileSync(new URL('../../corpus/manifest.csv', import.meta.url), 'utf8')
    .trim().split(/\r?\n/).slice(1).map(row=>row.split(',')[0])
  assert.deepEqual([...Object.keys(inputs),'30746682'].sort(),ids.sort())
  const digest = createHash('sha256')
  for (const id of Object.keys(inputs)) {
    const { data, info } = inputFor(undefined, id, true)
    const {frames} = JSON.parse(data)
    assert.ok(['recording','scripted','adapted'].includes(info.kind))
    assert.ok(info.description && info.frames === frames.length)
    assert.ok(info.frames - 2 - info.firstTick >= 60, id)
    assert.equal(info.fixedTimestep, 1/30)
    assert.equal(info.sha256, createHash('sha256').update(data).digest('hex'))
    digest.update(id).update(data).update(JSON.stringify(info))
  }
  assert.equal(digest.digest('hex'), 'a9b36792b6e70565af7200fed4a778e52872fcdb62080ab4195dc5cf986a6e3f')
  assert.equal(inputFor(undefined, '510460438', true).info.firstTick,93)
  assert.equal(inputFor(undefined, '1094936140', true).info.confirmTick,25)
  assert.equal(inputFor(undefined, '30746682', true).info.kind, 'sand-water')
  assert.equal(inputFor(undefined, '257', true).info.kind, 'scripted')
})

test('Dragon Dash starts dodging before the first 60 Hz fireball reaches the player', () => {
  const {data, info} = inputFor(undefined, '329220332', true, 60)
  const {frames} = JSON.parse(data)
  assert.equal(info.kind, 'adapted')
  assert.equal(info.frames - 2 - info.firstTick, 180)
  const moves = frames.slice(info.firstTick).flatMap(f =>
    (f.keyEvents || []).filter(e => e.pressed).map(e => [f.frame, e.key]))
  assert.deepEqual(moves, [[900,4194320], [930,4194322], [980,4194320], [1032,4194322]])
})

test('60 Hz replay preserves every Favorite input edge, duration and single EOF', () => {
  const inputs = JSON.parse(readFileSync(new URL('./inputs.json', import.meta.url), 'utf8'))
  const digest = createHash('sha256')
  for (const id of [...Object.keys(inputs), '30746682']) {
    const source = inputFor(undefined, id, true, 30)
    const { data, info } = inputFor(undefined, id, true, 60)
    const orig = JSON.parse(source.data), replay = JSON.parse(data)
    const { frames } = replay
    assert.equal(replay.fixedTimestep, 1/60)
    assert.equal(info.fixedTimestep, 1/60)
    assert.deepEqual(replay.initial, orig.initial)
    assert.equal(info.frames, frames.length)
    assert.equal(info.firstTick, 2 * source.info.firstTick)
    assert.equal(frames.length - 2, 2 * (orig.frames.length - 2))
    if (source.info.confirmTick != null) assert.equal(info.confirmTick, 2 * source.info.confirmTick)
    for (const [i, tick] of frames.entries()) {
      assert.equal(tick.frame, i)
      assert.equal(tick.time, i / 60)
      if (i % 2 && i < frames.length - 1) {
        assert.deepEqual(tick.state, frames[i - 1].state)
        assert.equal(tick.keyEvents, undefined)
        assert.equal(tick.mouseEvents, undefined)
      } else {
        const sample = i === frames.length - 1 ? orig.frames.at(-1) : orig.frames[i / 2]
        assert.deepEqual(tick, {...sample, frame:i, time:i / 60}, id)
      }
    }
    assert.equal(info.sha256, createHash('sha256').update(data).digest('hex'))
    digest.update(id).update(data).update(JSON.stringify(info))
  }
  assert.equal(digest.digest('hex'), '035fb1b5a120d1dee1e7cf9ba7ce676fd8925a3bed02e5090230b95c23cbc71d')
  assert.throws(() => inputFor(undefined, '257', true, 90), /30 or 60 Hz/)
})

test('an explicit local replay overrides the synthetic run and can steer by mouse alone', t => {
  const dir = mkdtempSync(join(tmpdir(), 'spx-replay-'))
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  const id = '30746682'
  mkdirSync(join(dir,id))
  const file = join(dir,id,'input-replay.json')
  const data = JSON.parse(inputFor(undefined,id).data)
  data.frames = data.frames.slice(0, 8)
  data.frames[1].state.keysDown = [80]
  writeFileSync(file, JSON.stringify(data))
  assert.equal(inputFor(dir,id), null)
  data.frames[3].state.mouse.x = 8
  writeFileSync(file, JSON.stringify(data))
  const {info} = inputFor(dir,id)
  assert.equal(info.kind,'recording')
  assert.equal(info.firstTick,3)
  assert.equal(info.frames,8)
  const upsampled = inputFor(dir,id,false,60)
  assert.equal(upsampled.info.firstTick,6)
  assert.equal(upsampled.info.frames,14)
  writeFileSync(file, upsampled.data)
  assert.deepEqual(inputFor(dir,id,false,60), upsampled)
  writeFileSync(file, JSON.stringify({...data, fixedTimestep:1/24}))
  assert.throws(() => inputFor(dir,id,false,60), /30 or 60 Hz/)
})

test('update savings normalize coalesced draws and require identical replay windows', () => {
  const replay = {sha256:'same',firstTick:10,frames:16,fixedTimestep:1/60}
  const ixgo = {status:'ok',firstDraw:10,lastTick:14,updates:4,frames:2,updateMeanMs:10}
  const row = override => gameRows({runtimeConfig:{protocol:'spx-input-replay-v1'},games:[{
    id:'1',replay,runtime:{ixgo,go2wasm:{...ixgo,frames:4,updateMeanMs:3,...override}}
  }]},'ready','replay')[0]
  assert.equal(row().ixgoUpdate,5)
  assert.equal(row().wasmUpdate,3)
  assert.equal(row().updateSavings,40)
  assert.equal(row({updateMeanMs:10}).updateSavings,-100)
  assert.equal(row({updateMeanMs:5}).updateSavings,0)
  for (const change of [{status:'error'},{frames:0},{updates:3},{firstDraw:11},{lastTick:13},{updateMeanMs:0}])
    assert.equal(row(change).updateSavings,null)
})

test('logic cost uses its own median and never mixes sampling methods', () => {
  const replay = {sha256:'same',firstTick:10,frames:16,fixedTimestep:1/60}
  const run = {status:'ok',firstDraw:10,lastTick:14,updates:4,frames:4,updateMeanMs:2}
  const ixgo = {...run,updateMsSamples:[5,10,2]}
  const row = go2wasm => gameRows({runtimeConfig:{protocol:'spx-input-replay-v1'},games:[
    {id:'1',replay,runtime:{ixgo,go2wasm}}]},'ready','replay')[0]
  assert.equal(row(run).updateSavings,null)
  assert.equal(row({...run,updateMsSamples:[3,4,2]}).updateSavings,40)
  assert.equal(row({...run,updateMsSamples:[3,2]}).updateSavings,null)
  assert.deepEqual(ixgo.updateMsSamples,[5,10,2])
})

test('commit size ratios use generated Go and keep a fixed roster across replay filters', () => {
  const sample = {xgoStatus:'ok', wasmStatus:'ok', sourceBytes:200, goBytes:100, wasmBytes:1000}
  const games = [{...sample,id:'1'}, {...sample,id:'2',goBytes:400}]
  const report = {games, browserCompile:{games:[{id:'1',goBytes:100}]}}
  const roster = ['1','2']
  for (const mode of ['replay','idle','auto']) {
    const rows = new Map(gameRows(report,'ready',mode).map(g=>[g.id,g]))
    assert.equal(rows.get('1').sizeRatio,10)
    assert.equal(rows.get('2').sizeRatio,2.5)
    assert.deepEqual(suiteSizes(rows,roster),{goBytes:500,wasmBytes:2000,ratio:4})
    rows.delete('2')
    assert.equal(suiteSizes(rows,roster),null)
  }
  for (const invalid of [{goBytes:0},{goBytes:undefined},{xgoStatus:'not_run'},{wasmStatus:'failed'},{wasmBytes:0}]) {
    const [row] = gameRows({games:[{...sample,id:'1',...invalid}]},'total','auto')
    assert.equal(row.sizeRatio,null)
    assert.equal(suiteSizes(new Map([['1',row]]),['1']),null)
  }
})

test('commit FPS requires the same sampling window and native prompt, not just the same file', () => {
  const replay = {sha256:'abc', firstTick:40, frames:150, fixedTimestep:1/30}
  const run = {status:'ok', fps:44, frames:108, elapsedMs:2454}
  const report = {runtimeConfig:{protocol:'spx-input-replay-v1'}, games:[
    {id:'1', replay, runtime:{ixgo:run,go2wasm:run}}
  ]}
  for (const patch of [{firstTick:30},{frames:145},{confirmTick:20},{fixedTimestep:1/60},{sha256:'def'}]) {
    const reference = {games:[{id:'1',replay:{...replay,...patch}}]}
    const [row] = gameRows(report,'ready','auto',reference)
    assert.equal(row.ixgoFps,null)
    assert.equal(row.wasmFps,null)
  }
  assert.equal(gameRows(report,'ready','auto')[0].wasmFps,44)
})

test('switching replay rates keeps logic, simulation speed and drawings on the same input', () => {
  const replay = {sha256:'30hz',firstTick:30,frames:92,fixedTimestep:1/30}
  const run = {status:'ok',fps:40,frames:60,elapsedMs:1500}
  const original = {id:'257',wasmStatus:'ok',wasmBytes:100,replay,runtime:{ixgo:run,go2wasm:run}}
  const runtimeConfig = {protocol:'spx-input-replay-v1',workload:'gameplay-v1'}
  const past = {runtimeConfig,games:[original]}
  const game = {...original,
    replay30:replay, runtime30:{ixgo:{...run,logicHz:42,simulationSpeed:1.4},go2wasm:{status:'timeout'}},
    replay:{sha256:'60hz',firstTick:60,frames:182,fixedTimestep:1/60},
    runtime:{ixgo:{...run,fps:55,logicHz:54,simulationSpeed:0.9},go2wasm:{...run,logicHz:48,simulationSpeed:0.8}}}
  const latest = {runtimeConfig:{...runtimeConfig,workload:'gameplay-v2'},games:[game]}
  const rows = (snapshot,hz) => gameRows(atReplayRate(snapshot,hz),'ready','replay',atReplayRate(latest,hz))[0]
  const primary = rows(latest,60), legacy = rows(latest,30)
  assert.equal(primary.ixgoFps,55)
  assert.equal(primary.ixgoUps,54)
  assert.equal(primary.wasmSpeed,0.8)
  assert.equal(legacy.ixgoFps,40)
  assert.equal(legacy.ixgoUps,42)
  assert.equal(legacy.ixgoSpeed,1.4)
  assert.equal(legacy.wasmUps,null)
  assert.equal(rows(past,30).ixgoFps,40)
  assert.equal(rows(past,30).ixgoUps,null)
  assert.equal(rows(past,60).ixgoFps,null)
  assert.equal(rows(past,60).wasmBytes,100)
  assert.deepEqual(rows(latest,60),primary)
})

test('60 Hz history keeps the last 30 Hz measurement on its original revision', () => {
  const replay = {fixedTimestep:1/60}
  const old = {go2wasm:'old',runtimeConfig:{workload:'gameplay-v2'},
    games:[{replay,replay30:{fixedTimestep:1/30},runtime30:{ixgo:{fps:37}}}]}
  const current = {go2wasm:'current',runtimeConfig:{workload:'gameplay-v3'},
    games:[{replay,runtime:{ixgo:{fps:58}}}]}
  const primary = replayHistory([old,current])
  assert.equal(primary.hz,60)
  assert.equal(primary.has30,true)
  assert.equal(primary.archive.at(-1).games[0].runtime.ixgo.fps,58)
  const past = replayHistory([old,current],'30')
  assert.equal(past.hz,30)
  assert.equal(past.archive.at(-1).go2wasm,'old')
  assert.equal(past.archive.at(-1).games[0].runtime.ixgo.fps,37)
  assert.equal(atReplayRate(current,30).games[0].runtime,undefined)
  const standalone = replayHistory([current],'30')
  assert.equal(standalone.hz,60)
  assert.equal(standalone.has30,false)
})

test('allocation and GC history preserves zeroes, rates and median trial identity', () => {
  const trial = {status:'ok',frames:60,elapsedMs:1200,fps:50,fpsSamples:[60,40,50],
    allocsPerFrame:13100.25,allocBytesPerFrame:390115.5,gcCycles:7,gcMs:18,gcMsPerFrame:0.3}
  const runtimeConfig = {protocol:'spx-input-replay-v1',workload:'gameplay-v2',repetitions:3}
  const game = {id:'329220332',replay:{sha256:'fast',fixedTimestep:1/60},runtime:{go2wasm:trial},
    replay30:{sha256:'slow',fixedTimestep:1/30},
    runtime30:{go2wasm:{...trial,allocsPerFrame:0,allocBytesPerFrame:0,gcCycles:0,gcMs:0,gcMsPerFrame:0}}}
  const at = (hz, changes={}) => atReplayRate({runtimeConfig,games:[{...game,...changes}]},hz)
  const row = (hz, changes) => gameRows(at(hz,changes),'ready','replay',at(hz))[0]
  const fast = row(60)
  assert.equal(fast.wasmFps,50)
  assert.deepEqual(fast.wasmRun.fpsSamples,[60,40,50])
  const slow = row(30)
  const missing = row(60,{replay:game.replay30})
  const failed = row(60,{runtime:{go2wasm:{...trial,status:'timeout'}}})
  const legacy = row(60,{runtime:{go2wasm:{status:'ok',frames:60,elapsedMs:1200,fps:50}}})
  for (const key of ['allocsPerFrame','allocBytesPerFrame','gcCycles','gcMs','gcMsPerFrame']) {
    assert.equal(fast[key],trial[key])
    assert.equal(slow[key],0)
    for (const gap of [missing,failed,legacy]) assert.equal(gap[key],null)
  }
  assert.equal(legacy.wasmFps,50)
})

test('local history keeps mixed-version medians separate from both commit series', () => {
  const published = new Set(['1'])
  const games = [{id:'1',platform:'darwin',chrome:'159'},{id:'2'}]
  const snapshot = {games,hosts:{ixgo:{bytes:10}}}
  assert.equal(localHistory(null,published).length,0)
  const [legacy] = localHistory(snapshot,published)
  assert.equal(legacy.mixed,true)
  assert.deepEqual(legacy.games,[games[0]])
  assert.equal(legacy.hosts.ixgo.bytes,10)
  const local = {go2wasm:'a',runtimeConfig:{runner:'local-chrome'}}
  snapshot.history = [local,{runtimeConfig:{runner:'github-actions'}}]
  assert.deepEqual(localHistory(snapshot,published),[local])
  assert.deepEqual(localHistory(snapshot,published,true),[legacy])
})

test('suite trends retain paired FPS medians, independent medians, zeros and coverage', () => {
  const report = {hosts:{go2wasm:{status:'ok',bytes:420}}}
  const rows = new Map([
    ['1',{input:'replay',ixgoFps:60,wasmFps:50,ixgoUps:58,wasmUps:49,ixgoMs:10,wasmMs:4,gcCycles:0}],
    ['2',{input:'replay',ixgoFps:70,wasmFps:null,ixgoUps:70,ixgoMs:20,wasmMs:2,gcCycles:null}],
    ['3',{input:'replay',ixgoFps:40,wasmFps:52,ixgoMs:90,wasmMs:6,gcCycles:2}],
    ['4',{input:'idle',ixgoFps:22,wasmFps:60,ixgoMs:1,gcCycles:9}]
  ])
  const middle = values=>{
    const a = [...values].sort((x,y)=>x-y)
    return a.length ? (a[(a.length-1)>>1]+a[a.length>>1])/2 : null
  }
  const extra = new Map(rows).set('6',{input:'replay',ixgoFps:90,wasmFps:89})
  const skew = suitePoint(report,extra,['1','3','6'],middle,'replay')
  assert.equal(skew.ixgoFps,60)
  assert.equal(skew.wasmFps,52)
  const p = suitePoint(report,rows,['1','2','3','5'],middle,'replay')
  assert.equal(p.ixgoFps,50)
  assert.equal(p.wasmFps,51)
  assert.equal(p.ixgoUps,58)
  assert.equal(p.ixgoHits,2)
  assert.equal(p.wasmHits,0)
  assert.equal(p.counts.ixgoHits,3)
  assert.equal(p.counts.ixgoFps,2)
  assert.equal(p.gcCycles,1)
  assert.equal(p.ixgoMs,20)
  assert.equal(p.wasmMs,4)
  assert.equal(p.wasmHost,420)
  assert.equal(p.ixgoHost,null)
  assert.equal(p.gcMs,null)
  assert.equal(p.total,4)
  const idle = suitePoint(report,rows,[...rows.keys()],middle,'idle')
  assert.equal(idle.wasmFps,60)
  assert.equal(idle.gcCycles,9)
  assert.equal(suitePoint(report,rows,['2'],middle,'replay').wasmHits,null)
})

test('per-game differences keep both engine gaps separate from compiler changes', () => {
  const row = (wasmFps,ixgoFps)=>({wasmFps,ixgoFps})
  const a = row(42.11,43.04)
  const check = (b,same=false)=>compareGame('329220332',a,b,'Fps',1,same)
  const r = check(row(52.51,47.45))
  assert.equal(r.group,'overtook')
  assert.equal(r.b.gap.toFixed(2),'5.06')
  assert.equal(r.a.gap.toFixed(2),'-0.93')
  assert.equal(r.change.toFixed(2),'10.40')
  assert.equal(check(row(43,45)).group,'improved')
  assert.equal(check(row(43,null)).group,'missing')
  assert.equal(check(row(42.11,43.04),true).change,null)
  assert.equal(check(row(42,42)).group,'tied')
  assert.equal(compareGame('257',{wasmMs:20,ixgoMs:15},{wasmMs:8,ixgoMs:12},'Ms',-1,false).group,'overtook')
  const ids = readFileSync(new URL('../../corpus/manifest.csv',import.meta.url),'utf8')
    .trim().split(/\r?\n/).map(row=>row.split(',')).filter(row=>row[1]==='favorite').map(row=>row[0])
  for (const id of ids) assert.ok(gameNames[id]?.[0] && gameNames[id][1],id)
})


test('per-game history judges only pure compilation and keeps setup and commit identity', () => {
  const archived = {go2wasm:'a'.repeat(40),games:[{id:'1', wasmMs:9999}]}
  const first = {go2wasm:'b'.repeat(40),games:[{id:'1'}],browserCompile:{
    protocol:'paired-ispx-v1',games:[{id:'1',wasmMs:40,wasmPrepareMs:10,wasmTotalMs:51,
      ixgoMs:70,ixgoPrepareMs:35,ixgoTotalMs:102,xgoMs:12}]
  }}
  const reports = [archived,first]
  const view = mode => timingHistory(reports,reports.map(r=>gameRows(r,mode,'replay')[0]),'1',
    {t:en=>en,revision:sha=>sha,runLink:()=>'',table:(_,rows)=>JSON.stringify(rows)})
  const html = view('ready')
  assert.equal(view('total'),html)
  assert.equal(view('setup'),html)
  assert.equal(gameRows(first,'setup','replay')[0].wasmMs,10)
  assert.equal(gameRows(first,'ready','replay')[0].wasmMs,40)
  assert.equal(gameRows(first,'total','replay')[0].wasmMs,51)
  assert.ok(html.indexOf(first.go2wasm)<html.indexOf(archived.go2wasm))
  assert.match(html,/12.00.*10.00.*35.00.*40.00.*70.00.*57\.1%/)
  assert.doesNotMatch(html,/51\.00|102\.00|9999/)
  first.publication = {belowTarget:{'1':['compile']},withinTolerance:{'1':['fps']}}
  assert.doesNotMatch(view('ready'),/Within tolerance|Missed target/)
  assert.match(view('ready'),/tag warn/)
})

test('paired cells color the unrounded go2wasm to ixgo ratio', () => {
  for (const [metric,good,warn,bad] of [['compile',50,100,100.01],['fps',100,90,89.99]]) {
    assert.match(pairedMetric(good,100,metric),/tag good/)
    assert.match(pairedMetric(warn,100,metric),/tag warn/)
    assert.match(pairedMetric(bad,100,metric),/tag bad/)
    assert.doesNotMatch(pairedMetric(5,null,metric),/tag|%/)
    assert.doesNotMatch(pairedMetric(0,10,metric),/tag|%/)
  }
  assert.match(pairedMetric(50.001,100,'compile'),/tag warn">&gt;50\.0%/)
  assert.match(pairedMetric(99.999,100,'fps'),/tag warn">&lt;100\.0%/)
  assert.doesNotMatch(pairedMetric(1,2),/tag|%/)
})

test('suite measurements pair both engines by game before taking medians', () => {
  const rows = new Map([
    ['1',{input:'replay',xgoMs:1,wasmCompileMs:5,ixgoCompileMs:10,wasmFps:55,ixgoFps:50}],
    ['2',{input:'replay',xgoMs:2,wasmCompileMs:9,wasmFps:3}],
    ['3',{input:'idle',xgoMs:3,wasmFps:75,ixgoFps:80}]
  ])
  const median = a=>a.length ? a[Math.floor(a.length/2)] : null
  const point = suiteMeasurements(rows,['1','2','3'],median,'replay')
  assert.equal(point.xgoMs,2)
  assert.equal(point.wasmCompileMs,5)
  assert.equal(point.wasmFps,55)
  assert.equal(point.replaySummary,'1 / 3')
})

test('FPS filters use unrounded paired values and a strict high-FPS exception', () => {
  const check = (wasmFps, ixgoFps) => fpsTarget({wasmFps, ixgoFps})
  assert.equal(check(58, 59), false)
  assert.equal(check(58.0001, 59), true)
  assert.equal(check(55, 55), true)
  assert.equal(check(54.9999, 52), false)
  assert.equal(check(60, null), null)
})

test('only the fixed clock advances decoded samples and fires their ended events', () => {
  class AudioContext {
    createBufferSource() {
      return Object.assign(new EventTarget(), {buffer:{duration:1}, playbackRate:{value:1}})
    }
  }
  const window = { AudioContext }
  const mix = runInNewContext(readFileSync(new URL('./fixed-replay.js', import.meta.url), 'utf8') +
    '\nfixedAudioClock(1/60)', {window, Event})
  const context = new window.AudioContext()
  const sample = context.createBufferSource()
  const done = []
  sample.addEventListener('ended', () => done.push(context.currentTime))
  sample.start(0.25, 0.25)
  mix(30)
  sample.playbackRate.value = 2
  assert.equal(mix(44).ended, 0)
  assert.equal(mix(45).ended, 1)
  const loop = context.createBufferSource()
  loop.loop = true
  loop.start()
  assert.equal(mix(180).active, 1)
  loop.stop()
  assert.equal(mix(181).ended, 2)
  assert.deepEqual(done, [0.75])
  assert.equal(new AudioContext().createBufferSource().start, undefined)
})

test('SPX replay advances logical ticks without freezing an independent work clock', async () => {
  for (const clock of ['go2wasm', 'ixgo']) {
    for (const workClock of ['fixed', 'host', 'virtual']) {
      const window = {AudioContext: class {}}
      const mem = new WebAssembly.Memory({initial:1})
      const WebAssemblyAPI = {instantiate: async () => ({exports: {mem}})}
      class GdspxFuncs {}
      runInNewContext(readFileSync(new URL('./fixed-replay.js', import.meta.url), 'utf8'),
        {window, GdspxFuncs, WebAssembly: WebAssemblyAPI})
      const {info} = inputFor(undefined, '26831455', true, 60)
      const fixed = window.installFixedReplay(info, workClock)
      let elapsed = 0n
      const wall = () => ++elapsed
      const nano = sp => new DataView(mem.buffer).setBigInt64(sp+8, wall(), true)
      const go = {'runtime.nanotime1': nano, 'runtime.walltime': wall}
      const timer = {now: wall}
      await WebAssemblyAPI.instantiate(null, clock === 'ixgo' ? {gojs: go} : {'go2wasm.clock':timer})
      const read = () => {
        if (clock === 'go2wasm') return timer.now()
        go['runtime.nanotime1'](0)
        return new DataView(mem.buffer).getBigInt64(8, true)
      }
      fixed.advance()
      const first = read()
      const second = read()
      if (workClock === 'host') {
        assert.equal(timer.now, wall)
        assert.equal(go['runtime.walltime'], wall)
        assert.equal(go['runtime.nanotime1'], nano)
        assert.ok(second > first)
      } else if (workClock === 'virtual') {
        assert.equal(second - first, 100n)
      } else {
        assert.equal(second, first)
      }
      fixed.advance()
      assert.ok(read() > second)
      const result = await fixed.result()
      assert.equal(result.clock, clock)
      assert.equal(result.workClock, workClock)
      assert.equal(result.updates, 2)
    }
  }
  const replay = inputFor(undefined, '26831455', true, 60)
  assert.equal(replay.workClock, 'host')
  const chess = inputFor(undefined, '751225734', true, 60)
  assert.equal(chess.workClock, 'virtual')
  assert.equal(chess.info.sha256, '5b460424f3131df5495a4409a056245927931f9a81a82969277715a13e585aff')
  assert.equal(JSON.parse(replay.data).workClock, undefined)
})

test('Escape reaches the jump handler while the player is on screen', () => {
  const {info, data, workClock} = inputFor(undefined, '493120398', true, 60)
  assert.equal(workClock, 'host')
  assert.equal(info.kind, 'adapted')
  assert.equal(info.firstTick, 912)
  assert.equal(info.frames, 1898)
  const {frames} = JSON.parse(data)
  const jumps = frames.slice(0, 1072).flatMap(f =>
    (f.keyEvents || []).filter(e => e.key === 4194320).map(e => [f.frame,e.pressed]))
  assert.deepEqual(jumps, [912, 942, 972, 1002].flatMap(t => [[t,true], [t+6,false]]))
})
