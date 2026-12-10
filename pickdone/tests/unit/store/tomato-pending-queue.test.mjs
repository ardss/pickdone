/*
 * Unit tests for renderer/js/store/helpers/tomatoPendingQueue.js - the tomato durability
 * queues (ledger + snow) with their per-entry localStorage mirror, quarantine-first degradation, the
 * one-settlement-contract retirement policy and loud durability writes. Fresh module instances are
 * created per scenario via ESM query strings (the same pattern the store tests use); the
 * window.todoAPI bridge and localStorage are stubs from tests/support/shims.mjs.
 * Run: node --test tests/unit/store/tomato-pending-queue.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'

const MOD = '../../../renderer/js/store/helpers/tomatoPendingQueue.js'
let instanceSeq = 0
const freshQueue = () => import(MOD + '?tq-case-' + (++instanceSeq))

const LEDGER_PREFIX = 'tomatoPendingLedger.'
const SNOW_PREFIX = 'tomatoPendingSnow.'
const LS_KEYS_TO_CLEAR = [LEDGER_PREFIX, SNOW_PREFIX, 'tomatoRejectedLedgerRows', 'tomatoRejectedSnowEntries', 'corruptQuarantine.tomato.quarantine', 'tomatoDeviceSalt']

function clearLs () {
  const ls = globalThis.localStorage
  const doomed = []
  for (let i = 0; i < ls.length; i++) {
    const k = ls.key(i)
    if (k && LS_KEYS_TO_CLEAR.some(p => k.startsWith(p))) doomed.push(k)
  }
  for (const k of doomed) ls.removeItem(k)
}

/** Entry mirror keys under one queue prefix ({ uid -> parsed envelope }). */
function mirrorEntries (prefix) {
  const ls = globalThis.localStorage
  const out = []
  for (let i = 0; i < ls.length; i++) {
    const k = ls.key(i)
    if (!k || k.indexOf(prefix) !== 0 || k === prefix + 'corrupt') continue
    try { out.push(JSON.parse(ls.getItem(k))) } catch { /* ignore */ }
  }
  return out
}

const tick = (ms = 25) => new Promise(r => setTimeout(r, ms))
const rec = tomatoId => ({ tomatoId, endTime: Date.now(), dateKey: '2026-12-07', focusDuration: 25 })

test('a healthy ledger write settles immediately: entry retires and its LS mirror key is removed', async () => {
  clearLs()
  const seen = []
  globalThis.window.todoAPI = { dbCall: async (op, params) => { seen.push([op, params]); return { accepted: 1, rejected: [] } } }
  const q = await freshQueue()
  q.ledgerWrite('tomatoAppendMany', rec('tmt_h_1'))
  await tick()
  assert.deepEqual(seen, [['tomatoAppendMany', seen[0][1]]], 'the append reached the db bridge')
  assert.equal(seen[0][1].tomatoId, 'tmt_h_1')
  assert.ok(Number(seen[0][1].updatedAt) > 0, 'the enqueue-time authoring stamp rides the row (tombstone arbitration)')
  assert.equal(mirrorEntries(LEDGER_PREFIX).length, 0, 'settled entries leave no mirror key behind')
})

test('an explicit updatedAt on the row is preserved verbatim (never re-stamped)', async () => {
  clearLs()
  const seen = []
  globalThis.window.todoAPI = { dbCall: async (op, params) => { seen.push([op, params]); return { accepted: 1, rejected: [] } } }
  const q = await freshQueue()
  q.ledgerWrite('tomatoAppendMany', { ...rec('tmt_h_2'), updatedAt: 12345 })
  await tick()
  assert.equal(seen[0][1].updatedAt, 12345, 'LWW age from the sync path is kept as-is')
})

