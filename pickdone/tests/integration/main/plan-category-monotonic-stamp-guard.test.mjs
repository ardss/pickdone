/** planAddMany and upsertCategory carry NO monotonic-stamp guard — their storage contract is
 *  VERBATIM preservation of an explicit stamp. Sync-apply adjudicates winners before the flush
 *  write, and the conflict-backup restore path legitimately re-applies OLDER values (its whole
 *  purpose; see the note in db/plans.js). The category twin carries the same contract: a
 *  restored tombstone keeps its stamps. These tests pin that doctrine so a storage-level LWW
 *  gate does not creep back.
 *  Isolated tmp DB via TODO_DB_DIR — never the real user DB.
 *  Run: node --test tests/integration/main/plan-category-monotonic-stamp-guard.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { isolatedTmpDir } from '../../support/tmp-dir.mjs'
import { createRequire } from 'node:module'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-w89-verbatim-stamps-')
const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
db.init(process.env.TODO_DB_DIR)

const now = Date.now()
const OLD = now - 7 * 24 * 3600 * 1000

test('planAddMany preserves an explicit OLD stamp verbatim (conflict-backup restore doctrine)', () => {
  const taskId = 'w89host_' + Math.random().toString(36).slice(2)
  db.call('upsert', { taskId, taskContent: 'w89 plan host', taskDescribe: '', complete: false, deleted: false })
  const accepted = db.call('planAddMany', [{ id: 'w89chip1', taskId, day: '2026-12-01', mm: '09:00', sort: 0, updatedAt: OLD }])
  assert.equal(accepted.length, 1)
  const chip = db.call('planAll').find(c => c.id === 'w89chip1')
  assert.equal(chip.updatedAt, OLD, 'the restored/echoed peer age must land verbatim — re-aging here broke conflict-backup restore and plan/filter egress hydration')
})

test('upsertCategory preserves an explicit OLD stamp verbatim (restored tombstone keeps its stamps)', () => {
  assert.ok(db.call('upsertCategory', { id: 900201, userId: 840001, name: 'W89 Verbatim', color: '#123456', createdAt: now, sort: 1, isFolder: 0, parentId: 0, updatedAt: OLD }))
  const row = db.call('categoriesAllRows').find(r => r.id === 900201)
  assert.equal(row.updatedAt, OLD, 'no fresh-now LWW win on restore — the tombstone age is the contract')
})
