/**
 * A bare `--date` flag (parseArgs stores true) is a USAGE error ("--date needs a value") in
 * plan set / plan rm: it is never coerced to the task's own scheduled day, and no chip is written.
 * A real --date value still works.
 * Isolated temp DB via TODO_DB_DIR; never touches real data.
 * Run: node --test tests/unit/cli/plan-date-flag-requires-value.test.mjs
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import { isolatedTmpDir } from '../../lib/tmp-dir.mjs'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-cli-plan-date-')
const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
const lib = require_('../../../cli/lib.js')
const core = require_('../../../src/main/core/todo-core.js')

db.init(process.env.TODO_DB_DIR)

let _seq = 0
function seed (over = {}) {
  const now = Date.now() + (_seq++)
  const t = {
    complete: false, createTime: now, delete: false,
    reminderTime: 0, reminderOffsets: [], reminderExtra: [], estimate: 0, difficulty: 0,
    repeatId: null, subtasks: null, image: null, files: null,
    categoryId: 0, updateTime: now, syncTime: 0,
    taskContent: '任务', taskDescribe: '',
    taskSort: 0, todoTime: 0, userId: 1, status: 'add', version: 0, ...over
  }
  if (!t.taskId) t.taskId = core.genTaskId(1, now)
  db.call('upsert', t)
  return db.call('getById', t.taskId)
}

function usageOf (fn) {
  try { fn(); return null } catch (e) { return e }
}

test('planSet with date === true (bare --date) throws USAGE "--date needs a value" and writes no chip', () => {
  const t = seed({ dayStart: Date.now() })
  const err = usageOf(() => lib.planSet(t.taskId, '09:00', { date: true }))
  assert.ok(err, 'must throw')
  assert.equal(err.code, 'USAGE')
  assert.match(err.message, /--date needs a value/)
  assert.equal(db.call('planAll', []).filter(r => r.taskId === t.taskId).length, 0, 'no chip may be written')
})

test('planRemove with date === true (bare --date) throws USAGE "--date needs a value"', () => {
  const t = seed({ dayStart: Date.now() })
  const err = usageOf(() => lib.planRemove(t.taskId, { date: true }))
  assert.ok(err, 'must throw')
  assert.equal(err.code, 'USAGE')
  assert.match(err.message, /--date needs a value/)
})

test('a real --date value still works (regression guard)', () => {
  const t = seed({ dayStart: Date.now() })
  const p = lib.planSet(t.taskId, '10:30', { date: '2026-01-02' })
  assert.equal(p.day, '2026-01-02')
  const rm = lib.planRemove(t.taskId, { date: '2026-01-02', at: '10:30' })
  assert.equal(rm.removed, 1)
})
