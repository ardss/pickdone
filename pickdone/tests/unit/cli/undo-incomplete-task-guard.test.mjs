/**
 * W82 F2 — `done --undo` completed-only guard (P3, cli/lib.js toggleComplete).
 *
 * Undoing an INCOMPLETE task used to write anyway: the no-op patch {complete:false,
 * completedAt:0} re-stamped updateTime (a fake-fresh LWW row that beats real edits on other
 * devices, plus an oplog delta for nothing), and the legacy renewal cleanup could soft-delete
 * a repeat group's pre-generated future instance. Fix: the undo branch skips when the task is
 * not complete and has no repeatId — the same `skipped` envelope shape as the done direction.
 *
 * Run: node --test tests/unit/cli/undo-incomplete-task-guard.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { isolatedTmpDir } from '../../lib/tmp-dir.mjs'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-cli-w82f2-undo-')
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
    taskContent: 'w82f2 undo task', taskDescribe: '',
    taskSort: 0, todoTime: 0, userId: 1, status: 'add', version: 0, ...over
  }
  if (!t.taskId) t.taskId = core.genTaskId(1, now)
  db.call('upsert', t)
  return db.call('getById', t.taskId)
}

test('undo on an INCOMPLETE task is a skip: no write, no updateTime re-stamp, no audit entry', () => {
  const t = seed()
  const before = db.call('getById', t.taskId)
  const r = lib.toggleComplete(t.taskId, false)
  assert.equal(r.skipped, true, 'RED before the fix: undo wrote anyway')
  const after = db.call('getById', t.taskId)
  assert.equal(after.updateTime, before.updateTime, 'updateTime untouched (no fake LWW freshness)')
  assert.equal(after.complete, false)
  assert.equal(after.completedAt, 0)
})

test('undo on an incomplete task emits no audit record', () => {
  const audit = require_('../../../cli/audit.js')
  audit.setContext(['undo', 'x'])
  const t = seed()
  const countBefore = audit.readEntries({ n: 10000 }).length
  lib.toggleComplete(t.taskId, false)
  const countAfter = audit.readEntries({ n: 10000 }).length
  assert.equal(countAfter, countBefore, 'no audit/oplog delta for a skipped undo')
})

test('undo on a COMPLETE task still works (guard must not over-skip)', () => {
  const t = seed({ complete: true, completedAt: Date.now() - 500 })
  const r = lib.toggleComplete(t.taskId, false)
  assert.equal(r.skipped, undefined, 'a real undo is not a skip')
  assert.equal(r.complete, false, 'complete flag cleared')
  assert.equal(r.completedAt, 0)
})

test('undo on an incomplete REPEAT instance still runs (renewal cleanup path kept)', () => {
  const t = seed({ repeatId: 'rid-undo-guard', complete: false, completedAt: Date.now() - 500, dayStart: 1, todoTime: 1 })
  const r = lib.toggleComplete(t.taskId, false)
  assert.equal(r.skipped, undefined, 'repeat instances keep the undo path (completedAt-keyed cleanup)')
  assert.equal(r.complete, false)
})

test('undo on a complete task with an incomplete sibling keeps working end-to-end', () => {
  const t = seed({ complete: true, completedAt: Date.now() - 500, repeatId: 'rid-undo-e2e', dayStart: 1, todoTime: 1 })
  const r = lib.toggleComplete(t.taskId, false)
  assert.equal(r.complete, false)
  assert.equal(r.completedAt, 0)
})