test('a failing db write keeps the entry queued in LS and replays it on the next ledger write', async () => {
  clearLs()
  let fail = true
  const seen = []
  globalThis.window.todoAPI = { dbCall: async (op, params) => {
    if (fail) throw new Error('ipc down')
    seen.push([op, params])
    return { accepted: 1, rejected: [] }
  } }
  const q = await freshQueue()
  q.ledgerWrite('tomatoAppendMany', rec('tmt_r_1'))
  await tick()
  assert.ok(mirrorEntries(LEDGER_PREFIX).length === 1, 'the failed append is mirrored per-entry to LS')

  fail = false // db recovers; the NEXT ledger write replays the pending one
  q.ledgerWrite('tomatoAppendMany', rec('tmt_r_2'))
  await tick()
  const ids = seen.map(([, p]) => p.tomatoId)
  assert.ok(ids.includes('tmt_r_1'), 'the pre-failure entry is replayed')
  assert.ok(ids.includes('tmt_r_2'), 'the triggering write goes out too')
  assert.equal(mirrorEntries(LEDGER_PREFIX).length, 0, 'everything settled')
})

test('a falsy bridge resolution (no todoAPI) is NOT a settlement: the entry stays pending', async () => {
  clearLs()
  globalThis.window.todoAPI = undefined
  const q = await freshQueue()
  q.ledgerWrite('tomatoAppendMany', rec('tmt_f_1'))
  await tick()
  assert.equal(mirrorEntries(LEDGER_PREFIX).length, 1, 'no bridge -> no settlement, the entry stays replayable')
})

test('a tombstone (remove) purges pending appends of the same tomatoIds (delete-supersedes replay hygiene)', async () => {
  clearLs()
  const seen = []
  // Appends keep failing; removes are accepted — so the append stays pending while the
  // tombstone SETTLES, which is exactly the case purgePendingAppends exists for.
  globalThis.window.todoAPI = { dbCall: async (op, params) => {
    seen.push([op, params])
    if (op === 'tomatoAppendMany') throw new Error('ipc down for appends')
    return { accepted: 1, rejected: [] }
  } }
  const q = await freshQueue()
  q.ledgerWrite('tomatoAppendMany', rec('tmt_p_1'))
  q.ledgerWrite('tomatoAppendMany', rec('tmt_p_2'))
  await tick()
  assert.equal(mirrorEntries(LEDGER_PREFIX).length, 2, 'both appends pending')
  q.ledgerWrite('tomatoRemoveByIds', ['tmt_p_1'])
  await tick()
  const remaining = mirrorEntries(LEDGER_PREFIX)
  assert.equal(remaining.length, 1, 'the settled remove purged the pending append of the same tomatoId')
  assert.ok(remaining[0].entry.params.tomatoId === 'tmt_p_2', 'other appends survive the purge')
  // And with a healthy db the purged append is never replayed.
  const healthy = []
  globalThis.window.todoAPI = { dbCall: async (op, params) => { healthy.push([op, params]); return { accepted: 1, rejected: [] } } }
  q.ledgerWrite('tomatoAppendMany', rec('tmt_p_3'))
  await tick()
  const ids = healthy.map(([, p]) => p.tomatoId)
  assert.ok(!ids.includes('tmt_p_1'), 'the purged append is never resurrected')
  assert.ok(ids.includes('tmt_p_2') && ids.includes('tmt_p_3'))
})

test('row-tolerant results: rejected rows are quarantined durably while the entry retires', async () => {
  clearLs()
  const errors = []
  const origError = console.error
  console.error = (...args) => { errors.push(args.join(' ')) }
  try {
    globalThis.window.todoAPI = { dbCall: async () => ({ accepted: 1, rejected: [{ index: 0, reason: 'missing tomatoId' }] }) }
    const q = await freshQueue()
    q.ledgerWrite('tomatoAppendMany', rec('tmt_j_1'))
    await tick()
    const quar = JSON.parse(globalThis.localStorage.getItem('tomatoRejectedLedgerRows'))
    assert.ok(Array.isArray(quar) && quar.length === 1, 'the rejected row is parked under tomatoRejectedLedgerRows')
    assert.equal(quar[0].reason, 'missing tomatoId')
    assert.equal(quar[0].row.tomatoId, 'tmt_j_1')
    assert.equal(mirrorEntries(LEDGER_PREFIX).length, 0, 'the entry retired (retrying a malformed row can never succeed)')
    assert.ok(errors.some(e => e.includes('ledger row rejected')), 'each rejection is reported per contract')
  } finally {
    console.error = origError
  }
})

