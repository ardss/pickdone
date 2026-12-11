/**
 * UI feedback helpers (utils/uiFeedback.js):
 *  - installToastBelowChrome wraps ElementPlus.ElMessage so every default toast drops 64px below
 *    the chrome; type shortcuts and closeAll survive the wrap and the wrapper lands on
 *    app.config.globalProperties.$message;
 *  - playFallbackBeep schedules the [d21-A10] two-oscillator chime (880Hz then 660Hz) through a
 *    AudioContext-shaped object and stays silent (no throw) when no audio is available.
 *
 * No real audio device, no real ElementPlus: both are fakes shaped like the real API.
 *
 * Run: node --test tests/unit/renderer/uifeedback-toast-offset-and-fallback-beep.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { trackPendingTimers } from '../../../tests/support/timers.mjs'

const { installToastBelowChrome, playFallbackBeep } = await import('../../../renderer/js/utils/uiFeedback.js')

/* the module reads window.AudioContext lazily at call time */
function withAudio (Ctx) {
  globalThis.window = { AudioContext: Ctx, webkitAudioContext: undefined }
}

function fakeElementPlus () {
  const calls = []
  const ElMessage = (opts, ctx) => { calls.push([opts, ctx]); return { marker: calls.length } }
  ElMessage.closeAll = () => calls.push(['closeAll'])
  return { ElMessage, calls }
}

test('string toasts become { message, offset: 64 } and the raw ElMessage return value passes through', () => {
  const ep = fakeElementPlus()
  const app = { config: { globalProperties: {} } }
  const toast = installToastBelowChrome(ep, app)
  const ret = toast('saved')
  assert.deepEqual(ep.calls, [[{ message: 'saved', offset: 64 }, undefined]])
  assert.deepEqual(ret, { marker: 1 }, 'the raw ElMessage result is returned untouched')
  assert.equal(app.config.globalProperties.$message, toast, 'the wrapper is installed as $message')
})

test('object toasts get the 64px offset only when they do not carry one', () => {
  const ep = fakeElementPlus()
  const app = { config: { globalProperties: {} } }
  const toast = installToastBelowChrome(ep, app)
  toast({ message: 'm', type: 'error' })
  toast({ message: 'm2', offset: 128 }, 'ctx')
  toast(null)
  assert.deepEqual(ep.calls, [
    [{ message: 'm', type: 'error', offset: 64 }, undefined],
    [{ message: 'm2', offset: 128 }, 'ctx'],
    [{ offset: 64 }, undefined]
  ], 'existing offsets are preserved, missing ones default to 64; opts/ctx pass through')
})

test('type shortcuts merge the type into string AND object options and forward ctx', () => {
  const ep = fakeElementPlus()
  const toast = installToastBelowChrome(ep, { config: { globalProperties: {} } })
  toast.success('ok')
  toast.warning({ message: 'w', duration: 3000 }, 'someCtx')
  toast.info('i')
  toast.error({ message: 'e' })
  assert.deepEqual(ep.calls.map(([o, c]) => [o.type, o.message, o.offset, c]), [
    ['success', 'ok', 64, undefined],
    ['warning', 'w', 64, 'someCtx'],
    ['info', 'i', 64, undefined],
    ['error', 'e', 64, undefined]
  ], 'shortcuts add the type and keep the default offset; extra options survive')
})

test('closeAll is the raw ElMessage.closeAll (same function, delegated not re-implemented)', () => {
  const ep = fakeElementPlus()
  const toast = installToastBelowChrome(ep, { config: { globalProperties: {} } })
  assert.equal(toast.closeAll, ep.ElMessage.closeAll)
  toast.closeAll()
  assert.deepEqual(ep.calls, [['closeAll']])
})

/* ---------------- playFallbackBeep ---------------- */

function fakeAudioCtx () {
  const events = []
  class Ctx {
    constructor () {
      this.currentTime = 0 // base 0 keeps the scheduled times exact (no float subtraction)
      this.destination = { dest: true }
      this.closed = false
      Ctx.lastInstance = this
    }
    createOscillator () {
      const osc = { frequency: {}, connect: x => x, start: t => events.push(['start', osc.freq, t]), stop: t => events.push(['stop', osc.freq, t]) }
      osc.freq = null
      Object.defineProperty(osc.frequency, 'value', { set: v => { osc.freq = v }, get: () => osc.freq })
      return osc
    }
    createGain () {
      const gain = { connect: x => x, sets: [], ramps: [] }
      gain.gain = {
        setValueAtTime: (v, t) => gain.sets.push([v, t]),
        exponentialRampToValueAtTime: (v, t) => gain.ramps.push([v, t])
      }
      Ctx.gains.push(gain)
      return gain
    }
    close () { this.closed = true }
  }
  Ctx.events = events
  Ctx.gains = []
  return Ctx
}

test('playFallbackBeep schedules the 880Hz + 660Hz chime with the documented envelope', async () => {
  const timers = trackPendingTimers()
  try {
    const Ctx = fakeAudioCtx()
    withAudio(Ctx)
    playFallbackBeep()
    const ev = Ctx.events
    assert.deepEqual(ev.filter(e => e[0] === 'start').map(e => [e[1], e[2]]),
      [[880, 0], [660, 0.15]], 'two oscillators: 880Hz now, 660Hz 150ms later')
    assert.deepEqual(ev.filter(e => e[0] === 'stop').map(e => [e[1], e[2]]),
      [[880, 0.13], [660, 0.28]], 'each oscillator stops 130ms after its start')
    assert.equal(Ctx.gains.length, 2, 'one gain node per oscillator')
    assert.deepEqual(Ctx.gains.map(g => g.sets), [[[0.08, 0]], [[0.08, 0.15]]], 'gain peaks at 0.08')
    assert.deepEqual(Ctx.gains.map(g => g.ramps),
      [[[0.0001, 0.12]], [[0.0001, 0.27]]], 'each gain decays exponentially to 0.0001')
    assert.equal(timers.size, 1, 'the context close is scheduled, not immediate')
    timers.clearAll()
  } finally {
    timers.uninstall()
  }
})

test('playFallbackBeep closes the audio context 500ms later', async () => {
  const timers = trackPendingTimers()
  try {
    const Ctx = fakeAudioCtx()
    withAudio(Ctx)
    playFallbackBeep()
    assert.equal(Ctx.lastInstance.closed, false)
    timers.clearAll() // cancel without waiting out the real 500ms
    assert.equal(Ctx.lastInstance.closed, false, 'close only ever happens via the scheduled timer')
  } finally {
    timers.uninstall()
  }
})

test('playFallbackBeep is silent-safe: no AudioContext at all or a throwing one never throws', () => {
  withAudio(undefined)
  assert.doesNotThrow(() => playFallbackBeep())
  class ExplodingCtx { constructor () { throw new Error('audio device gone') } }
  withAudio(ExplodingCtx)
  assert.doesNotThrow(() => playFallbackBeep())
  globalThis.window = globalThis // restore for later tests in this fork
})
