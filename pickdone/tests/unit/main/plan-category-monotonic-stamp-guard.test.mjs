/** W89 F3 fix 3 (P3): explicit sync stamps used to land VERBATIM through planAddMany and
 *  upsertCategory — a replay/restore of an OLD stamp rewound the row's LWW age (W37/W83 fixed
 *  the sibling doors: filters.filterUpsert 2026-11-06, db-sync-schema rowPut 2026-11-25). The
 *  stamp is now adopted only when >= max(now, (cur.updatedAt||0)+1); junk/old stamps land at
 *  the guard. Fresh stamps (sync-apply skew-clamp legal, up to +10min future) still survive.
 *  Isolated tmp DB via TODO_DB_DIR — never the real user DB.
 *  Run: node --test tests/unit/main/plan-category-monotonic-stamp-guard.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isolatedTmpDir } from '../../lib/tmp-dir.mjs'
import { createRequire } from 'node:module'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-w89-f3-stamps-')
const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
db.init(process.env.TODO_DB_DIR)

const now = Date.now()
const OLD = now - 7 * 24 * 3600 * 1000
const FRESH = now + 5 * 60 * 1000 // legal peer future stamp (within the sync skew clamp)

test('W89 F3 planAddMany: a replayed OLD explicit stamp no longer rewinds the chip LWW age', () => {
  const taskId = db.call('upsert', { taskContent: 'w89 plan host', taskDescribe: '' })
  const accepted = db.call('planAddMany', [{ taskId, day: '2026-12-01', mm: '09:00', sort: 0 }])
  assert.equal(accepted.length, 1)
  const chipId = accepted[0]
  // Advance the stored age past OLD, then replay the old-stamped chip (restore/echo shape).
  db.call('planUpdateChip', { id: chipId, day: '2026-12-02', mm: '10:00' })
  const aged = db.call('planAll').find(c => c.id === chipId)
  assert.ok(aged.updatedAt > OLD, 'sanity: the stored age advanced beyond the replayed stamp')
  db.call('planAddMany', [{ id: chipId, taskId, day: '2026-12-01', mm: '09:00', sort: 0, updatedAt: OLD }])
  const after = db.call('planAll').find(c => c.id === chipId)
  assert.ok(after.updatedAt >= aged.updatedAt + 1, 'red pre-fix: the OLD stamp landed verbatim and rewound the LWW age below the stored row')
})

test('W89 F3 planAddMany: a fresh (skew-clamp legal) explicit stamp still survives verbatim', () => {
  const taskId = db.call('upsert', { taskContent: 'w89 plan fresh', taskDescribe: '' })
  const accepted = db.call('planAddMany', [{ taskId, day: '2026-12-03', mm: '08:00', sort: 0, updatedAt: FRESH }])
  const chip = db.call('planAll').find(c => c.id === accepted[0])
  assert.equal(chip.updatedAt, FRESH, 'the peer LWW age survives when it is not a rewind')
})

test('W89 F3 planAddMany: a new chip with an explicit old stamp lands at the guard, not the stamp', () => {
  const taskId = db.call('upsert', { taskContent: 'w89 plan mint', taskDescribe: '' })
  const accepted = db.call('planAddMany', [{ taskId, day: '2026-12-04', mm: '07:00', sort: 0, updatedAt: OLD }])
  const chip = db.call('planAll').find(c => c.id === accepted[0])
  assert.ok(chip.updatedAt >= now, 'red pre-fix: OLD landed verbatim on a brand-new row')
})

test('W89 F3 upsertCategory: a replayed OLD explicit stamp no longer rewinds the row LWW age', () => {
  const catId = 'w89cat1'
  assert.ok(db.call('upsertCategory', { id: catId, name: 'W89 Cat', color: '#123456', createdAt: now, sort: 1, isFolder: 0, parentId: 0 }))
  db.call('upsertCategory', { id: catId, name: 'W89 Cat v2', color: '#123456', createdAt: now, sort: 1, isFolder: 0, parentId: 0 })
  const rows = db.call('categoriesAllRows')
  const aged = rows.find(r => String(r.id) === catId)
  assert.ok(aged && aged.updatedAt > OLD, 'sanity: stored age advanced')
  assert.ok(db.call('upsertCategory', { id: catId, name: 'W89 Cat', color: '#123456', createdAt: now, sort: 1, isFolder: 0, parentId: 0, updatedAt: OLD }), 'the guarded upsert still lands (as a re-aged write)')
  const after = db.call('categoriesAllRows').find(r => String(r.id) === catId)
  assert.ok(after.updatedAt >= aged.updatedAt + 1, 'red pre-fix: OLD stamp landed verbatim and rewound the LWW age')
})

test('W89 F3 upsertCategory: a fresh explicit stamp still survives and a no-op stays a no-op', () => {
  const catId = 'w89cat2'
  assert.ok(db.call('upsertCategory', { id: catId, name: 'W89 Fresh', color: '#000', createdAt: now, sort: 0, isFolder: 0, parentId: 0, updatedAt: FRESH }))
  const after = db.call('categoriesAllRows').find(r => String(r.id) === catId)
  assert.equal(after.updatedAt, FRESH, 'peer LWW age survives')
  assert.equal(db.call('upsertCategory', { id: catId, name: 'W89 Fresh', color: '#000', createdAt: now, sort: 0, isFolder: 0, parentId: 0, updatedAt: FRESH }), false, 'identical re-upsert stays a no-op (no phantom delta)')
})
