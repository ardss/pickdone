/**
 * W82 F2 — subtask un-check renewal cleanup discriminator (P2, cli/lib-subs.cjs).
 *
 * The un-check path used a bare day-only heuristic (`group.find(x => x.dayStart > t.dayStart)`
 * + "is last"), identical to the one W7 P1 already replaced in lib.js `done --undo` with the
 * shared repeat-undo-core discriminator. A `repeat on` PRE-GENERATED future instance (minted
 * BEFORE the completion — createTime < completedAt) whose dayStart happened to be the next
 * later day was soft-deleted by an innocent sub-uncheck. Fix: lib-subs calls the same
 * findRenewedNextInstance as lib.js undo.
 *
 * Behavior asserted (against the real db layer, d22-style fixture):
 *   - a pre-generated future instance (createTime BEFORE completedAt) SURVIVES the un-check;
 *   - a genuine renewal instance (createTime >= completedAt) is still soft-deleted;
 *   - the un-check itself returns the removedRenewal envelope in both shapes.
 *
 * Run: node --test tests/unit/cli/subtask-uncheck-renewal-discriminator.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { isolatedTmpDir } from '../../lib/tmp-dir.mjs'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-cli-w82f2-subs-')
const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
const lib = require_('../../../cli/lib.js')
const core = require_('../../../src/main/core/todo-core.js')
const dayjs = require_('dayjs')

db.init(process.env.TODO_DB_DIR)

let _seq = 0
function seed (over = {}) {
  const now = Date.now() + (_seq++)
  const t = {
    complete: false, createTime: now, delete: false,
    reminderTime: 0, reminderOffsets: [], reminderExtra: [], estimate: 0, difficulty: 0,
    repeatId: null, subtasks: null, image: null, files: null,
    categoryId: 0, updateTime: now, syncTime: 0,
    taskContent: 'w82f2 subs task', taskDescribe: '',
    taskSort: 0, todoTime: 0, userId: 1, status: 'add', version: 0, ...over
  }
  if (!t.taskId) t.taskId = core.genTaskId(1, now)
  db.call('upsert', t)
  return db.call('getById', t.taskId)
}

const DAY = 86400000

/** Parent: a completed repeat instance today, with one checked subtask (so un-checking it un-completes the parent) */
let _rid = 0
function seedCompletedParent (completedAt, dayOffset = 0) {
  // Unique rid per test: the db layer enforces UNIQUE(recurGroupId, scheduledDay), and the
  // fixture days are all relative to today, so a shared rid would collide across tests.
  const rid = 'rid-w82f2-' + (++_rid)
  const t = seed({
    taskContent: 'w82f2 parent',
    complete: true,
    completedAt,
    repeatId: rid,
    todoTime: +dayjs().startOf('day') + dayOffset,
    dayStart: +dayjs().startOf('day') + dayOffset,
    subtasks: JSON.stringify([{ text: 'step', checked: true }]),
  })
  return t
}

function liveGroup (rid) {
  return db.call('queryTodos', { deleted: 0, repeatId: rid })
}

test('un-check does NOT soft-delete a repeat-on PRE-GENERATED future instance (createTime before completedAt)', () => {
  const completedAt = Date.now()
  const parent = seedCompletedParent(completedAt)
  // Pre-generated tomorrow instance: minted by `repeat on` BEFORE the completion → createTime << completedAt
  const preGen = seed({
    taskContent: 'w82f2 pre-generated sibling',
    repeatId: parent.repeatId,
    dayStart: parent.dayStart + DAY,
    todoTime: parent.todoTime + DAY,
    createTime: completedAt - DAY, // created a day BEFORE the completion
  })
  const r = lib.checkSubtask(parent.taskId, 'step', false)
  assert.equal(r.complete, false, 'parent is un-completed by the sub-uncheck')
  const survivor = db.call('getById', preGen.taskId)
  assert.ok(survivor && !survivor.delete && !survivor.deletedAt,
    'RED before the fix: the day-only heuristic soft-deleted the pre-generated future instance')
  assert.equal(r.removedRenewal, null, 'no renewal removal reported for a pre-generated sibling')
})

test('un-check still removes a GENUINE renewal instance (createTime at/after completedAt)', () => {
  const completedAt = Date.now() - 1000
  const parent = seedCompletedParent(completedAt)
  // Renewal instance: minted BY the completion → createTime >= completedAt
  const renewed = seed({
    taskContent: 'w82f2 renewal next',
    repeatId: parent.repeatId,
    dayStart: parent.dayStart + DAY,
    todoTime: parent.todoTime + DAY,
    createTime: completedAt + 500,
  })
  const r = lib.checkSubtask(parent.taskId, 'step', false)
  const gone = db.call('getById', renewed.taskId)
  assert.ok(gone && gone.delete, 'the auto-renewed instance is soft-deleted (regression guard: fix must not over-preserve)')
  assert.equal(r.removedRenewal, renewed.taskId)
})

test('un-check leaves an EARLIER sibling alone even when a renewal exists (nearest-later rule)', () => {
  const completedAt = Date.now() - 1000
  const parent = seedCompletedParent(completedAt, DAY) // parent is tomorrow; an older sibling exists
  const older = seed({
    taskContent: 'w82f2 older sibling',
    repeatId: parent.repeatId,
    dayStart: parent.dayStart - DAY,
    todoTime: parent.todoTime - DAY,
    createTime: completedAt - 3 * DAY,
    complete: false,
  })
  const renewed = seed({
    taskContent: 'w82f2 renewal after-tomorrow',
    repeatId: parent.repeatId,
    dayStart: parent.dayStart + DAY,
    todoTime: parent.todoTime + DAY,
    createTime: completedAt + 500,
  })
  lib.checkSubtask(parent.taskId, 'step', false)
  const olderAfter = db.call('getById', older.taskId)
  assert.ok(olderAfter && !olderAfter.delete, 'the earlier sibling is never the renewal target')
  assert.ok(db.call('getById', renewed.taskId).delete, 'the renewal after the undone day is still removed')
})

test('no stray rows: the group collapses to the surviving live instances after an un-check', () => {
  const completedAt = Date.now()
  const parent = seedCompletedParent(completedAt)
  seed({
    taskContent: 'w82f2 pre-generated keep',
    repeatId: parent.repeatId,
    dayStart: parent.dayStart + DAY,
    todoTime: parent.todoTime + DAY,
    createTime: completedAt - DAY,
  })
  lib.checkSubtask(parent.taskId, 'step', false)
  const live = liveGroup(parent.repeatId).filter(x => !x.delete)
  assert.equal(live.length, 2, 'parent + pre-generated sibling remain live')
})
