/**
 * Meta-key layout contracts of the CLI:
 *   - tomato estimate: `tomatoEstimateState:<taskId>` = plain integer string; the legacy whole-doc
 *     blob `tomatoEstimateState` is lazily migrated on the first write (per-task keys emitted,
 *     legacy key deleted); readers fall back to the legacy blob only on a per-task miss; clearing
 *     an estimate deleteMeta-s the per-task key (tombstone);
 *   - project flag: `projectCategoryFlag:<categoryId>` = '1' (set = setMeta, unmark = deleteMeta);
 *     readers union the legacy `projectCategoryIds` array with the flags.
 * Isolated temp DB via TODO_DB_DIR; never touches real data.
 * Run: node --test tests/integration/cli/per-task-estimate-keys-and-per-category-project-flags.test.mjs
 */
import { createRequire } from 'module'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { isolatedTmpDir } from '../../support/tmp-dir.mjs'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-x2x3-')
const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
const lib = require_('../../../cli/lib.js')

db.init(process.env.TODO_DB_DIR)

let seq = 0
function seedTask (over = {}) {
  const now = Date.now() + (seq++)
  const t = {
    taskId: 'tid_x_' + seq, complete: false, createTime: now, delete: false, reminderTime: 0,
    reminderOffsets: [], estimate: 0, difficulty: 0, repeatId: null, subtasks: null, image: null,
    files: null, categoryId: 0, updateTime: now, syncTime: 0, taskContent: 'x2 task',
    taskDescribe: '', taskSort: 0, todoTime: 0, userId: 1, status: 'add', version: 0, ...over
  }
  db.call('upsert', t)
  return t
}

const metaGet = k => db.call('getMeta', k)

/* ---------- X2: per-task tomato estimate keys ---------- */

test('CLI set estimate writes per-task key (plain integer string), not the legacy blob', () => {
  const t = seedTask()
  const r = lib.setEstimate(String(t.taskId), 7)
  assert.equal(r.tomatoEstimate, 7)
  assert.equal(metaGet('tomatoEstimateState:' + t.taskId), '7', 'per-task key = plain integer string')
  assert.equal(metaGet('tomatoEstimateState'), null, 'legacy whole-doc blob is not written anymore')
})

test('first write lazily migrates the legacy blob to per-task keys and deletes the legacy key', () => {
  const t = seedTask()
  // Simulate pre-migration state written by an old CLI/renderer: whole-doc blob.
  db.call('setMeta', ['tomatoEstimateState', JSON.stringify({ [t.taskId]: 5, 'legacy-other': 3 })])
  const r = lib.setEstimate(String(t.taskId), 9)
  assert.equal(r.tomatoEstimate, 9)
  assert.equal(metaGet('tomatoEstimateState:' + t.taskId), '9', 'touched task gets its fresh per-task key')
  assert.equal(metaGet('tomatoEstimateState:legacy-other'), '3', 'untouched legacy entries are fanned out to per-task keys')
  assert.equal(metaGet('tomatoEstimateState'), null, 'legacy blob key is deleteMeta-d after migration (sync tombstone)')
})

test('reader falls back to the legacy blob only when the per-task key is absent', () => {
  const t = seedTask()
  db.call('setMeta', ['tomatoEstimateState', JSON.stringify({ [t.taskId]: 4 })])
  assert.equal(lib.getEstimateOf(String(t.taskId)), 4, 'legacy fallback answers on per-task miss')
  db.call('setMeta', ['tomatoEstimateState:' + t.taskId, '6'])
  assert.equal(lib.getEstimateOf(String(t.taskId)), 6, 'per-task key wins over the legacy blob')
})

test('clearing an estimate deleteMeta-s the per-task key (tombstone, not empty string)', () => {
  const t = seedTask()
  lib.setEstimate(String(t.taskId), 3)
  lib.setEstimate(String(t.taskId), 0)
  assert.equal(metaGet('tomatoEstimateState:' + t.taskId), null, 'cleared = key deleted')
})

/* ---------- X3: per-category project flags ---------- */

test('marking a project writes flag key projectCategoryFlag:<id> = \'1\' and leaves the legacy array alone', () => {
  const c = lib.addCategory('X3Proj')
  lib.setProjectFlag(c.categoryId, true)
  assert.equal(metaGet('projectCategoryFlag:' + c.categoryId), '1')
  assert.equal(metaGet('projectCategoryIds'), null, 'legacy whole-doc array is no longer written')
  assert.ok(lib.getProjects().some(p => String(p.categoryId) === String(c.categoryId)))
})

test('unmarking deleteMeta-s the flag key', () => {
  const c = lib.addCategory('X3Unmark')
  lib.setProjectFlag(c.categoryId, true)
  lib.setProjectFlag(c.categoryId, false)
  assert.equal(metaGet('projectCategoryFlag:' + c.categoryId), null)
  assert.equal(lib.getProjects().some(p => String(p.categoryId) === String(c.categoryId)), false)
})

test('legacy whole-doc array is still honored (union read fallback)', () => {
  const c = lib.addCategory('X3Legacy')
  db.call('setMeta', ['projectCategoryIds', JSON.stringify([c.categoryId])])
  assert.ok(lib.getProjectIds().includes(String(c.categoryId)), 'legacy array ids surface via the union reader')
  assert.ok(lib.getProjects().some(p => String(p.categoryId) === String(c.categoryId)), 'legacy-only project still lists')
  // Mixed state: flags + legacy ids are unioned, no clobber either way.
  const c2 = lib.addCategory('X3Mixed')
  lib.setProjectFlag(c2.categoryId, true)
  const ids = lib.getProjectIds()
  assert.ok(ids.includes(String(c.categoryId)) && ids.includes(String(c2.categoryId)))
})
