/** unregisterAll must also clear pending hotkey backoff retry timers.
 *
 * The returned unregisterAll (shutdown/relaunch path) disarms every pending 3s/12s/30s retry
 * timer before dropping the globalShortcut registrations — otherwise the timers keep firing
 * afterwards and re-register hotkeys into a tearing-down app (same hygiene applyShortcuts applies
 * on rebind). Without unregisterAll the retries still fire (live path preserved).
 *
 * Harness: shortcuts.js loaded with an electron stub (globalShortcut.register always conflicted,
 * so retries arm).
 * Run: node --test tests/unit/main/shortcuts-unregisterall-clears-retries.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'

const ROOT = path.resolve(import.meta.dirname, '../../..')

/** Load shortcuts.js with an electron stub; returns { mod, registrations, timers }. */
function freshShortcuts () {
  const require_ = createRequire(import.meta.url)
  const registrations = []
  const electronStub = {
    globalShortcut: {
      register: (accel) => { registrations.push(accel); return false }, // always conflicted → retries arm
      unregisterAll: () => { registrations.length = 0 }
    },
    ipcMain: { on: () => {} }
  }
  const Module = require_('module')
  const resolved = require_.resolve(path.join(ROOT, 'src/main/shortcuts.js'))
  delete require_.cache[resolved]
  const origLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electronStub
    return origLoad.call(this, request, parent, isMain)
  }
  let mod
  try { mod = require_(resolved) } finally { Module._load = origLoad }
  // Fake timer wheel: hand out plain marker objects; fired() runs a due callback.
  const timers = new Set()
  const api = mod.createShortcuts({
    getMainWindow: () => null,
    showMainOrLock: () => {},
    quickAdd: { toggle: () => {} },
    i18n: { mt: k => k },
    log: { warn: () => {} }
  }, {
    setTimeout: (fn, ms) => { const t = { fn, ms }; timers.add(t); return t },
    clearTimeout: t => timers.delete(t)
  })
  const fireDue = () => { for (const t of [...timers]) { timers.delete(t); t.fn() } }
  return { api, registrations, timers, fireDue }
}

const CONF = { toggleMainWindow: 'ctrl+shift+t' } // taken at first attempt → 3 backoff retries arm

/** The isolation gate reads TODO_DB_DIR OR TODO_USER_DATA_DIR (src/main/user-dir.js hasIsolationEnv).
 *  An isolated instance never registers, so a value inherited from the runner's environment
 *  (CI's ubuntu job) made both scenarios below pass the gate with zero attempts. Clear BOTH
 *  for the scenario and put them back afterwards. */
function withoutIsolationEnv (fn) {
  const saved = {}
  for (const k of ['TODO_DB_DIR', 'TODO_USER_DATA_DIR']) { saved[k] = process.env[k]; delete process.env[k] }
  try { return fn() } finally { for (const k of Object.keys(saved)) if (saved[k] !== undefined) process.env[k] = saved[k] }
}

test('pending retry timers are disarmed by unregisterAll (no post-shutdown hotkey re-registration)', () => {
  const { api, registrations, timers, fireDue } = freshShortcuts()
  withoutIsolationEnv(() => {
    assert.equal(api.applyShortcuts(CONF), undefined)
    assert.equal(registrations.length, 1, 'first attempt registered (and failed)')
    assert.equal(timers.size, 3, '3s/12s/30s backoff retry timers armed')
    api.unregisterAll()
    assert.equal(timers.size, 0, 'red before the fix: retry timers survived unregisterAll')
    fireDue()
    assert.equal(registrations.length, 0, 'no retry re-registered a hotkey after unregisterAll')
  })
})

test('without unregisterAll the retries still fire (behavior preserved on the live path)', () => {
  const { api, registrations, timers, fireDue } = freshShortcuts()
  withoutIsolationEnv(() => {
    api.applyShortcuts(CONF)
    fireDue()
    assert.ok(registrations.length > 1, 'retry attempts still happen when NOT unregistered')
    assert.equal(timers.size > 0 || registrations.length >= 4, true, 'backoff pipeline intact')
  })
})
