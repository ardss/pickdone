/**
 * [db.js] The small main-internal op cluster no test ever executed, driven through the REAL
 * db.call delegates on a real better-sqlite3 handle (temp dir, never a default location):
 *   - captureIngest: the S4 capture-door dedupe pair writes through the SAME setMetaMany impl;
 *   - syncOplogMetaStamps: the per-meta-key MAX(ts) fold the boot watermark uses;
 *   - settingsRowGet: the W62 point read (mapped row, null on miss);
 *   - getPurgeChipsScratch / countSeedTodos: the B9 purge-chip scratch + the onboarding seed count;
 *   - _dayBounds: the YYYYMMDD → local-day range conversion (and its usage errors);
 *   - setLedgerChangedHook: fires once per ledger write op, suppressed inside suppressLedgerHook;
 *   - the sync.* delegates: unavailable before init, then routed to the registered handlers;
 *   - consumeEncMigrationDegraded: consume-once degraded flag; isConnPragmaDegraded: false on a
 *     healthy WAL handle.
 * Run: node node_modules/vitest/vitest.mjs run tests/integration/main/db-ops-cluster.test.mjs
 */
import { test, onTestFinished } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
const syncOps = require_('../../../src/main/db-sync-ops')

function freshDevice () {
  db.init(fs.mkdtempSync(path.join(os.tmpdir(), 'pd-opscluster-')))
  onTestFinished(() => {
    syncOps.reset()
    db.setLedgerChangedHook(null)
    try { if (db.isOpen()) db.close() } catch { /* already closed */ }
  })
}

test('captureIngest: the dedupe-index pair lands atomically; a bad tuple is refused without writing', () => {
  freshDevice()
  assert.equal(db.call('captureIngest', [['capture.dedupe:a', '111'], ['capture.dedupe:b', '222']]), 2,
    'setMetaMany answers with the number of tuples written')
  assert.equal(db.call('getMeta', 'capture.dedupe:a'), '111', 'both keys of the pair are stored')
  assert.equal(db.call('getMeta', 'capture.dedupe:b'), '222')
  assert.throws(() => db.call('captureIngest', 'not-a-list'), /expected an array/,
    'a non-array payload is refused before touching the table')
  assert.throws(() => db.call('captureIngest', [['capture.dedupe:c', '1'], ['capture.dedupe:d', undefined]]), /undefined/,
    'an undefined value is refused (never persists the literal "undefined")')
  assert.equal(db.call('getMeta', 'capture.dedupe:c'), null, 'the failed transaction wrote nothing (atomic)')
})

test('syncOplogMetaStamps: one MAX(ts) row per meta key, non-meta entities excluded', () => {
  freshDevice()
  db.call('setMeta', ['alpha', '1'])
  db.call('setMeta', ['alpha', '2'])
  db.call('setMeta', ['beta', '3'])
  db.call('upsert', { id: 't1', content: 'A todo write rides the oplog too', dayStart: 0 })
  const stamps = db.call('syncOplogMetaStamps')
  const byKey = Object.fromEntries(stamps.map(s => [s.entityId, s]))
  assert.deepEqual(Object.keys(byKey).sort(), ['alpha', 'beta'], 'only the meta arm is folded')
  assert.ok(stamps.every(s => s.entity === 'meta'), 'the entity column rides along as a constant')
  assert.equal(byKey.alpha.ts, Math.max(...db.call('syncOplogSince', { sinceSeq: 0 })
    .filter(r => r.entity === 'meta' && r.entityId === 'alpha').map(r => r.ts)), 'MAX(ts) equals the newest alpha row')
})

