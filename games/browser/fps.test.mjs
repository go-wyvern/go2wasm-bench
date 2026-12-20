import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inputFor } from './replay.cjs'
import { gameRows, suiteSizes } from '../../site/games.js'
import { monitorFrames } from '../player/fps.js'

function fixture() {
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
    ispx_guest_updates: 0,
    gdspx_dispatch(event) { return event }
  }
  const frames = []
  const cleanup = monitorFrames(win, time => frames.push(time))
  function tick() {
    win.ispx_guest_updates++
    assert.equal(win.gdspx_dispatch('OnEngineUpdate'), 'OnEngineUpdate')
  }
  return { gl, win, tick, frames, cleanup }
}

test('only count output with a new engine update and guest tick', () => {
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
  win.gdspx_dispatch('OnEngineUpdate')
  gl.drawArrays()
  assert.equal(frames.length, 1)
  tick()
  gl.drawArrays()
  assert.equal(frames.length, 2)
  assert.ok(frames[1] >= frames[0])
})

test('ignore hidden or failed frames and restore methods on disposal', () => {
  const {gl, win, tick, frames, cleanup} = fixture()
  win.document.hidden = true
  tick()
  gl.drawArrays()
  win.document.hidden = false
  win.ispx_guest_error = true
  tick()
  gl.drawArrays()
  win.ispx_guest_error = false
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
  assert.equal(digest.digest('hex'), '801a40782ad7a469d3112c5ebaa71a98c5608d420f0500b562c8461c597fa9e7')
  assert.equal(inputFor(undefined, '510460438', true).info.firstTick,93)
  assert.equal(inputFor(undefined, '1094936140', true).info.confirmTick,25)
  assert.equal(inputFor(undefined, '30746682', true).info.kind, 'sand-water')
  assert.equal(inputFor(undefined, '257', true).info.kind, 'scripted')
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
  assert.equal(digest.digest('hex'), 'ed1f0fe6ffbd0b0a12d3a7a66adb868a09eff760aa24960d8ae3a57e135c4e4e')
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

test('commit size ratios use generated Go and keep a fixed roster across replay filters', () => {
  const sample = {xgoStatus:'ok', wasmStatus:'ok', sourceBytes:200, goBytes:100, wasmBytes:1000}
  const games = [{...sample,id:'1'}, {...sample,id:'2',goBytes:400}]
  const report = {games, browserCompile:{games:[{id:'1',goBytes:100}]}}
  const roster = ['1','2']
  for (const mode of ['replay','idle','auto']) {
    const rows = new Map(gameRows(report,true,mode).map(g=>[g.id,g]))
    assert.equal(rows.get('1').sizeRatio,10)
    assert.equal(rows.get('2').sizeRatio,2.5)
    assert.deepEqual(suiteSizes(rows,roster),{goBytes:500,wasmBytes:2000,ratio:4})
    rows.delete('2')
    assert.equal(suiteSizes(rows,roster),null)
  }
  for (const invalid of [{goBytes:0},{goBytes:undefined},{xgoStatus:'not_run'},{wasmStatus:'failed'},{wasmBytes:0}]) {
    const [row] = gameRows({games:[{...sample,id:'1',...invalid}]},false,'auto')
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
    const [row] = gameRows(report,true,'auto',reference)
    assert.equal(row.ixgoFps,null)
    assert.equal(row.wasmFps,null)
  }
  assert.equal(gameRows(report,true,'auto')[0].wasmFps,44)
})
