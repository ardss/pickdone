/* Main-db sync-write contracts, part one (bulk sync path, hard deletes, bulk removes):
 *   - a tombstone landing through the sync bulk path carries its deletedAt as the row age
 *     (todoToRow fallback); a live todo without updateTime keeps the 0 semantics;
 *   - bumpSnow attributes the write to this device (syncAuthor);
 *   - hardDelete/hardDeleteMany return the ids PHYSICALLY deleted and the oplog emits no
 *     phantom tombstone pointer for an absent id;
 *   - settingsRowDelete/tomatoRemoveByIds are oplog result-aware (no pointer on no-op), and a
 *     re-delete does not re-stamp deletedAt.
 * Real better-sqlite3 via db.init on fresh temp dirs — never the real %APPDATA% profile.
 * Run: node --test tests/integration/main/sync-write-tombstones-and-removes.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
const syncApply = require_('../../../src/main/sync-apply.js')
const dbRows = require_('../../../src/main/db-rows.js')

function freshDevice (label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd12-sync-' + label + '-'))
  db.init(dir)
  return {
    dir,
    deviceId: 'devD12',
    localUserId: null,
    applyCache: null,
    applied: null,
    pendingWrites: { todos: [], settings: [], tomatoes: [], categories: [], plans: [], filters: [] },
    db: { call: (op, p) => db.call(op, p) },
  }
}

function rawGet (dir, sql, params = []) {
  const Database = require_('../../../vendor/better-sqlite3-multiple-ciphers')
  const key = fs.readFileSync(path.join(dir, 'db.key'), 'utf8').trim()
  const d = new Database(path.join(dir, 'todos.db'))
  d.pragma(`key='${key}'`)
  d.prepare('SELECT count(*) FROM sqlite_master').get() // decrypt probe
  const row = d.prepare(sql).get(...params)
  d.close()
  return row
}

function flush (state) { const r = syncApply.flushPendingWrites(state); assert.equal(r.ok, true) }

test('an inbound todo tombstone lands with its deletedAt as updatedAt (not 0)', () => {
  const state = freshDevice('tombstamp')
  const T = Date.now() - 60000
  db.call('upsert', { taskId: 'd12s1', taskContent: 'live', updateTime: T - 120000 })
  const ok = syncApply.applyRowSafe(state, {
    entity: 'todo', id: 'd12s1', seq: 1, ts: T, updatedAt: T, deleted: true, deletedAt: T, data: null,
  })
  assert.equal(ok, true, 'the newer deletion must win LWW')
  flush(state)
  const row = rawGet(state.dir, 'SELECT deleted, deletedAt, updatedAt FROM todos WHERE id = ?', ['d12s1'])
  assert.equal(row.deleted, 1, 'the tombstone landed')
  assert.equal(row.updatedAt, T, 'tombstone row age must fall back to deletedAt (was 0 = epoch-oldest)')
  db.close()
})

test('a live todo without updateTime keeps the 0 semantics (fallback is tombstone-only)', () => {
  const r = dbRows.todoToRow({ taskId: 'x' })
  assert.equal(r.updatedAt, 0)
  assert.equal(r.deleted, 0)
  const t = dbRows.todoToRow({ taskId: 'y', delete: 1, deletedAt: 12345 })
  assert.equal(t.updatedAt, 12345, 'deleted row falls back to deletedAt')
})

// ---------- Sync-2: bumpSnow syncAuthor attribution ----------

test('bumpSnow stamps the row with this device identity', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd12-snowauthor-'))
  db.init(dir)
  dbRows.setSyncAuthor('devD12snow')
  db.call('upsert', { taskId: 'd12s2', taskContent: 'focus me' })
  const r = db.call('bumpSnow', { taskId: 'd12s2', minutes: 25 })
  assert.deepEqual(r, { ok: true, minutes: 25 })
  const t = db.call('getById', 'd12s2')
  assert.equal(t.estimate, 25, 'focus credit landed')
  assert.equal(t.syncAuthor, 'devD12snow', 'the bump must be attributed (was null/unchanged)')
  dbRows.setSyncAuthor(null)
  db.close()
})

// ---------- Sync-5: hardDelete result-awareness ----------

test('hardDelete of an absent id returns [] and emits NO oplog tombstone pointer', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd12-harddel-'))
  db.init(dir)
  const before = db.call('syncOplogSince', { sinceSeq: 0, limit: 10000 }).length
  const r = db.call('hardDelete', 'never_existed_d12')
  assert.deepEqual(r, [], 'nothing was physically deleted')
  const ops = db.call('syncOplogSince', { sinceSeq: 0, limit: 10000 })
  assert.equal(ops.length, before, 'no phantom (todo, absent-id) pointer')
  db.close()
})

test('hardDelete of a live id returns [id] and still emits its tombstone pointer', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd12-harddel2-'))
  db.init(dir)
  db.call('upsert', { taskId: 'd12s5', taskContent: 'bye' })
  const r = db.call('hardDelete', 'd12s5')
  assert.deepEqual(r, ['d12s5'])
  const ops = db.call('syncOplogSince', { sinceSeq: 0, limit: 10000 })
  assert.ok(ops.some(o => o.entity === 'todo' && o.entityId === 'd12s5'), 'real deletion still captured')
  db.close()
})

test('hardDeleteMany returns only the ids that actually existed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd12-harddel3-'))
  db.init(dir)
  db.call('upsert', { taskId: 'd12s5a', taskContent: 'a' })
  const r = db.call('hardDeleteMany', ['d12s5a', 'ghost_d12'])
  assert.deepEqual(r, ['d12s5a'])
  db.close()
})

// ---------- Sync-6 + Sync-7: tomatoRemoveByIds guard + result-aware oplog ----------

test('Sync-6/7: tomatoRemoveByIds returns only tombstoned ids; a re-delete is a no-op that re-stamps nothing and logs no pointer', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd12-tomdel-'))
  db.init(dir)
  const T = Date.now() - 60000
  db.call('tomatoAppendMany', [{ tomatoId: 'd12t7', endTime: Date.now(), focusDuration: 5 }])
  const first = db.call('tomatoRemoveByIds', [{ tomatoId: 'd12t7', deletedAt: T, updatedAt: T }])
  assert.deepEqual(first, ['d12t7'])
  const before = db.call('syncOplogSince', { sinceSeq: 0, limit: 10000 }).length
  const second = db.call('tomatoRemoveByIds', ['d12t7'])
  assert.deepEqual(second, [], 'an already-dead id is not tombstoned again')
  const row = rawGet(dir, 'SELECT deleted, deletedAt, updatedAt FROM tomato_records WHERE tomatoId = ?', ['d12t7'])
  assert.equal(row.deletedAt, T, 'the true deletion time must survive a re-delete (was re-stamped to now)')
  assert.equal(row.updatedAt, T, 'the true LWW age must survive a re-delete')
  assert.equal(db.call('syncOplogSince', { sinceSeq: 0, limit: 10000 }).length, before, 'no phantom pointer for the re-delete')
  db.close()
})

test('Sync-6/7: tomatoRemoveByIds of an absent id emits no oplog pointer', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd12-tomdel2-'))
  db.init(dir)
  const before = db.call('syncOplogSince', { sinceSeq: 0, limit: 10000 }).length
  const r = db.call('tomatoRemoveByIds', ['no_such_tomato'])
  assert.deepEqual(r, [])
  assert.equal(db.call('syncOplogSince', { sinceSeq: 0, limit: 10000 }).length, before)
  db.close()
})

