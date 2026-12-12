/*
 * Unit tests for renderer/js/store/settings.js — the settings module's trust-boundary
 * behaviour, driven through the store's own actions/mutations with an injected context and a
 * stubbed window.todoAPI. Pins the real contracts: the update action's locale enum gate, the
 * numeric-string coercion and null-drop for cleared inputs, the tomato runtime ledger mirror,
 * the IPC result reporting; updateExternal's own-echo suppression (dbMirror exact-stamp set),
 * the per-key tour-ledger merge, and the sanitize whitelist; and initFromDb's boot decisions
 * (shortcut seeding from config.json, the durably parked unflushed blob winning over the DB,
 * read-error preservation, LS-newer write-back stamped with the snapshot age, schema downgrade
 * refusal, the DEFAULT_SETTINGS whitelist, and the main-consumed diff riding the update action).
 * Run: node --test tests/unit/store/settings-trust-boundaries.test.mjs
 */
import '../../support/shims.mjs'
import { test, beforeEach, afterEach } from 'vitest'
import assert from 'node:assert/strict'

import settings, { mainConsumedSettingsDiff } from '../../../renderer/js/store/settings.js'
import {
  DEFAULT_SETTINGS, SETTINGS_SCHEMA_V, MAIN_CONSUMED_SETTINGS,
} from '../../../renderer/js/store/settings-schema.js'
import { mirrorToDb, consumeUnflushed } from '../../../renderer/js/utils/dbMirror.js'
import { trackPendingTimers } from '../../support/timers.mjs'

const stubs = { dbCalls: [], ipc: {}, getSettingsResult: undefined }
function installBridge () {
  globalThis.window.todoAPI = {
    dbCall: async (op, params) => {
      stubs.dbCalls.push([op, params])
      if (op === 'getMeta') return stubs.metaGet ? stubs.metaGet(params) : null
      return {}
    },
    updateSettings: async patch => {
      stubs.ipc.updateSettings = stubs.ipc.updateSettings || []
      stubs.ipc.updateSettings.push(patch)
      return { ok: true }
    },
    setAppLocale: loc => { stubs.ipc.setAppLocale = loc },
    getSettings: async () => stubs.getSettingsResult
  }
}

/** A minimal store context bound to the module's live state. Inside a namespaced module the
 *  actions call commit('updateSettings') / dispatch('update') with BARE names — Vuex resolves
 *  them against the module; the helper mirrors that. */
function ctx () {
  const calls = { commits: [], dispatches: [] }
  const bare = t => String(t).includes('/') ? String(t).split('/')[1] : String(t)
  const c = {
    state: settings.state,
    commit: (type, payload, opts) => {
      calls.commits.push([type, payload, opts])
      const mut = bare(type)
      if (settings.mutations[mut]) settings.mutations[mut](settings.state, payload)
    },
    dispatch: async (type, payload) => {
      calls.dispatches.push([type, payload])
      const act = bare(type)
      if (settings.actions[act]) return settings.actions[act](c, payload)
    }
  }
  c.calls = calls
  return c
}

const tick = (ms = 5) => new Promise(r => setTimeout(r, ms))

/** Pristine state snapshot (taken once at import): each test starts from it, so a previous
 *  test's writes cannot leak into the next assertion. */
const pristine = JSON.parse(JSON.stringify(settings.state))

function resetState () {
  for (const k of Object.keys(settings.state)) {
    if (!(k in DEFAULT_SETTINGS) && !['onboardingToursSeen', 'shortcutKeySettings', 'foldedTodoList', '_lsAt'].includes(k)) delete settings.state[k]
  }
  Object.assign(settings.state, JSON.parse(JSON.stringify(pristine)))
}

/** The setup.mjs LS stub has no clear(): wipe the keys these tests touch. */
function wipeLs () {
  const n = globalThis.localStorage.length
  for (let i = n - 1; i >= 0; i--) {
    const k = globalThis.localStorage.key(i)
    if (k != null) globalThis.localStorage.removeItem(k)
  }
}

beforeEach(() => {
  wipeLs()
  resetState()
  stubs.dbCalls.length = 0
  stubs.ipc = {}
  stubs.metaGet = null
  stubs.getSettingsResult = undefined
  installBridge()
})

