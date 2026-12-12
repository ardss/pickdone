/*
 * Unit tests for src/main/lan-sync/boot-enable.js — the boot-time sync-enable retry ladder:
 * fast arm (3 transient retries 5s apart), late arm (ONE more attempt after 60s), then the
 * visible degradation (ONE notification + ONE 'sync-degraded' syncEvent). The electron
 * Notification import is intercepted with a recording fake; the timers run under node:test's
 * mock clock so no test sleeps for real. Also pins bootEnableIfConfigured's gate: the
 * enabled flag is read, a disabled config never starts sync, and a throwing getter is
 * warn-only.
 * Run: node --test tests/unit/main/lan-sync-boot-enable.test.mjs
 */
import { test, afterEach, vi } from 'vitest'

// fake timers never leak from one test into the next
afterEach(() => vi.useRealTimers())
import assert from 'node:assert/strict'
import { Module, createRequire } from 'node:module'

// Recording fake Notification BEFORE the module under test is loaded (electron is required
// lazily inside syncDegradedNotice, but installing early keeps the seam in one place).
const notifications = []
let supported = true
const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return {
      Notification: class FakeNotification {
        constructor (cfg) { this.cfg = cfg; this.handlers = new Map(); notifications.push(this) }
        static isSupported () { return supported }
        on (ev, fn) { this.handlers.set(ev, fn) }
        show () { this.shown = true }
      }
    }
  }
  return origLoad.call(this, request, parent, isMain)
}
process.on('exit', () => { Module._load = origLoad })

const require = createRequire(import.meta.url)
const { mt } = require('../../../src/main/i18n.js')
const {
  bootEnableIfConfigured, bootEnableWithRetry, syncDegradedNotice,
  BOOT_ENABLE_ATTEMPTS, BOOT_ENABLE_RETRY_MS, BOOT_ENABLE_LATE_RETRY_MS
} = require('../../../src/main/lan-sync/boot-enable.js')

afterEach(() => { notifications.length = 0 })

const flush = () => new Promise(r => setImmediate(r))

function makeLogger () {
  const lines = { warn: [], error: [], info: [] }
  return {
    lines,
    warn: (...a) => lines.warn.push(a.join(' ')),
    error: (...a) => lines.error.push(a.join(' ')),
    info: (...a) => lines.info.push(a.join(' '))
  }
}

test('the ladder constants match the documented 3x5s fast arm and 60s late arm', () => {
  assert.equal(BOOT_ENABLE_ATTEMPTS, 3)
  assert.equal(BOOT_ENABLE_RETRY_MS, 5000)
  assert.equal(BOOT_ENABLE_LATE_RETRY_MS, 60000)
})

test('a clean startSync succeeds on the first attempt with no retries', async t => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const log = makeLogger()
  let starts = 0
  bootEnableWithRetry({ startSync: async () => { starts++ }, log, emitSyncEvent: () => {} })
  await flush()
  assert.equal(starts, 1)
  assert.deepEqual(log.lines.error, [], 'no error for a clean boot')
  vi.advanceTimersByTime(120000) // nothing was scheduled
  assert.equal(starts, 1)
})

test('a non-transient failure skips the fast arm and goes straight to the late arm', async t => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const log = makeLogger()
  const attempts = []
  bootEnableWithRetry({
    startSync: async () => { attempts.push(1); throw new Error('EACCES: permission denied') },
    log,
    emitSyncEvent: () => {}
  })
  await flush()
  assert.equal(attempts.length, 1, 'no 5s retry after a permanent error')
  assert.ok(log.lines.error[0].includes('startup enable failed'), 'the failure is logged')
  // late arm at 60s (two flushes: the late arm chains several microtask hops after the timer)
  vi.advanceTimersByTime(60000)
  await flush()
  await flush()
  assert.equal(attempts.length, 2, 'the late arm ran exactly once')
  assert.equal(notifications.length, 1, 'the degradation surfaced as ONE notification')
  assert.equal(notifications[0].cfg.title, mt('appName'))
  assert.equal(notifications[0].cfg.body, mt('syncDegradedBody'))
  assert.equal(notifications[0].shown, true)
})

