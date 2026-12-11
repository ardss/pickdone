/** Hard deletes GC the per-task meta inside the delete transaction. hardDelete/hardDeleteMany
 *  remove `tomatoEstimateState:<taskId>` and `pd.taskProject.v2:<taskId>`: sync/manifest-issued
 *  hard deletes bypass the renderer purgeIds path (which calls setEstimate(id,0)), so the
 *  estimate meta row would otherwise leak until the next startup MetaGC, and the project
 *  assignment would be orphaned and fanned out to peers. purgeRecycleBin / purgeSeedTodos follow
 *  the same lifecycle rule for the project-assignment keys.
 * Run: node --test tests/integration/main/harddelete-gcs-estimate-and-project-meta.test.mjs */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const db = require('../../../src/main/db.js')

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'd10-est-gc-'))

test('hardDelete removes tomatoEstimateState:<id> in the same transaction', () => {
  const dir = tmp()
  db.init(dir)
  db.call('upsert', { taskId: 'est_t1', taskContent: 'task one' })
  db.call('setMeta', ['tomatoEstimateState:est_t1', '25'])
  assert.equal(db.call('getMeta', 'tomatoEstimateState:est_t1'), '25')
  db.call('hardDelete', 'est_t1')
  assert.equal(db.call('getMeta', 'tomatoEstimateState:est_t1'), null, 'estimate meta dies with the row (red before the fix: leaked)')
})

test('hardDeleteMany removes tomatoEstimateState:<id> for every id', () => {
  const dir = tmp()
  db.init(dir)
  db.call('upsert', { taskId: 'est_t2', taskContent: 'task two' })
  db.call('upsert', { taskId: 'est_t3', taskContent: 'task three' })
  db.call('setMeta', ['tomatoEstimateState:est_t2', '10'])
  db.call('setMeta', ['tomatoEstimateState:est_t3', '20'])
  db.call('hardDeleteMany', ['est_t2', 'est_t3'])
  assert.equal(db.call('getMeta', 'tomatoEstimateState:est_t2'), null)
  assert.equal(db.call('getMeta', 'tomatoEstimateState:est_t3'), null)
})

test('purgeRecycleBin GCs the estimate keys of purged rows (same lifecycle rule)', () => {
  const dir = tmp()
  db.init(dir)
  db.call('upsert', { taskId: 'est_t4', taskContent: 'recycled', delete: 1 }) // recycle-bin row (renderer field shape: `delete`, db-rows maps it to the deleted column)
  db.call('setMeta', ['tomatoEstimateState:est_t4', '5'])
  const purged = db.call('purgeRecycleBin')
  assert.ok(purged.includes('est_t4'))
  assert.equal(db.call('getMeta', 'tomatoEstimateState:est_t4'), null)
})

/* ---------- W80-F3: pd.taskProject.v2:<taskId> dies with the purged row ---------- */
/* Same lifecycle rule as the estimate family above: the per-task project-assignment meta row
 * used to outlive purgeRecycleBin / purgeSeedTodos forever, feeding every future dump's
 * projectV2Keys enumeration. */

test('purgeRecycleBin removes pd.taskProject.v2:<id> of purged rows', () => {
  const dir = tmp()
  db.init(dir)
  db.call('upsert', { taskId: 'tp_t1', taskContent: 'recycled', delete: 1 })
  db.call('setMeta', ['pd.taskProject.v2:tp_t1', 'prj_1'])
  const purged = db.call('purgeRecycleBin')
  assert.ok(purged.includes('tp_t1'))
  assert.equal(db.call('getMeta', 'pd.taskProject.v2:tp_t1'), null, 'red before the fix: project-assignment meta leaked past the purge')
})

test('purgeSeedTodos removes pd.taskProject.v2:<id> of purged seed rows', () => {
  const dir = tmp()
  db.init(dir)
  db.call('upsert', { taskId: 'seed_tp2', taskContent: 'seed row' })
  db.call('setMeta', ['pd.taskProject.v2:seed_tp2', 'prj_2'])
  const purged = db.call('purgeSeedTodos')
  assert.ok(purged.includes('seed_tp2'))
  assert.equal(db.call('getMeta', 'pd.taskProject.v2:seed_tp2'), null, 'red before the fix: seed purge leaked the assignment key')
})