// The persist (150ms LS) and mirror (2s) debounce timers a test leaves armed are cancelled
// after it, so a late fire cannot pollute the next test's LS watermark or dbCall record. The
// tests used to sleep 2.4s after every one of them for the timers to fire; cancelling them gives
// the same isolation without the wait.
const timers = trackPendingTimers()

afterEach(() => { timers.clearAll() })

afterEach(() => { delete globalThis.window.todoAPI })

test('update: an illegal appLocale is rejected at the action boundary and never seats', async () => {
  const c = ctx()
  globalThis.localStorage.setItem('appLocale', 'zh-CN')
  const r = await settings.actions.update(c, { weatherCity: 'X', appLocale: 'fr-FR' })
  assert.equal(r.ok, true)
  assert.equal(settings.state.weatherCity, 'X')
  assert.equal(settings.state.appLocale, DEFAULT_SETTINGS.appLocale, 'the junk locale never seats in state')
  assert.equal(stubs.ipc.setAppLocale, undefined, 'the hot-apply IPC never fires for a junk locale')
  assert.equal(globalThis.localStorage.getItem('appLocale'), 'zh-CN', 'the LS boot cache keeps the legal locale')
})

test('update: numeric strings coerce; null and junk numerics drop so live values survive', async () => {
  const c = ctx()
  const before = settings.state.tomatoTime
  const r = await settings.actions.update(c, { tomatoTime: '30', restTime: null, dailyTomatoTarget: 'not-a-number' })
  assert.equal(r.ok, true)
  assert.equal(settings.state.tomatoTime, 30, 'a numeric string coerces')
  assert.equal(settings.state.restTime, DEFAULT_SETTINGS.restTime, 'a cleared (null) numeric keeps the current value')
  assert.equal(settings.state.dailyTomatoTarget, DEFAULT_SETTINGS.dailyTomatoTarget)
  assert.notEqual(settings.state.tomatoTime, before)
})

test('update: duration keys mirror into the tomato runtime ledger via the root commit', async () => {
  const c = ctx()
  await settings.actions.update(c, { tomatoTime: 40 })
  const ledger = c.calls.commits.find(([t]) => t === 'tomato/patch')
  assert.ok(ledger, 'the ledger mirror commits into the tomato module')
  assert.deepEqual(ledger[1], { tomatoTime: 40 })
})

test('update: the updateSettings IPC result is reported, not swallowed', async () => {
  const c = ctx()
  const ok = await settings.actions.update(c, { weatherCity: 'a' })
  assert.deepEqual(ok, { ok: true })
  assert.deepEqual(stubs.ipc.updateSettings.at(-1).weatherCity, 'a')

  globalThis.window.todoAPI.updateSettings = async () => { throw new Error('bridge gone') }
  const bad = await settings.actions.update(c, { weatherCity: 'b' })
  assert.equal(bad.ok, false, 'an IPC failure reports ok:false (the shortcuts tab must not show saved)')
  assert.ok(bad.error && /bridge gone/.test(bad.error.message))
})

test('updateExternal: a bare patch is sanitized; unknown keys never reach live state', async () => {
  const c = ctx()
  await settings.actions.updateExternal(c, { weatherCity: ' inbound ', habitsJunk: { x: 1 }, tomatoTime: '999' })
  assert.equal(settings.state.weatherCity, ' inbound ', 'a declared string key rides through the sanitizer')
  assert.equal(settings.state.habitsJunk, undefined, 'an unknown key is dropped')
  assert.equal(settings.state.tomatoTime, 180, 'a declared numeric coerces AND clamps on the inbound boundary (tomatoTime max 180)')
})

test('updateExternal: the tour ledger merges per key (a peer never erases this device entries)', async () => {
  const c = ctx()
  settings.state.onboardingToursSeen = { welcome: 1 }
  await settings.actions.updateExternal(c, { patch: { onboardingToursSeen: { wizard: 2 } } })
  assert.deepEqual(settings.state.onboardingToursSeen, { welcome: 1, wizard: 2 }, 'the inbound map merges per key, not wholesale')
})

