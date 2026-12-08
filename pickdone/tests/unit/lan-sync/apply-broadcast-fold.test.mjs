/*
 * Unit tests for src/main/lan-sync/apply-broadcast.js — the post-round renderer broadcast
 * extracted from lan-sync-bootstrap.js. Pins the settings-blob fold (applied setting rows are
 * folded back into THEIR source blob — settings vs habits — so blob-vs-rows converge without
 * re-stamp churn), the missing-blob materialization (a fresh-paired device must not lose the
 * habits view), tombstone field drops, machine-local key filtering, the round
 * event routing onto the renderer channels, and the one-conflict-toast-per-round rule.
 * All dependencies are injected fakes; no sockets, no real sync-apply.
 * Run: node --test tests/unit/lan-sync/apply-broadcast-fold.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const makeApplyBroadcast = require('../../../src/main/lan-sync/apply-broadcast.js')

const HABITS_FIELDS = new Set(['habits', 'moments', 'savedAt', 'schemaV'])
const SETTINGS_KEY = 'db.settingsState'
const HABITS_KEY = 'db.habitsState'

function harness () {
  const meta = new Map()
  const sent = []
  const events = []
  const busWrites = []
  const warns = []
  const infos = []
  let state = {
    deviceId: 'self',
    db: { call (op, key) { if (op === 'getMeta') return meta.has(key) ? meta.get(key) : null; throw new Error('op ' + op) } },
    applied: null,
    getWindowSenders: () => [{ isDestroyed: () => false, send: (c, m) => sent.push([c, m]) }, { isDestroyed: () => true, send: () => { throw new Error('dead sender') } }],
    resyncExternalWatch: () => { state.resyncs = (state.resyncs || 0) + 1 }
  }
  const syncApply = {
    isMachineLocalSettingKey: k => String(k).startsWith('securityLock'),
    consumeAppliedRound: st => { const r = st.applied; st.applied = null; return r }
  }
  const deps = {
    getState: () => state,
    busWrite: (op, params) => { busWrites.push([op, params]); if (op === 'setMeta') meta.set(params[0], params[1]) },
    syncApply,
    HABITS_BLOB_FIELDS: HABITS_FIELDS,
    DATA_CHANNEL_KINDS: ['todo', 'category', 'plan', 'filter'],
    BLOB_SETTINGS_KEY: SETTINGS_KEY,
    emitSyncEvent: (name, payload) => events.push([name, payload]),
    log: { warn: (...a) => warns.push(a.join(' ')), info: (...a) => infos.push(a.join(' ')), error: () => {} }
  }
  const ab = makeApplyBroadcast(deps)
  return { ab, meta, sent, events, busWrites, warns, infos, setState: s => { state = s }, getState: () => state }
}

test('sendToRenderers fans out to live senders only and never throws', () => {
  const { ab, sent } = harness()
  ab.sendToRenderers('todos-changed', { reason: 'x' })
  assert.equal(sent.length, 1, 'the destroyed sender was skipped')
  assert.deepEqual(sent[0], ['todos-changed', { reason: 'x' }])
  const h2 = harness()
  h2.setState({ getWindowSenders: () => { throw new Error('no window registry') } })
  h2.ab.sendToRenderers('todos-changed', {})
  const h3 = harness()
  h3.setState({ deviceId: 'self' }) // no getWindowSenders at all
  h3.ab.sendToRenderers('todos-changed', {})
})

test('foldIntoBlob folds applied fields into the existing blob and tombstones delete fields', () => {
  const { ab, meta } = harness()
  meta.set(SETTINGS_KEY, JSON.stringify({ pomodoroTime: 25, theme: 'dark' }))
  ab.foldIntoBlob(SETTINGS_KEY, [['pomodoroTime', 30], ['theme', undefined]])
  const doc = JSON.parse(meta.get(SETTINGS_KEY))
  assert.equal(doc.pomodoroTime, 30)
  assert.equal(doc.theme, undefined, 'the tombstoned field is dropped from the blob')
  assert.equal(Object.keys(doc).length, 1)
})

test('foldIntoBlob materializes a MISSING blob instead of skipping', () => {
  const { ab, meta, infos } = harness()
  ab.foldIntoBlob(SETTINGS_KEY, [['syncEnabled', true]])
  assert.equal(JSON.parse(meta.get(SETTINGS_KEY)).syncEnabled, true, 'the settings blob is created from the rows')
  ab.foldIntoBlob(HABITS_KEY, [['habits', [{ id: 'h1' }]], ['savedAt', 123]])
  const habitsDoc = JSON.parse(meta.get(HABITS_KEY))
  assert.deepEqual(habitsDoc, { schemaV: 1, habits: [{ id: 'h1' }], moments: [], savedAt: 123 }, 'the habits blob materializes with the renderer persist shape')
  assert.ok(infos.some(i => i.includes('materializing missing blob')))
})

test('foldIntoBlob degrades on a corrupt blob and on a throwing bus, never on empty entries', () => {
  const { ab, meta, busWrites, warns } = harness()
  meta.set(SETTINGS_KEY, '{corrupt')
  ab.foldIntoBlob(SETTINGS_KEY, [['a', 1]])
  assert.ok(JSON.parse(meta.get(SETTINGS_KEY)).a === 1, 'the corrupt blob was materialized fresh, rows stay the sync truth')
  ab.foldIntoBlob(SETTINGS_KEY, [])
  assert.equal(busWrites.filter(([op]) => op === 'setMeta').length, 1, 'empty entries write nothing (only the materialize write above landed)')
  const h2 = harness()
  h2.setState({ deviceId: 'self', db: { call: () => null } }) // busWrite missing from this state? deps.busWrite throws via meta? keep simple: bus throwing
  const failing = makeApplyBroadcast({ ...h2, busWrite: () => { throw new Error('write failed') }, log: { warn: (...a) => warns.push(a.join(' ')), info: () => {} } })
  failing.foldIntoBlob(SETTINGS_KEY, [['a', 1]])
  assert.ok(warns.some(w => w.includes('settings blob fold failed')), 'the fold failure is logged, not thrown')
})

test('foldSettingsIntoBlob routes fields to their source blob and skips machine-local keys', () => {
  const { ab, meta } = harness()
  meta.set(SETTINGS_KEY, JSON.stringify({ old: 1 }))
  meta.set(HABITS_KEY, JSON.stringify({ schemaV: 1, habits: [], moments: [], savedAt: 0 }))
  const { settingsPatch, habitsPatch } = ab.foldSettingsIntoBlob({
    'securityLock.mode': 'strict', // machine-local: never folded, never patched
    pomodoroTime: 40,
    habits: [{ id: 'h2' }],
    savedAt: 999
  })
  assert.deepEqual(settingsPatch, { pomodoroTime: 40 })
  assert.deepEqual(habitsPatch, { habits: [{ id: 'h2' }], savedAt: 999 })
  assert.deepEqual(JSON.parse(meta.get(SETTINGS_KEY)), { old: 1, pomodoroTime: 40 }, 'only the settings blob changed in the settings direction')
  assert.equal(JSON.parse(meta.get(HABITS_KEY)).savedAt, 999)
})

test('emitAppliedRound without a consumed round is a no-op', () => {
  const { ab, sent, events } = harness()
  ab.emitAppliedRound()
  assert.equal(sent.length, 0)
  assert.equal(events.length, 0)
})

test('emitAppliedRound routes data and tomato kinds onto their renderer channels and re-baselines the watcher', () => {
  const { ab, sent, events, getState } = harness()
  getState().applied = { kinds: ['todo', 'category', 'tomato'], settingsPatch: {}, conflicts: [] }
  ab.emitAppliedRound()
  const channels = sent.map(s => s[0])
  assert.ok(channels.includes('todos-changed'), 'data kinds share the todos-changed channel')
  assert.ok(channels.includes('tomato-records-changed'), 'tomato rides its own channel')
  assert.ok(getState().resyncs >= 1, 'the external-write watcher was re-baselined after sync writes')
  assert.equal(events.length, 0, 'no conflicts -> no toast')
})

test('emitAppliedRound folds applied setting rows into their blobs and hot-applies each channel', () => {
  const { ab, sent, meta, getState } = harness()
  meta.set(SETTINGS_KEY, JSON.stringify({ pomodoroTime: 25 }))
  meta.set(HABITS_KEY, JSON.stringify({ schemaV: 1, habits: [], moments: [], savedAt: 0 }))
  getState().applied = { kinds: [], settingsPatch: { pomodoroTime: 50, savedAt: 777 }, conflicts: [] }
  ab.emitAppliedRound()
  const channels = Object.fromEntries(sent.map(([c, m]) => [c, m]))
  assert.deepEqual(channels['external-settings-changed'], { pomodoroTime: 50 })
  assert.deepEqual(channels['external-habits-changed'], { savedAt: 777 })
  assert.equal(JSON.parse(meta.get(SETTINGS_KEY)).pomodoroTime, 50, 'the applied row is folded into the settings blob')
  assert.equal(JSON.parse(meta.get(HABITS_KEY)).savedAt, 777, 'the habits row folded into the habits blob')
})

test('emitAppliedRound emits at most one conflict toast per round, carrying the round count', () => {
  const { ab, events, getState } = harness()
  getState().applied = {
    kinds: [],
    settingsPatch: {},
    conflicts: [
      { entity: 'todo', name: 't-1', applied: true },
      { entity: 'todo', name: 't-2', applied: false },
      { entity: 'setting', name: 'blob', applied: false }
    ]
  }
  ab.emitAppliedRound()
  assert.equal(events.length, 1, 'one toast max')
  assert.equal(events[0][0], 'sync-conflict')
  assert.equal(events[0][1].count, 3, 'the count reflects the whole round')
  assert.equal(events[0][1].entity, 'todo')
})