test('transient failures burn the fast arm (3 tries) before the late arm', async t => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const log = makeLogger()
  const attempts = []
  bootEnableWithRetry({
    startSync: async () => { attempts.push(1); throw new Error('listen EADDRINUSE: address already in use') },
    log,
    emitSyncEvent: () => {}
  })
  await flush()
  assert.equal(attempts.length, 1)
  vi.advanceTimersByTime(5000)
  await flush()
  assert.equal(attempts.length, 2)
  vi.advanceTimersByTime(5000)
  await flush()
  assert.equal(attempts.length, 3, 'the third try is the last of the fast arm')
  assert.ok(log.lines.warn.some(l => l.includes('attempt 1/3')), 'each retry is logged')
  vi.advanceTimersByTime(60000)
  await flush()
  await flush()
  assert.equal(attempts.length, 4, 'one late retry after the storm window')
})

test('a late-arm success clears the degradation without any notification', async t => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const log = makeLogger()
  const attempts = []
  let stormOver = false
  const events = []
  bootEnableWithRetry({
    startSync: async () => {
      attempts.push(1)
      if (!stormOver) throw new Error('listen EADDRINUSE: busy')
    },
    log,
    emitSyncEvent: (n, p) => events.push([n, p])
  })
  await flush()
  assert.equal(attempts.length, 1)
  vi.advanceTimersByTime(60000) // fires attempt 1's retry sleep; attempt 2 arms its own sleep
  await flush()
  vi.advanceTimersByTime(60000) // fires attempt 2's retry sleep; attempt 3 burns out and arms the late retry
  await flush()
  await flush()
  assert.equal(attempts.length, 3, 'the fast arm burned out; the late arm is armed but not fired')
  assert.deepEqual(events, [], 'no degraded event while the late arm is still pending')
  stormOver = true // the storm window passed: the late attempt finds the port free
  vi.advanceTimersByTime(60000) // fires the 60s late arm
  await flush()
  await flush()
  await flush() // the success log rides one microtask hop behind the late-arm call
  assert.equal(attempts.length, 4, 'the late arm ran exactly once more and succeeded')
  assert.deepEqual(events, [], 'no degraded event when the late arm recovers')
  assert.equal(notifications.length, 0)
  assert.ok(log.lines.info.some(l => l.includes('late startup enable succeeded')))
})

test('syncDegradedNotice: an unsupported notification still emits the sync event once', () => {
  const events = []
  const warns = []
  supported = false
  try {
    syncDegradedNotice(makeLogger(), (n, p) => events.push([n, p]))
  } finally { supported = true }
  assert.deepEqual(events, [['sync-degraded', { reason: 'boot-enable-failed' }]])
  assert.equal(notifications.length, 0)
  assert.ok(warns.length === 0)
})

test('bootEnableIfConfigured: the flag gates everything; a throwing getter is warn-only', () => {
  const log = makeLogger()
  let starts = 0
  assert.equal(bootEnableIfConfigured({ settingGet: () => false, enabledKey: 'k', startSync: () => { starts++ }, log }), false, 'disabled -> no boot enable')
  assert.equal(starts, 0)
  assert.equal(bootEnableIfConfigured({ settingGet: () => true, enabledKey: 'k', startSync: () => { starts++ }, log }), true, 'enabled -> the ladder is armed')
  assert.equal(starts, 1, 'the first fast-arm attempt runs immediately')
  assert.equal(bootEnableIfConfigured({ settingGet: () => { throw new Error('settings db locked') }, enabledKey: 'k', startSync: () => {}, log }), false, 'a throwing getter reads as disabled')
  assert.ok(log.lines.warn[0].includes('settings db locked'), 'the getter failure is a loud warning, not a crash')
})
