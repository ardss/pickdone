/* W79 F2: the render-process-gone crash-reload timer must re-check isQuitting() at FIRE time.
 * Crash-time already checked isQuitting, but a crash just before a confirmed quit armed a 300ms
 * reload that fired INSIDE the will-quit flush window: the reloaded renderer never acks the quit
 * token (waits out the 2s cap) and its debounced writes could land after dbm.close(). The reload
 * schedule now lives behind the createCrashReloadTimer seam (windows.js), which re-checks the
 * quit state when the timer fires (same precedent as security-lock.js's rebuild timer).
 * Run: node --test tests/unit/main/crash-reload-fire-time-quit-guard.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const Module = require('module')
// windows.js destructures electron at module top — stub it (plain-node, no Electron boot).
const electronStub = { app: { getPath: () => process.env.TEMP || '/tmp', isPackaged: false }, BrowserWindow: class {}, ipcMain: { handle: () => {}, on: () => {} } }
const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electronStub
  return origLoad.call(this, request, parent, isMain)
}
process.on('exit', () => { Module._load = origLoad })

const windows = require('../../../src/main/windows.js')
const createCrashReloadTimer = windows.__createCrashReloadTimer

/** Manual injected clock: full control over fire order, no real timers. */
function makeClock () {
  const pending = new Map()
  let nextId = 1
  return {
    setTimeout: (fn, ms) => { const id = nextId++; pending.set(id, { fn, ms }); return id },
    clearTimeout: id => { pending.delete(id) },
    advance (ms) {
      for (const [id, t] of [...pending]) {
        if (t.ms <= ms) { pending.delete(id); t.fn() }
      }
    },
    get size () { return pending.size }
  }
}

test('W79 F2: reload fires after the delay when no quit is in flight', () => {
  const clock = makeClock()
  let reloads = 0
  const t = createCrashReloadTimer({ isQuitting: () => false, delayMs: 300, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout })
  t.schedule(() => { reloads++ })
  clock.advance(299)
  assert.equal(reloads, 0, 'not before the delay elapses')
  clock.advance(300)
  assert.equal(reloads, 1, 'exactly one reload at fire time')
})

test('W79 F2 RED: a quit confirmed during the 300ms delay DROPS the reload at fire time', () => {
  const clock = makeClock()
  let reloads = 0
  let quitting = false
  const t = createCrashReloadTimer({ isQuitting: () => quitting, delayMs: 300, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout })
  t.schedule(() => { reloads++ }) // crash armed the reload (pre-quit isQuitting() was still false)
  quitting = true // the user confirms quit inside the 300ms delay → will-quit flush window opens
  clock.advance(3000)
  assert.equal(reloads, 0, 'RED before the fix: reload() fired inside the flush window; now the fire-time guard drops it')
})

test('W79 F2: cancel() drops a pending reload (window closed before the timer fires)', () => {
  const clock = makeClock()
  let reloads = 0
  const t = createCrashReloadTimer({ isQuitting: () => false, delayMs: 300, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout })
  t.schedule(() => { reloads++ })
  t.cancel()
  clock.advance(1000)
  assert.equal(reloads, 0)
  assert.equal(clock.size, 0, 'no pending timer leaks after cancel')
})

test('W79 F2: a reschedule replaces the pending reload (exactly one fire for back-to-back crashes)', () => {
  const clock = makeClock()
  let reloads = 0
  const t = createCrashReloadTimer({ isQuitting: () => false, delayMs: 300, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout })
  t.schedule(() => { reloads++ })
  t.schedule(() => { reloads++ })
  assert.ok(clock.size <= 1, 'second schedule replaced, not stacked')
  clock.advance(1000)
  assert.equal(reloads, 1)
})

test('W79 F2: a throwing fire closure is swallowed (logged), never escapes the timer', () => {
  const clock = makeClock()
  const warns = []
  const t = createCrashReloadTimer({
    isQuitting: () => false,
    delayMs: 300,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    log: { warn: (...a) => warns.push(a.join(' ')) },
  })
  t.schedule(() => { throw new Error('destroyed object') })
  clock.advance(1000)
  assert.ok(warns.some(w => w.includes('reload failed')), 'failure logged, not thrown')
})
