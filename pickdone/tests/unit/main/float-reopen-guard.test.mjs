/*
 * Unit tests for src/main/float-reopen-guard.js — the quit-guarded destroy + delayed-reopen
 * tail shared by the tomato float's two rebuild paths. Uses a fake timer so the delay never
 * sleeps for real, and pins: the destroy of a live window, the arm-time quit guard (no timer
 * at all), the fire-time quit guard (timer armed but reopen dropped), the reopen-failure
 * warning, and the non-function quit probe reset.
 * Run: node --test tests/unit/main/float-reopen-guard.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { createFloatReopenGuard, REOPEN_DELAY_MS } = require('../../../src/main/float-reopen-guard.js')

/** A controllable fake setTimeout: callbacks are captured, never auto-fired. */
function fakeTimer () {
  const pending = []
  const setT = (fn, ms) => { pending.push({ fn, ms }); return { unref () {} } }
  return {
    setT,
    pending,
    fireAll () { while (pending.length) pending.shift().fn() },
    lastMs: () => (pending.length ? pending[pending.length - 1].ms : null)
  }
}

const silentLog = { warn: () => {}, info: () => {} }

test('REOPEN_DELAY_MS is the documented 500ms default', () => {
  assert.equal(REOPEN_DELAY_MS, 500)
})

test('a live window is destroyed and reopen is scheduled after the delay', () => {
  const timer = fakeTimer()
  const destroyed = []
  let reopened = 0
  const guard = createFloatReopenGuard({
    getWindow: () => ({ isDestroyed: () => false, destroy: () => destroyed.push(1) }),
    reopen: () => { reopened++ },
    log: silentLog,
    setTimeout: timer.setT
  })
  guard.setQuitProbe(() => false)
  guard.destroyAndScheduleReopen('test')
  assert.deepEqual(destroyed, [1], 'the half-dead window is destroyed immediately')
  assert.equal(timer.lastMs(), 500, 'the documented delay is used')
  assert.equal(reopened, 0, 'nothing reopens before the delay fires')
  timer.fireAll()
  assert.equal(reopened, 1)
})

test('an already-destroyed window is left alone but the reopen still schedules', () => {
  const timer = fakeTimer()
  const guard = createFloatReopenGuard({
    getWindow: () => ({ isDestroyed: () => true, destroy: () => { throw new Error('destroy on destroyed') } }),
    reopen: () => {},
    log: silentLog,
    setTimeout: timer.setT
  })
  guard.destroyAndScheduleReopen('test')
  assert.equal(timer.pending.length, 1, 'the schedule survives a no-op destroy')
})

test('a quit in flight at arm time keeps the float down: no timer is even armed', () => {
  const timer = fakeTimer()
  let reopened = 0
  const warns = []
  const guard = createFloatReopenGuard({
    getWindow: () => null,
    reopen: () => { reopened++ },
    log: { ...silentLog, warn: m => warns.push(String(m)) },
    setTimeout: timer.setT
  })
  guard.setQuitProbe(() => true)
  guard.destroyAndScheduleReopen('quit-arm')
  assert.deepEqual(timer.pending, [], 'no timer armed while quitting')
  assert.equal(reopened, 0)
  assert.ok(warns.some(w => w.includes('quit in flight at rebuild arm time')), 'the reason rides the warning')
})

test('a quit confirmed while the delay runs drops the reopen at fire time', () => {
  const timer = fakeTimer()
  let reopened = 0
  let quitting = false
  const warns = []
  const guard = createFloatReopenGuard({
    getWindow: () => null,
    reopen: () => { reopened++ },
    log: { ...silentLog, warn: m => warns.push(String(m)) },
    setTimeout: timer.setT
  })
  guard.setQuitProbe(() => quitting)
  guard.destroyAndScheduleReopen('quit-fire')
  quitting = true
  timer.fireAll()
  assert.equal(reopened, 0, 'the fire-time guard wins')
  assert.ok(warns.some(w => w.includes('quit confirmed during the rebuild delay')), 'the fire-time drop is loud')
})

test('a throwing reopen is demoted to a warning instead of crashing the timer', () => {
  const timer = fakeTimer()
  const warns = []
  const guard = createFloatReopenGuard({
    getWindow: () => null,
    reopen: () => { throw new Error('window create failed') },
    log: { ...silentLog, warn: (m, e) => warns.push(String(m) + String(e && e.message)) },
    setTimeout: timer.setT
  })
  guard.destroyAndScheduleReopen('boom')
  timer.fireAll()
  assert.ok(warns.some(w => w.includes('rebuild failed (boom)')), 'the failure is logged with the reason')
  assert.ok(warns.some(w => w.includes('window create failed')))
})

test('a non-function quit probe is reset to null (never treats junk as a quit)', () => {
  const timer = fakeTimer()
  let reopened = 0
  const guard = createFloatReopenGuard({
    getWindow: () => null,
    reopen: () => { reopened++ },
    log: silentLog,
    setTimeout: timer.setT
  })
  guard.setQuitProbe('not-a-function')
  guard.destroyAndScheduleReopen('junk-probe')
  timer.fireAll()
  assert.equal(reopened, 1, 'junk probe behaves like no quit in flight')
})

test('a custom delayMs is honored; the fire-time probe throwing reads as not-quitting', () => {
  const timer = fakeTimer()
  const guard = createFloatReopenGuard({
    getWindow: () => null,
    reopen: () => {},
    log: silentLog,
    delayMs: 42,
    setTimeout: timer.setT
  })
  guard.setQuitProbe(() => { throw new Error('probe exploded') })
  guard.destroyAndScheduleReopen('custom')
  assert.equal(timer.lastMs(), 42, 'the injected delay is used')
  assert.equal(timer.pending.length, 1, 'a throwing probe never blocks the rebuild')
})