test('settingsRowGet: the mapped row for a known key, null on miss; reflects rowPut updates', () => {
  freshDevice()
  assert.equal(db.call('settingsRowGet', 'nope'), null, 'a missing key reads null, not a throw')
  db.call('settingsRowPut', { key: 'ui.theme', value: { dark: true } })
  const row = db.call('settingsRowGet', 'ui.theme')
  assert.deepEqual(row.value, { dark: true }, 'the stored JSON value is parsed back')
  assert.ok(row.updatedAt > 0, 'a renderer-side put is stamped with the local clock')
  assert.equal(row.deleted, false)
  assert.equal(row.deletedAt, 0, 'a live row carries no delete stamp')
  assert.equal(db.call('settingsRowGet', 'ui.theme').key, 'ui.theme')
})

test('purge chips + seed count: countSeedTodos counts seed_ rows; getPurgeChipsScratch holds the last purge ids', () => {
  freshDevice()
  assert.equal(db.call('countSeedTodos'), 0, 'a fresh library has no seed rows')
  assert.deepEqual(db.call('getPurgeChipsScratch'), [], 'no purge yet → empty scratch')
  db.call('upsert', { id: 'seed_1', content: 'Welcome', dayStart: 0 })
  db.call('upsert', { id: 'seed_2', content: 'Try this', dayStart: 0 })
  db.call('upsert', { id: 'user_1', content: 'Mine', dayStart: 0 })
  db.call('planAddMany', [{ id: 'chip-1', taskId: 'seed_1', day: '2026-12-12', mm: '09:00' }])
  assert.equal(db.call('countSeedTodos'), 2, 'only the seed_ prefixed rows count')
  const purged = db.call('purgeSeedTodos')
  assert.deepEqual(purged.slice().sort(), ['seed_1', 'seed_2'], 'both seed rows are purged')
  assert.equal(db.call('countSeedTodos'), 0)
  assert.deepEqual(db.call('getPurgeChipsScratch'), ['chip-1'], 'the doomed seed chip ids are exposed to the oplog expansion')
  assert.equal(db.call('countAll'), 1, 'the user row survives')
})

test('_dayBounds: YYYYMMDD maps to the local day span; impossible or non-date input is a usage error', () => {
  freshDevice()
  const [from, to] = db.call('_dayBounds', { from: 20260305, to: 20260305 })
  assert.equal(from, new Date(2026, 2, 5).getTime(), 'from = local midnight of the day')
  assert.equal(to, new Date(2026, 2, 6).getTime() - 1, 'to = local end of the day (next midnight - 1ms)')
  assert.deepEqual(db.call('_dayBounds', { from: null, to: null }), [null, null], 'an open range stays open')
  const ms = new Date(2026, 4, 1, 12, 0, 0).getTime()
  assert.deepEqual(db.call('_dayBounds', { from: ms, to: ms }), [ms, new Date(2026, 4, 2).getTime() - 1],
    'a modern epoch-ms value is taken as ms verbatim; a bare timestamp still bounds its whole local day')
  assert.throws(() => db.call('_dayBounds', { from: 20260231, to: null }), /not a valid calendar date/,
    'a day that rolls over (Feb 31) is refused instead of drifting into March')
  assert.throws(() => db.call('_dayBounds', { from: 1758000000, to: null }), /not a parseable date/,
    'a 10-digit Unix-seconds value is not silently sliced into a 1757 range')
})

test('setLedgerChangedHook: fires once per ledger write op; suppressed inside suppressLedgerHook; non-ledger writes never fire', () => {
  freshDevice()
  const seen = []
  db.setLedgerChangedHook(op => { seen.push(op) })
  db.call('tomatoAppendMany', [{ id: 'r1', startedAt: 1, endedAt: 2 }])
  assert.deepEqual(seen, ['tomatoAppendMany'], 'a ledger write fires the hook with its op name')
  db.suppressLedgerHook(() => db.call('tomatoAppendMany', [{ id: 'r2', startedAt: 3, endedAt: 4 }]))
  assert.deepEqual(seen, ['tomatoAppendMany'], 'a renderer-originated write inside suppressLedgerHook does not echo')
  db.call('upsert', { id: 't1', content: 'Not a ledger op', dayStart: 0 })
  assert.equal(seen.length, 1, 'todo writes are outside LEDGER_WRITE_OPS')
  db.setLedgerChangedHook(null)
  db.call('tomatoAppendMany', [{ id: 'r3', startedAt: 5, endedAt: 6 }])
  assert.equal(seen.length, 1, 'clearing the hook detaches it')
})