test('updateExternal: a patch whose origin stamp this window queued is our own echo and is dropped', async () => {
  const c = ctx()
  const before = settings.state.weatherCity
  // queue an own mirror generation: immediate write lands in the stubbed dbCall
  mirrorToDb('db.settingsState', { ...settings.state, _savedAt: 1717000000000, schemaV: SETTINGS_SCHEMA_V }, true)
  await tick()
  const ownStamp = stubs.dbCalls.find(([op]) => op === 'setMeta')
  assert.ok(ownStamp, 'the mirror write landed')
  const n0 = stubs.dbCalls.length
  await settings.actions.updateExternal(c, { patch: { weatherCity: 'echo' }, originSavedAt: 1717000000000 })
  assert.equal(stubs.dbCalls.length, n0, 'the echo is suppressed (no new IPC traffic)')
  assert.equal(settings.state.weatherCity, before, 'live state untouched by the echo')
  // a foreign stamp passes through
  await settings.actions.updateExternal(c, { patch: { weatherCity: 'peer' }, originSavedAt: 12345 })
  assert.equal(settings.state.weatherCity, 'peer')
})

test('initFromDb: the default shortcut map is seeded from the machine config before the DB restore', async () => {
  const c = ctx()
  settings.state.shortcutKeySettings = { ...DEFAULT_SETTINGS.shortcutKeySettings }
  stubs.getSettingsResult = { shortcutKeySettings: { ...DEFAULT_SETTINGS.shortcutKeySettings, toggleTomato: 'Ctrl+9' } }
  stubs.metaGet = () => null // no DB mirror
  await settings.actions.initFromDb(c)
  const upd = c.calls.dispatches.find(([t]) => t === 'update')
  assert.ok(upd, 'the seed rides the update action so the IPC fires')
  assert.equal(upd[1].shortcutKeySettings.toggleTomato, 'Ctrl+9')
})

test('initFromDb: a durably parked unflushed blob wins over the DB copy and is re-mirrored', async () => {
  const c = ctx()
  // the parked blob is by construction the newest LS copy: its values are ALREADY live in state
  settings.state.tomatoTime = 55
  globalThis.localStorage.setItem('dbMirror.unflushed.db.settingsState',
    JSON.stringify({ at: 1, blob: { tomatoTime: 55 } }))
  stubs.metaGet = () => JSON.stringify({ tomatoTime: 999, _savedAt: 500 })
  await settings.actions.initFromDb(c)
  await tick(2300) // the re-mirror is debounced (2s)
  assert.equal(settings.state.tomatoTime, 55, 'the stale DB blob does not drown the parked LS copy')
  assert.equal(consumeUnflushed('db.settingsState'), null, 'the park marker is consumed')
  const put = stubs.dbCalls.filter(([op]) => op === 'setMeta')
  assert.ok(put.length >= 1, 'the live state is re-mirrored with a fresh retry budget')
  assert.ok(JSON.parse(put.at(-1)[1][1]).tomatoTime === 55)
})

test('initFromDb: a DB read failure preserves both sides (no defaults write-back)', async () => {
  const c = ctx()
  globalThis.window.todoAPI.dbCall = async (op) => { if (op === 'getMeta') throw new Error('bridge busy') }
  const before = JSON.stringify(settings.state.weatherCity)
  const n0 = stubs.dbCalls.length
  await settings.actions.initFromDb(c)
  assert.equal(JSON.stringify(settings.state.weatherCity), before)
  assert.equal(stubs.dbCalls.length, n0, 'no write-back after a read error (the DB copy must not drown)')
})

test('initFromDb: LS newer than the DB writes back, stamped with the snapshot age', async () => {
  const c = ctx()
  const lsAt = Date.now() - 1000
  globalThis.localStorage.setItem('settingsMirrorAt', String(lsAt))
  settings.state.weatherCity = 'local-newer'
  stubs.metaGet = () => JSON.stringify({ tomatoTime: 25, _savedAt: lsAt - 60000 })
  await settings.actions.initFromDb(c)
  await tick(2300) // the write-back mirror is debounced (2s)
  const put = stubs.dbCalls.filter(([op]) => op === 'setMeta').at(-1)
  assert.ok(put, 'the write-back happened')
  const doc = JSON.parse(put[1][1])
  assert.equal(doc.weatherCity, 'local-newer')
  assert.equal(doc._savedAt, lsAt, 'the gate stamp is the LS snapshot age, not a fresh now()')
})