test('snow queue: ok:true settles, ok:false deleted/missing is terminal (quarantined + retired), failures stay queued', async () => {
  clearLs()
  const errors = []
  const origError = console.error
  console.error = (...a) => { errors.push(a.join(' ')) }
  try {
    // transient failure: stays queued
    let mode = 'throw'
    globalThis.window.todoAPI = { dbCall: async () => {
      if (mode === 'throw') throw new Error('ipc down')
      return mode
    } }
    const q = await freshQueue()
    q.snowWrite({ taskId: 7, startedAt: 111 })
    await tick()
    assert.equal(mirrorEntries(SNOW_PREFIX).length, 1, 'a thrown bump stays replayable')

    // ok:true settles — and the triggered replay of the queued entry settles under the
    // same healthy db (every dispatch in one round carries the current mode).
    mode = { ok: true, deduped: true }
    q.snowWrite({ taskId: 7, startedAt: 222 })
    await tick()
    assert.equal(mirrorEntries(SNOW_PREFIX).length, 0, 'ok:true (fresh or deduped) retires every dispatched entry')

    // structurally-terminal refusal: quarantined + retired, never retried
    mode = { ok: false, reason: 'deleted' }
    q.snowWrite({ taskId: 12, startedAt: 444 })
    await tick()
    const quar = JSON.parse(globalThis.localStorage.getItem('tomatoRejectedSnowEntries'))
    assert.ok(Array.isArray(quar) && quar.some(e => e.reason === 'deleted'), 'terminal refusals land in tomatoRejectedSnowEntries')
    assert.ok(errors.some(e => e.includes('permanently refused')), 'the refusal is surfaced loudly')
    assert.equal(mirrorEntries(SNOW_PREFIX).length, 0, 'the refused bump retired')

    // unknown/other shapes stay queued with their reason surfaced
    mode = 'weird-shape'
    q.snowWrite({ taskId: 13, startedAt: 555 })
    await tick()
    assert.equal(mirrorEntries(SNOW_PREFIX).length, 1, 'an unknown-shape resolution keeps the entry replayable')
    assert.ok(errors.some(e => e.includes('not credited')), 'unknown-shape results stay queued with their reason')
  } finally {
    console.error = origError
  }
})

test('hydrate: a previous life\'s per-entry mirror revives and replays with its original stamp', async () => {
  clearLs()
  const ts = Date.now() - 1000
  globalThis.localStorage.setItem(LEDGER_PREFIX + 'old-uid-1', JSON.stringify({
    v: 1,
    entry: { uid: 'old-uid-1', seq: 4, ts, op: 'tomatoAppendMany', params: { tomatoId: 'tmt_old_1', endTime: ts, dateKey: '2026-12-06', focusDuration: 25 } }
  }))
  const seen = []
  globalThis.window.todoAPI = { dbCall: async (op, params) => { seen.push([op, params]); return { accepted: 1, rejected: [] } } }
  const q = await freshQueue()
  q.hydratePendingQueues() // the store module invokes this at ITS load in production
  q.ledgerWrite('tomatoAppendMany', rec('tmt_new_1')) // replay rides the next ledger write
  await tick()
  const old = seen.find(([, p]) => p.tomatoId === 'tmt_old_1')
  assert.ok(old, 'the revived entry is replayed exactly once')
  assert.equal(old[1].updatedAt, ts, 'the replay carries its ORIGINAL authoring stamp, not db-now')
  assert.equal(mirrorEntries(LEDGER_PREFIX).length, 0)
})

