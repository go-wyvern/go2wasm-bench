import test from 'node:test'
import assert from 'node:assert/strict'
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