test('initFromDb: a future-schema DB blob is refused and never written back', async () => {
  const c = ctx()
  globalThis.localStorage.removeItem('settingsMirrorAt')
  stubs.metaGet = () => JSON.stringify({ tomatoTime: 99, _savedAt: 12345, schemaV: SETTINGS_SCHEMA_V + 9 })
  await settings.actions.initFromDb(c)
  assert.equal(settings.state.tomatoTime, DEFAULT_SETTINGS.tomatoTime, 'the future blob is not imported')
  assert.equal(stubs.dbCalls.filter(([op]) => op === 'setMeta').length, 0, 'no write-back (it would wash the future mirror)')
})

test('initFromDb: the DB restore rides the DEFAULT_SETTINGS whitelist; tours merge per key', async () => {
  const c = ctx()
  stubs.metaGet = () => JSON.stringify({
    weatherCity: 'from-db',
    habitsJunk: { nope: true },
    onboardingToursSeen: { wizard: 3 },
    _savedAt: 20000
  })
  settings.state.onboardingToursSeen = { welcome: 2 }
  await settings.actions.initFromDb(c)
  assert.equal(settings.state.weatherCity, 'from-db')
  assert.equal(settings.state.habitsJunk, undefined, 'a polluted mirror key never lands')
  assert.equal(settings.state.onboardingToursSeen.welcome, 2, 'local-only seen keys survive the DB restore')
  assert.equal(settings.state.onboardingToursSeen.wizard, 3)
})

test('initFromDb: a main-consumed key rides the update action; plain keys take the raw commit', async () => {
  const c = ctx()
  stubs.metaGet = () => JSON.stringify({ runWhenComputerStart: true, weatherCity: 'x', _savedAt: 30000 })
  await settings.actions.initFromDb(c)
  assert.ok(c.calls.dispatches.some(([t]) => t === 'update'), 'a main-consumed key dispatches the update action (config.json + login item)')

  stubs.metaGet = () => JSON.stringify({ weatherCity: 'y', _savedAt: 30000 })
  const c2 = ctx()
  await settings.actions.initFromDb(c2)
  assert.ok(c2.calls.commits.some(([t]) => t === 'updateSettings'), 'a plain key raw-commits (no IPC storm)')
})

test('restore: secrets survive the user own backup import and defaults backstop absent ones', () => {
  const state = { ...JSON.parse(JSON.stringify(settings.state)), appLocale: 'zh-CN' }
  settings.mutations.restore(state, {
    weatherCity: 'restored',
    securityLockPassword: 'kept-secret',
    enableSecurityLock: true
  })
  assert.equal(state.weatherCity, 'restored')
  assert.equal(state.securityLockPassword, 'kept-secret', 'the restore carve-out keeps the backup secret values')
  assert.equal(state.enableSecurityLock, true)
  // absent secrets get their declared defaults back (defaults backstop)
  const state2 = { ...JSON.parse(JSON.stringify(settings.state)) }
  settings.mutations.restore(state2, { weatherCity: 'x' })
  assert.equal(state2.securityLockPassword, DEFAULT_SETTINGS.securityLockPassword)
})

test('restore: a blob whose appLocale is the untouched default must not clobber the LS boot locale', () => {
  globalThis.localStorage.setItem('appLocale', 'en-US')
  const state = { ...JSON.parse(JSON.stringify(settings.state)), appLocale: 'zh-CN' }
  settings.mutations.restore(state, { tomatoTime: 30 })
  assert.equal(state.appLocale, 'en-US', 'blob==default -> the LS boot locale wins')
  globalThis.localStorage.setItem('appLocale', 'zh-CN')
})

test('mainConsumedSettingsDiff: only keys whose live value differs from the declared default ship', () => {
  const state = { ...DEFAULT_SETTINGS, runWhenComputerStart: true }
  const diff = mainConsumedSettingsDiff(state)
  assert.deepEqual(diff, { runWhenComputerStart: true })
  assert.ok(MAIN_CONSUMED_SETTINGS.includes('runWhenComputerStart'))
})
