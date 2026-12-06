/** Regression: settingsRowPut / settingsRowPutMany used to pass an explicit updatedAt straight
 *  into putRow as the landed stamp — a replayed/restored OLD stamp landed verbatim and rewound
 *  the row's LWW age, letting an older peer edit overtake it. W37 monotonic guard (same caliber
 *  as filters.filterUpsert, 2026-11-06): an explicit stamp is adopted only when it is >= the
 *  local-clock guard (now); otherwise the guard wins. Fresh/future stamps (the sync-apply skew
 *  clamp allows up to +10min) are still preserved, and unstamped local writes keep now.
 *
 *  Run: node --test tests/unit/main/settings-row-monotonic-stamp-guard.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const Database = require_('../../../vendor/better-sqlite3-multiple-ciphers')
const dbSyncSchema = require_('../../../src/main/db-sync-schema.js')

function makeModule () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-stamp-'))
  const db = new Database(path.join(dir, 't.db'))
  const log = { warn () {}, error () {} }
  const mod = dbSyncSchema({ getDb: () => db, log })
  db.exec(mod.DDL)
  const close = () => { try { db.close() } catch { /* already closed */ } try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* EBUSY on windows */ } }
  return { db, mod, close }
}

const rowOf = (db, key) =>
  db.prepare('SELECT value, updatedAt, deleted FROM settings_rows WHERE key = ?').get(key)

test('settingsRowPut: a replayed OLD explicit stamp never lands verbatim (guard wins)', () => {
  const { db, mod, close } = makeModule()
  try {
    const before = Date.now()
    const old = before - 60_000
    assert.ok(mod.rowPut({ key: 'replay', value: 'v1', updatedAt: old }))
    const row = rowOf(db, 'replay')
    assert.ok(row.updatedAt >= before, 'old stamp ' + row.updatedAt + ' must not rewind below the guard (expected >= ' + before + ')')
    assert.ok(row.updatedAt < before + 5000, 'the guard (local now) supplies the stamp, not a future age')
  } finally { close() }
})

test('settingsRowPut: a fresh/future explicit stamp (sync skew clamp range) is preserved', () => {
  const { db, mod, close } = makeModule()
  try {
    const future = Date.now() + 30_000
    assert.ok(mod.rowPut({ key: 'peer', value: 'v1', updatedAt: future }))
    assert.equal(rowOf(db, 'peer').updatedAt, future)
  } finally { close() }
})

test('settingsRowPut: no stamp still lands local now', () => {
  const { db, mod, close } = makeModule()
  try {
    const before = Date.now()
    assert.ok(mod.rowPut({ key: 'local', value: 'v1' }))
    const row = rowOf(db, 'local')
    assert.ok(row.updatedAt >= before && row.updatedAt < before + 5000)
  } finally { close() }
})

test('settingsRowPutMany: a replayed OLD explicit stamp never lands verbatim (guard wins)', () => {
  const { db, mod, close } = makeModule()
  try {
    const before = Date.now()
    const old = before - 60_000
    const changed = mod.rowPutMany([{ key: 'bulkReplay', value: 'v1', updatedAt: old }])
    assert.deepEqual([...changed], ['bulkReplay'])
    const row = rowOf(db, 'bulkReplay')
    assert.ok(row.updatedAt >= before, 'old stamp ' + row.updatedAt + ' must not rewind below the guard (expected >= ' + before + ')')
    assert.ok(row.updatedAt < before + 5000)
  } finally { close() }
})

test('settingsRowPutMany: fresh/future explicit stamps are preserved per row', () => {
  const { db, mod, close } = makeModule()
  try {
    const before = Date.now()
    const future = before + 30_000
    mod.rowPutMany([{ key: 'b1', value: 1, updatedAt: future }, { key: 'b2', value: 2 }])
    assert.equal(rowOf(db, 'b1').updatedAt, future)
    assert.ok(rowOf(db, 'b2').updatedAt >= before, 'unstamped sibling keeps the now-stamp')
  } finally { close() }
})

test('settingsRowPutMany: a junk stamp (0 / negative / garbage) falls back to the guard', () => {
  const { db, mod, close } = makeModule()
  try {
    const before = Date.now()
    mod.rowPutMany([{ key: 'j1', value: 1, updatedAt: 0 }, { key: 'j2', value: 2, updatedAt: -5 }, { key: 'j3', value: 3, updatedAt: 'garbage' }])
    for (const k of ['j1', 'j2', 'j3']) {
      const row = rowOf(db, k)
      assert.ok(row.updatedAt >= before, k + ' junk stamp falls back to a fresh local stamp')
    }
  } finally { close() }
})
