/** hardDelete/hardDeleteMany GC `pd.taskProject.v2:<taskId>` inside the delete transaction
 *  (same lifecycle rule purge-ops.cjs enforces). The per-task project-assignment meta is a
 *  SYNC entity: a recycle-bin "delete permanently" that leaves the row behind orphans it forever
 *  AND fans the stale assignment out to peers. Other tasks' assignments stay untouched
 *  (exact-key delete). Also pins the startup computeMetaGc backstop: an assignment key whose
 *  owning task id is gone is GC-eligible so pre-existing orphans converge.
 * Run: node --test tests/integration/main/harddelete-taskproject-cascade.test.mjs */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const db = require('../../../src/main/db.js')
const { computeMetaGc } = require('../../../src/main/handlers/shared.js')

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'w95-tp-cascade-'))

test('hardDelete removes pd.taskProject.v2:<id> in the same transaction', () => {
  const dir = tmp()
  db.init(dir)
  db.call('upsert', { taskId: 'tp_hd1', taskContent: 'task one' })
  db.call('setMeta', ['pd.taskProject.v2:tp_hd1', 'prj_1'])
  assert.equal(db.call('getMeta', 'pd.taskProject.v2:tp_hd1'), 'prj_1')
  db.call('hardDelete', 'tp_hd1')
  assert.equal(db.call('getMeta', 'pd.taskProject.v2:tp_hd1'), null,
    'red before the fix: the project-assignment meta row outlived its task and fanned out to peers')
})

test('hardDeleteMany removes pd.taskProject.v2:<id> for every id in the batch', () => {
  const dir = tmp()
  db.init(dir)
  db.call('upsert', { taskId: 'tp_hd2', taskContent: 'task two' })
  db.call('upsert', { taskId: 'tp_hd3', taskContent: 'task three' })
  db.call('setMeta', ['pd.taskProject.v2:tp_hd2', 'prj_2'])
  db.call('setMeta', ['pd.taskProject.v2:tp_hd3', 'prj_3'])
  const deleted = db.call('hardDeleteMany', ['tp_hd2', 'tp_hd3'])
  assert.deepEqual(deleted, ['tp_hd2', 'tp_hd3'])
  assert.equal(db.call('getMeta', 'pd.taskProject.v2:tp_hd2'), null)
  assert.equal(db.call('getMeta', 'pd.taskProject.v2:tp_hd3'), null)
})

test('hardDelete leaves OTHER tasks assignments untouched (exact-key delete, no pattern widening)', () => {
  const dir = tmp()
  db.init(dir)
  db.call('upsert', { taskId: 'tp_keep', taskContent: 'survivor' })
  db.call('upsert', { taskId: 'tp_die', taskContent: 'doomed' })
  db.call('setMeta', ['pd.taskProject.v2:tp_keep', 'prj_keep'])
  db.call('setMeta', ['pd.taskProject.v2:tp_die', 'prj_die'])
  db.call('hardDelete', 'tp_die')
  assert.equal(db.call('getMeta', 'pd.taskProject.v2:tp_keep'), 'prj_keep',
    'the survivor assignment must survive the delete of an unrelated task')
})

test('startup meta GC: pd.taskProject.v2:<id> whose owning task is gone is GC-eligible (orphan convergence)', () => {
  const todos = [
    { taskId: 'live_1', delete: 0 },
    { taskId: 'binned_1', delete: 1 } // recycle-bin rows still count as live tasks (restore click away)
  ]
  const dead = computeMetaGc(
    ['pd.taskProject.v2:gone_1', 'pd.taskProject.v2:live_1', 'pd.taskProject.v2:binned_1', 'unrelated:key'],
    [], todos, { syncMetaGraceMs: 0 }
  )
  assert.deepEqual(dead, ['pd.taskProject.v2:gone_1'],
    'only the assignment whose task id vanished is dead; live and recycle-bin-restorable assignments stay')
})