test('hydrate: a corrupt mirror entry is quarantined (raw bytes kept) and dropped, healthy peers survive', async () => {
  clearLs()
  globalThis.localStorage.setItem(LEDGER_PREFIX + 'bad', '{not json at all')
  globalThis.localStorage.setItem(LEDGER_PREFIX + 'good', JSON.stringify({
    v: 1,
    entry: { uid: 'good', seq: 2, ts: Date.now(), op: 'tomatoAppendMany', params: { ...rec('tmt_ok_1'), updatedAt: Date.now() } }
  }))
  const seen = []
  globalThis.window.todoAPI = { dbCall: async (op, params) => { seen.push([op, params]); return { accepted: 1, rejected: [] } } }
  const q = await freshQueue()
  q.hydratePendingQueues()
  q.ledgerWrite('tomatoAppendMany', rec('tmt_ok_2'))
  await tick()
  assert.ok(seen.some(([, p]) => p.tomatoId === 'tmt_ok_1'), 'the healthy peer entry still replays')
  assert.equal(globalThis.localStorage.getItem(LEDGER_PREFIX + 'bad'), null, 'the corrupt key is dropped after quarantine')
  const qkey = JSON.parse(globalThis.localStorage.getItem(LEDGER_PREFIX + 'corrupt') || '[]')
  assert.ok(qkey.some(e => e.key === LEDGER_PREFIX + 'bad' && e.raw === '{not json at all'), 'the raw bytes are parked in the queue\'s capped corrupt store before the drop (TQ-5)')
})

test('hydrate: the corrupt-quarantine store is capped at 10 newest', async () => {
  clearLs()
  const ls = globalThis.localStorage
  const quar = []
  for (let i = 0; i < 10; i++) quar.push({ key: 'k' + i, ts: i, raw: 'old-' + i })
  ls.setItem(LEDGER_PREFIX + 'corrupt', JSON.stringify(quar))
  ls.setItem(LEDGER_PREFIX + 'bad2', 'also broken')
  const q = await freshQueue()
  q.hydratePendingQueues()
  const after = JSON.parse(ls.getItem(LEDGER_PREFIX + 'corrupt'))
  assert.equal(after.length, 10, 'cap held')
  assert.ok(after.every(e => e.raw !== 'old-0'), 'the OLDEST quarantined blob was evicted, newest kept')
})

test('hydrate: the legacy whole-blob mirror migrates to per-entry keys and is removed', async () => {
  clearLs()
  const ts = Date.now()
  globalThis.localStorage.setItem('tomatoPendingLedger', JSON.stringify({
    v: 1,
    entries: [
      { op: 'tomatoAppendMany', seq: 1, ts, params: { ...rec('tmt_leg_1'), updatedAt: ts } }
    ]
  }))
  const seen = []
  globalThis.window.todoAPI = { dbCall: async (op, params) => { seen.push([op, params]); return { accepted: 1, rejected: [] } } }
  const q = await freshQueue()
  q.hydratePendingQueues()
  await tick()
  assert.equal(globalThis.localStorage.getItem('tomatoPendingLedger'), null, 'the legacy blob key is gone')
  assert.equal(mirrorEntries(LEDGER_PREFIX).length, 1, 'the migrated entry now lives under a minted per-entry key')
  q.ledgerWrite('tomatoAppendMany', rec('tmt_leg_2')) // replay rides the next ledger write
  await tick()
  assert.ok(seen.some(([, p]) => p.tomatoId === 'tmt_leg_1'), 'the migrated entry replayed with its minted uid')
  assert.equal(mirrorEntries(LEDGER_PREFIX).length, 0, 'both entries settled via the normal path')
})

