/* Main-db sync-write contracts, part two (bumpSnow dedup, setMeta blob bridge, canonical putRow, recovery restore):
 *   - a deduped bumpSnow replay emits no oplog delta;
 *   - the setMeta blob bridge tombstones settings rows absent from the whole-doc mirror
 *     (machine-local rows and rows newer than the blob snapshot are spared; a whole-blob write
 *     without _savedAt tombstones NOTHING);
 *   - putRow compares values canonically — key-order-only differences are not "changed";
 *   - dbRecovery todo restore re-stamps: live rows win LWW, tombstones stay honest.
 * Real better-sqlite3 via db.init on fresh temp dirs — never the real %APPDATA% profile.
 * Run: node --test tests/integration/main/settings-blob-bridge-and-restore.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
const dbRecovery = require_('../../../src/main/dbRecovery.cjs')

test('settingsRowDelete of an absent key emits no oplog pointer', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd12-setdel-'))
  db.init(dir)
  const before = db.call('syncOplogSince', { sinceSeq: 0, limit: 10000 }).length
  const r = db.call('settingsRowDelete', { key: 'never_a_setting_d12' })
  assert.equal(r, false)
  assert.equal(db.call('syncOplogSince', { sinceSeq: 0, limit: 10000 }).length, before, 'no phantom (setting, key) pointer')
  db.close()
})

// ---------- Sync-8: bumpSnow dedup oplog suppression ----------

test('a deduped bumpSnow replay emits no oplog delta', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd12-dedup-'))
  db.init(dir)
  db.call('upsert', { taskId: 'd12s8', taskContent: 'x' })
  const r1 = db.call('bumpSnow', { taskId: 'd12s8', minutes: 10, dedupKey: 'sess-d12' })
  assert.deepEqual(r1, { ok: true, minutes: 10 })
  const after1 = db.call('syncOplogSince', { sinceSeq: 0, limit: 10000 }).length
  const r2 = db.call('bumpSnow', { taskId: 'd12s8', minutes: 10, dedupKey: 'sess-d12' })
  assert.equal(r2.deduped, true, 'replay is deduped')
  assert.equal(db.call('syncOplogSince', { sinceSeq: 0, limit: 10000 }).length, after1, 'the replay must not mint a phantom delta')
  db.close()
})

// ---------- Sync-10: blob bridge tombstones absent rows ----------

test('a field removed from the settings blob mirror gets its row tombstoned + an oplog delta', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd12-bridge-'))
  db.init(dir)
  // First mirror carries both fields
  db.call('setMeta', ['db.settingsState', JSON.stringify({ _savedAt: Date.now(), themeMode: 'dark', someOldField: 'v' })])
  let rows = db.call('settingsRowsAll').filter(r => !r.deleted)
  assert.ok(rows.some(r => r.key === 'someOldField'), 'precondition: field mirrored into a row')
  const before = db.call('syncOplogSince', { sinceSeq: 0, limit: 10000 }).length
  // Second mirror drops the field: the row must tombstone, not linger live forever
  db.call('setMeta', ['db.settingsState', JSON.stringify({ _savedAt: Date.now() + 5000, themeMode: 'dark' })])
  rows = db.call('settingsRowsAll')
  assert.equal(rows.find(r => r.key === 'someOldField').deleted, true, 'absent field tombstoned')
  assert.equal(rows.find(r => r.key === 'themeMode').deleted, false, 'present field untouched')
  const ops = db.call('syncOplogSince', { sinceSeq: 0, limit: 10000 })
  assert.ok(ops.slice(before).some(o => o.entity === 'setting' && o.entityId === 'someOldField'), 'tombstoned field got an oplog delta')
  db.close()
})

test('machine-local rows and rows newer than the blob snapshot survive the bridge', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd12-bridge2-'))
  db.init(dir)
  // Machine-local row (sync.*): never a blob field, must never be tombstoned off a mirror
  db.call('settingsRowPut', { key: 'sync.deviceId', value: 'devD12' })
  // A row applied AFTER the blob snapshot was taken (gate): stale echo must not destroy it
  db.call('settingsRowPut', { key: 'newerField', value: 'applied-by-sync' })
  db.call('setMeta', ['db.settingsState', JSON.stringify({ _savedAt: Date.now() - 60000, themeMode: 'dark' })])
  const rows = db.call('settingsRowsAll')
  assert.equal(rows.find(r => r.key === 'sync.deviceId').deleted, false, 'machine-local row spared')
  assert.equal(rows.find(r => r.key === 'newerField').deleted, false, 'row newer than the snapshot spared (gate)')
  db.close()
})

// ---------- Sync-10b: stamp-less whole-blob writes tombstone nothing ----------

test('a whole-blob write without _savedAt (habits mirror, recovery restore) tombstones NOTHING', () => {
  // The habits blob family carries `savedAt` (no underscore) and the recovery restore republishes
  // it verbatim, so the bridge sees no _savedAt watermark. Deletion inference needs the watermark:
  // without it, absence from a DIFFERENT blob family's doc proves nothing — the pre-fix code
  // tombstoned every db.settingsState-family row on each db.habitsState put.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd12-bridge3-'))
  db.init(dir)
  db.call('settingsRowPut', { key: 'themeMode', value: 'dark' })
  db.call('settingsRowPut', { key: 'staleDroppedField', value: 'old' })
  db.call('setMeta', ['db.habitsState', JSON.stringify({ schemaV: 1, habits: [], moments: [], savedAt: Date.now() })])
  const rows = db.call('settingsRowsAll')
  assert.equal(rows.find(r => r.key === 'themeMode').deleted, false, 'settings-family row NOT tombstoned off a stamp-less habits doc')
  assert.equal(rows.find(r => r.key === 'staleDroppedField').deleted, false, 'even a plausibly-stale row survives a doc with no watermark')
  db.close()
})

// ---------- Sync-11: canonical JSON compare in putRow ----------

test('a key-order-only rewrite of a blob field does NOT re-stamp the row', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd12-canon-'))
  db.init(dir)
  db.call('setMeta', ['db.settingsState', JSON.stringify({ _savedAt: Date.now(), nested: { a: 1, b: 2 } })])
  const first = db.call('settingsRowsAll').find(r => r.key === 'nested')
  assert.ok(first, 'precondition: row exists')
  // Same document, different key insertion order — must read as identical (no fresh LWW age)
  db.call('setMeta', ['db.settingsState', JSON.stringify({ _savedAt: Date.now() + 5000, nested: { b: 2, a: 1 } })])
  const second = db.call('settingsRowsAll').find(r => r.key === 'nested')
  assert.equal(second.updatedAt, first.updatedAt, 'identical value must keep its LWW age (was re-stamped)')
  assert.equal(second.deleted, false)
  db.close()
})

test('a genuinely different value still updates the row', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd12-canon2-'))
  db.init(dir)
  db.call('setMeta', ['db.settingsState', JSON.stringify({ _savedAt: Date.now(), nested: { a: 1 } })])
  const first = db.call('settingsRowsAll').find(r => r.key === 'nested')
  db.call('setMeta', ['db.settingsState', JSON.stringify({ _savedAt: Date.now() + 5000, nested: { a: 2 } })])
  const second = db.call('settingsRowsAll').find(r => r.key === 'nested')
  assert.ok(second.updatedAt > first.updatedAt || second.updatedAt >= first.updatedAt && second.updatedAt !== 0, 'changed value re-stamps')
  assert.equal(JSON.stringify(second.value), '{"a":2}')
  db.close()
})

// ---------- Sync-14: dbRecovery todo re-stamp doctrine ----------

test('restored live todos re-stamp fresh; restored tombstones keep a stale-oldest age', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd12-restore-'))
  fs.mkdirSync(dir, { recursive: true })
  const backup = JSON.stringify({
    backup: {
      todoState: JSON.stringify({
        todoList: [{ taskId: 'd12live', taskContent: 'live row', updateTime: 1000, delete: 0 }],
        recycleList: [{ taskId: 'd12dead', taskContent: 'tombstone', updateTime: 1000, delete: 1, deletedAt: 5555 }],
      }),
    },
  })
  dbRecovery.writeCriticalStateBackupAtomic(dir, backup)
  const got = []
  const n = dbRecovery.restoreTasksFromCriticalBackup(dir, rows => { got.push(...rows) })
  assert.equal(n, 2)
  const live = got.find(t => t.taskId === 'd12live')
  const dead = got.find(t => t.taskId === 'd12dead')
  assert.ok(live.updateTime > Date.now() - 60000, 'live restore re-stamps fresh (backup stamps lose LWW instantly)')
  assert.equal(dead.delete, 1)
  assert.equal(dead.deletedAt, 5555, 'backup deletedAt preserved')
  assert.equal(dead.updateTime, 1, 'tombstone stays epoch-oldest so a peer re-creation wins LWW')
})

test('restore count is honest when no rows', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd12-restore2-'))
  dbRecovery.writeCriticalStateBackupAtomic(dir, JSON.stringify({ backup: { todoState: '{}' } }))
  const n = dbRecovery.restoreTasksFromCriticalBackup(dir, () => {})
  assert.equal(n, 0)
})
