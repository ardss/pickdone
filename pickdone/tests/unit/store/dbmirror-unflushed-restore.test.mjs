/*
 * Unit tests for renderer/js/utils/dbMirror.js - the localStorage -> SQLite persistence mirror.
 * Covers the durability paths the retry test (dbmirror-requeues-failed-writes) does not: durable
 * parking of a give-up blob (markUnflushed / consumeUnflushed with corrupt-payload quarantine),
 * quit-path parking (a rejected quit-flush write can never retry, it parks immediately), the
 * restoreFromDb error-vs-empty sentinel (a failed read must never be drowned by a write-back), the
 * own-stamp recall window and the immediate compensation flush. Fresh module instances per
 * scenario via query strings; debounce/retry timings are shortened through the exported _timing
 * test hook.
 * Run: node --test tests/unit/store/dbmirror-unflushed-restore.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'

const MOD = '../../../renderer/js/utils/dbMirror.js'
let instanceSeq = 0
const fresh = () => import(MOD + '?dm-case-' + (++instanceSeq))

const tick = (ms = 30) => new Promise(r => setTimeout(r, ms))
const PARK_PREFIX = 'dbMirror.unflushed.'

function clearLs () {
  const ls = globalThis.localStorage
  const doomed = []
  for (let i = 0; i < ls.length; i++) {
    const k = ls.key(i)
    if (k && (k.startsWith(PARK_PREFIX) || k.startsWith('corruptQuarantine.dbMirror') || k.startsWith('dbMirror'))) doomed.push(k)
  }
  for (const k of doomed) ls.removeItem(k)
}

function speedUp (mod) {
  mod._timing.debounceMs = 15
  mod._timing.retryBaseMs = 5
  mod._timing.retryMaxMs = 20
  mod._timing.maxAttempts = 2
}

test('restoreFromDb distinguishes read ERROR from genuinely-no-mirror', async () => {
  clearLs()
  globalThis.window.todoAPI = undefined
  let m = await fresh()
  assert.equal(await m.restoreFromDb('db.settingsState'), null, 'degraded host: genuinely no mirror to read (null, safe to write back)')

  globalThis.window.todoAPI = { dbCall: async () => { throw new Error('ipc failure') } }
  m = await fresh()
  const err = await m.restoreFromDb('db.settingsState')
  assert.equal(err, m.DB_MIRROR_ERROR, 'an IPC rejection surfaces the sentinel, never null')
  assert.notEqual(err, null)

  globalThis.window.todoAPI = { dbCall: async () => '{corrupt json' }
  m = await fresh()
  assert.equal(await m.restoreFromDb('db.settingsState'), m.DB_MIRROR_ERROR, 'unparseable mirror JSON is a read error too')

  globalThis.window.todoAPI = { dbCall: async () => JSON.stringify({ pomodoroTime: 25 }) }
  m = await fresh()
  assert.deepEqual(await m.restoreFromDb('db.settingsState'), { pomodoroTime: 25 })
})

test('a give-up blob is parked durably in LS and consumeUnflushed hands it back once', async () => {
  clearLs()
  globalThis.window.todoAPI = { dbCall: async () => { throw new Error('meta write keeps failing') } }
  const m = await fresh()
  speedUp(m)
  m.mirrorToDb('db.settingsState', { pomodoroTime: 30 })
  await tick(120) // flush + 2 retries + give-up
  const parked = globalThis.localStorage.getItem(PARK_PREFIX + 'db.settingsState')
  assert.ok(parked, 'the blob is parked under dbMirror.unflushed.<key> after the retry ladder is exhausted')
  assert.equal(JSON.parse(parked).blob.pomodoroTime, 30)
  const blob = m.consumeUnflushed('db.settingsState')
  assert.deepEqual(blob.blob, { pomodoroTime: 30 })
  assert.equal(globalThis.localStorage.getItem(PARK_PREFIX + 'db.settingsState'), null, 'the marker is cleared (the caller re-queues with a fresh budget)')
  assert.equal(m.consumeUnflushed('db.settingsState'), null, 'consuming twice yields null')
  assert.equal(m.consumeUnflushed('never.parked.key'), null)
})

test('a corrupt parked blob is quarantined before the marker clears; a failed quarantine keeps the marker', async () => {
  clearLs()
  globalThis.window.todoAPI = undefined
  const m = await fresh()
  globalThis.localStorage.setItem(PARK_PREFIX + 'db.habitsState', '{broken raw bytes')
  assert.equal(m.consumeUnflushed('db.habitsState'), null, 'degrade path returns null')
  assert.equal(globalThis.localStorage.getItem(PARK_PREFIX + 'db.habitsState'), null, 'the marker is cleared once the raw bytes are quarantined')
  const q = JSON.parse(globalThis.localStorage.getItem('corruptQuarantine.dbMirror'))
  assert.ok(Array.isArray(q) && q.some(e => e.key === 'db.habitsState' && e.raw === '{broken raw bytes'), 'the newest copy of the state is preserved in the quarantine, not destroyed')

  // A THROWING quarantine keeps the park marker in place (retry-keep-in-place).
  const origSet = globalThis.localStorage.setItem
  globalThis.localStorage.setItem = (k, v) => { if (String(k).startsWith('corruptQuarantine')) throw new Error('storage full'); return origSet.call(globalThis.localStorage, k, v) }
  globalThis.localStorage.setItem(PARK_PREFIX + 'db.habitsState', '{also broken')
  try {
    assert.equal(m.consumeUnflushed('db.habitsState'), null)
    assert.ok(globalThis.localStorage.getItem(PARK_PREFIX + 'db.habitsState'), 'the marker stays so the bytes are never overwritten blind')
  } finally {
    globalThis.localStorage.setItem = origSet
  }
})

test('the quit path parks a rejected write immediately instead of scheduling a doomed retry', async () => {
  clearLs()
  let fail = true
  let quitCb = null
  globalThis.window.todoAPI = {
    dbCall: async (op) => {
      if (op === 'getMeta') return null
      if (fail) throw new Error('db closed at quit')
      return {}
    },
    onAppQuittingFlush: cb => { quitCb = cb }
  }
  const m = await fresh()
  speedUp(m)
  m.mirrorToDb('db.settingsState', { theme: 'dark' })
  await tick(40) // debounced flush -> write rejects -> retry ladder armed
  quitCb() // the before-quit broadcast flips _quitting and flushes pendings
  await tick(40)
  const parked = JSON.parse(globalThis.localStorage.getItem(PARK_PREFIX + 'db.settingsState') || 'null')
  assert.ok(parked, 'the rejected quit-path write is parked durably')
  assert.equal(parked.blob.theme, 'dark')
  fail = false
  assert.deepEqual(await m.restoreFromDb('db.settingsState'), null, 'sanity: the db never received it')
})

test('isOwnMirrorStamp: the window recalls its own recent _savedAt stamps; foreign stamps are never own', async () => {
  clearLs()
  globalThis.window.todoAPI = { dbCall: async () => ({}) }
  const m = await fresh()
  const stamps = []
  for (let i = 0; i < 10; i++) {
    const s = 1700000000000 + i
    m.mirrorToDb('db.settingsState', { _savedAt: s })
    stamps.push(s)
  }
  assert.equal(m.isOwnMirrorStamp('db.settingsState', stamps[9]), true)
  assert.equal(m.isOwnMirrorStamp('db.settingsState', stamps[8]), true)
  assert.equal(m.isOwnMirrorStamp('db.settingsState', stamps[1]), false, 'the recall window is bounded at 8: older stamps are forgotten')
  assert.equal(m.isOwnMirrorStamp('db.settingsState', 999), false, 'a foreign (CLI/peer) stamp is never own')
  assert.equal(m.isOwnMirrorStamp('db.settingsState', 0), false)
  assert.equal(m.isOwnMirrorStamp('other.key', stamps[9]), false)
})

test('mirrorToDb immediate=true flushes synchronously past the debounce (compensation path)', async () => {
  clearLs()
  const seen = []
  globalThis.window.todoAPI = { dbCall: async (op, params) => { seen.push([op, params]); return {} } }
  const m = await fresh()
  speedUp(m)
  m.mirrorToDb('db.settingsState', { syncEnabled: true }, true)
  assert.equal(seen.length, 1, 'no debounce wait: the write went out on the spot')
  assert.deepEqual(seen[0], ['setMeta', ['db.settingsState', JSON.stringify({ syncEnabled: true })]])
})

test('a stale rejection is dropped: a newer blob already superseded the failed write', async () => {
  clearLs()
  const seen = []
  let failFor = null
  globalThis.window.todoAPI = { dbCall: async (op, params) => {
    const blob = JSON.parse(params[1])
    if (failFor !== null && blob.v === failFor) throw new Error('write #1 rejects late')
    seen.push(blob.v)
    return {}
  } }
  const m = await fresh()
  speedUp(m)
  failFor = 1
  m.mirrorToDb('db.settingsState', { v: 1 }) // queues flush #1 (will reject)
  m.mirrorToDb('db.settingsState', { v: 2 }) // supersedes before #1's rejection lands
  failFor = null
  await tick(60) // flush 1 rejects (blob v1) -> stale guard drops it; flush 2 succeeds
  assert.ok(seen.includes(2), 'the newest blob landed')
  const parked = globalThis.localStorage.getItem(PARK_PREFIX + 'db.settingsState')
  assert.equal(parked, null, 'the stale failure never rolled the mirror back to blob v1')
})