test('peer settlement is honored at replay time: an entry whose LS key a peer settled is dropped, not re-sent', async () => {
  clearLs()
  let fail = true
  const seen = []
  globalThis.window.todoAPI = { dbCall: async (op, params) => {
    if (fail) throw new Error('ipc down')
    seen.push([op, params])
    return { accepted: 1, rejected: [] }
  } }
  const q = await freshQueue()
  q.ledgerWrite('tomatoAppendMany', rec('tmt_peer_1'))
  await tick()
  // Simulate the peer window settling it: the per-entry key disappears from the shared LS.
  clearLs()
  globalThis.window.todoAPI = { dbCall: async (op, params) => { seen.push([op, params]); return { accepted: 1, rejected: [] } } }
  fail = false
  q.ledgerWrite('tomatoAppendMany', rec('tmt_peer_2'))
  await tick()
  assert.ok(!seen.some(([, p]) => p.tomatoId === 'tmt_peer_1'), 'the peer-settled entry is not re-dispatched (no resurrect of deleted rows)')
  assert.ok(seen.some(([, p]) => p.tomatoId === 'tmt_peer_2'), 'the fresh write still goes out')
})

test('rollbackLedgerAppend splices a half-failed booking out of the queue and clears its mirrors', async () => {
  clearLs()
  let fail = true
  const seen = []
  globalThis.window.todoAPI = { dbCall: async (op, params) => {
    if (fail) throw new Error('ipc down')
    seen.push([op, params])
    return { accepted: 1, rejected: [] }
  } }
  const q = await freshQueue()
  q.ledgerWrite('tomatoAppendMany', rec('tmt_rb_1'))
  q.ledgerWrite('tomatoAppendMany', rec('tmt_rb_2'))
  await tick()
  assert.equal(mirrorEntries(LEDGER_PREFIX).length, 2, 'both queued')
  q.rollbackLedgerAppend('tmt_rb_1')
  assert.equal(mirrorEntries(LEDGER_PREFIX).length, 1, 'the rolled-back append left queue and mirror')
  fail = false
  q.ledgerWrite('tomatoAppendMany', rec('tmt_rb_3'))
  await tick()
  assert.ok(!seen.some(([, p]) => p.tomatoId === 'tmt_rb_1'), 'the rolled-back row is never replayed')
  q.rollbackLedgerAppend('') // falsy id: no-op, no throw
})

test('mintTomatoId stays unsalted on a plain-node host and gains a stable device salt on a real bridge', async () => {
  clearLs()
  globalThis.window.todoAPI = undefined
  const q1 = await freshQueue()
  assert.equal(q1.mintTomatoId('tmt_w_', 1000), 'tmt_w_1000', 'no bridge -> legacy unsalted format')
  globalThis.window.todoAPI = { updateSettings: async () => ({}) }
  const q2 = await freshQueue()
  const id1 = q2.mintTomatoId('tmt_w_', 1000)
  assert.match(id1, /^tmt_w_1000_[0-9a-z]+$/, 'a real bridge mints the salted format')
  assert.equal(q2.mintTomatoId('tmt_w_', 1000), id1, 'the salt is persisted and stable across mints')
  const salt = globalThis.localStorage.getItem('tomatoDeviceSalt')
  assert.ok(salt && salt.length >= 4, 'the salt lives in LS under tomatoDeviceSalt')
})

test('the quit-flush hook dispatches both queues once the main process broadcasts', async () => {
  clearLs()
  let quitCb = null
  let fail = true
  const seen = []
  globalThis.window.todoAPI = {
    dbCall: async (op, params) => {
      if (fail) throw new Error('ipc down')
      seen.push([op, params])
      return op === 'bumpSnow' ? { ok: true } : { accepted: 1, rejected: [] }
    },
    onAppQuittingFlush: cb => { quitCb = cb }
  }
  const q = await freshQueue()
  q.ledgerWrite('tomatoAppendMany', rec('tmt_quit_1'))
  q.snowWrite({ taskId: 3, startedAt: 777 })
  await tick()
  assert.ok(typeof quitCb === 'function', 'arming happened via the bridge hook')
  fail = false
  quitCb() // the before-quit broadcast
  await tick()
  assert.ok(seen.some(([, p]) => p && p.tomatoId === 'tmt_quit_1'), 'quit flush replays the ledger queue')
  assert.ok(seen.some(([op]) => op === 'bumpSnow'), 'quit flush replays the snow queue')
})