test('sync delegates: unavailable before LAN sync init; routed to the registered handlers after it', () => {
  freshDevice()
  syncOps.reset()
  assert.throws(() => db.call('syncGetStatus'), /sync op unavailable \(LAN sync not initialized\): syncGetStatus/,
    'sync is off by default: the delegate throws before init')
  const calls = []
  const record = name => p => { calls.push([name, p]); return { ok: true, op: name } }
  syncOps.register({
    syncGetStatus: record('syncGetStatus'),
    syncSetEnabled: record('syncSetEnabled'),
    syncGetSettings: record('syncGetSettings'),
    syncGetPairingCode: record('syncGetPairingCode'),
    syncSetName: record('syncSetName'),
    syncPairWithCode: record('syncPairWithCode'),
    syncPairRespond: record('syncPairRespond'),
    syncPairRequest: record('syncPairRequest'),
    syncUnpairPeer: record('syncUnpairPeer'),
    syncSetPeerAlias: record('syncSetPeerAlias'),
    syncConflictBackupsList: record('syncConflictBackupsList'),
    syncConflictBackupRestore: record('syncConflictBackupRestore'),
    seedSyncOplog: record('seedSyncOplog'),
  })
  assert.deepEqual(db.call('syncSetEnabled', { enabled: true }), { ok: true, op: 'syncSetEnabled' },
    'the delegate returns the handler result and forwards its params')
  db.call('syncGetStatus')
  db.call('syncGetSettings')
  db.call('syncGetPairingCode')
  db.call('syncSetName', { name: 'Desk' })
  db.call('syncPairWithCode', { code: '123456' })
  db.call('syncPairRespond', { accept: true })
  db.call('syncPairRequest', { host: '192.0.2.10', port: 7000 })
  db.call('syncUnpairPeer', { deviceId: 'peer-1' })
  db.call('syncSetPeerAlias', { deviceId: 'peer-1', alias: 'Laptop' })
  db.call('syncConflictBackupsList')
  db.call('syncConflictBackupRestore', { key: 'k1' })
  db.call('seedSyncOplog', { force: true })
  assert.deepEqual(calls.map(c => c[0]), [
    'syncSetEnabled', 'syncGetStatus', 'syncGetSettings', 'syncGetPairingCode', 'syncSetName',
    'syncPairWithCode', 'syncPairRespond', 'syncPairRequest', 'syncUnpairPeer', 'syncSetPeerAlias',
    'syncConflictBackupsList', 'syncConflictBackupRestore', 'seedSyncOplog',
  ], 'every db.js sync.* delegate reaches its registered handler')
  assert.deepEqual(calls.find(c => c[0] === 'syncSetName')[1], { name: 'Desk' }, 'params ride through verbatim')
  assert.deepEqual(calls.find(c => c[0] === 'seedSyncOplog')[1], { force: true })
})

test('degraded flags: the enc-migration notice is consumed once; a healthy WAL handle is not pragma-degraded', () => {
  freshDevice()
  assert.equal(db.consumeEncMigrationDegraded(), false, 'no migration failure → false')
  assert.equal(db.consumeEncMigrationDegraded(), false, 'and it stays false (consume-once)')
  assert.equal(db.isConnPragmaDegraded(), false, 'the temp handle applied WAL/busy_timeout → not degraded')
  assert.deepEqual(db.__connPragmasForTests(), { journalMode: 'wal', synchronous: 1, busyTimeout: 5000 },
    'sanity: the handle really runs WAL with the expected synchronous/busy_timeout')
})
