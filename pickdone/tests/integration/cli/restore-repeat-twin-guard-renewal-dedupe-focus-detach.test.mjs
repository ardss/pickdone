/**
 * CLI repeat-restore / renewal / focus contracts (renderer parity):
 *   - `restore` refuses with REPEAT_TWIN_EXISTS when a LIVE instance of the group already occupies
 *     the same scheduled day;
 *   - renewal dedupe includes the recycle bin: a soft-deleted instance on the same rid+day blocks
 *     regeneration (both lib.addTodo and renewRepeatAfterComplete);
 *   - `delete` of a focus-bound task writes the tomato detach command (attach null) before the row
 *     lands in the recycle bin; a stale receipt alone does not trigger it.
 * Isolated temp DB via TODO_DB_DIR; never touches real data.
 * Run: node --test tests/integration/cli/restore-repeat-twin-guard-renewal-dedupe-focus-detach.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import { isolatedTmpDir } from '../../support/tmp-dir.mjs'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-cli-f2-')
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
    taskContent: 'f2 task', taskDescribe: '',
    taskSort: 0, todoTime: 0, userId: 1, status: 'add', version: 0, ...over
  }
  if (!t.taskId) t.taskId = core.genTaskId(1, now)
  db.call('upsert', t)
  return db.call('getById', t.taskId)
}

/* ---------- [F2-1] restore twin guard ---------- */

test('restore succeeds when no live sibling shares the rid+day (unchanged happy path)', () => {
  const D = +dayjs().add(1, 'day').startOf('day')
  const recycled = seed({ taskContent: 'f2 lone recycled', repeatId: 'r_f2a', todoTime: D, delete: true, deletedAt: Date.now(), status: 'delete', version: 0 })
  const restored = lib.restoreTodo(recycled.taskId)
  assert.equal(restored.delete, false, 'no twin → the restore goes through')
})

test('restore refuses with REPEAT_TWIN_EXISTS when a live sibling occupies the same rid+day', () => {
  const D = +dayjs().add(2, 'day').startOf('day')
  const recycled = seed({ taskContent: 'f2 twin recycled', repeatId: 'r_f2b', todoTime: D, delete: true, deletedAt: Date.now(), status: 'delete', version: 0 })
  seed({ taskContent: 'f2 twin live', repeatId: 'r_f2b', todoTime: D }) // renewed while the other sat in the bin
  assert.throws(
    () => lib.restoreTodo(recycled.taskId),
    e => e.code === 'REPEAT_TWIN_EXISTS',
    'red before the fix: the restore write died on the idx_todos_repeat_day UNIQUE stack instead'
  )
  assert.equal(db.call('getById', recycled.taskId).delete, true, 'the refused row stays in the recycle bin')
})

/* ---------- [F2-2] renewal dedupe includes the recycle bin ---------- */

test('completion renewal skips a day whose instance the user soft-deleted (renewRepeatAfterComplete)', () => {
  const base = +dayjs().add(3, 'day').startOf('day')
  const tpl = seed({ taskContent: 'f2 renew skip', todoTime: base })
  const r = lib.repeatOn(tpl.taskId, lib.buildRepeatRule({ type: 'daily', interval: 1 }), 1)
  const next = db.call('queryTodos', { deleted: 0, repeatId: r.rid }).find(x => x.dayStart > base)
  assert.ok(next, 'the expansion produced the next-day instance')
  // The user deletes that day's instance before completing the last live one
  db.call('upsert', { ...next, delete: true, deletedAt: Date.now(), status: 'delete', version: 0 })
  const res = lib.toggleComplete(tpl.taskId, true)
  assert.equal(res.renewed, null, 'red before the fix: the deleted:0 pre-check missed the binned twin and re-minted the day')
  const live = db.call('queryTodos', { deleted: 0, repeatId: r.rid })
  assert.ok(live.every(x => x.dayStart <= base), 'no new live instance appeared on the deliberately deleted day')
})

test('lib.addTodo with a repeatId also skips a binned twin on the target day', () => {
  const D = +dayjs().add(5, 'day').startOf('day')
  seed({ taskContent: 'f2 add binned', repeatId: 'r_f2add', todoTime: D, delete: true, deletedAt: Date.now(), status: 'delete', version: 0 })
  // W96 re-anchor: the binned-twin skip used to be a silent null return (no caller consumed
  // it — importEvents dereferenced the result and mis-reported rollback); the same safety
  // intent (never re-mint the deliberately deleted day) now throws loudly instead.
  assert.throws(() => lib.addTodo({ content: 'f2 add probe', date: dayjs(D).format('YYYY-MM-DD'), repeatId: 'r_f2add' }),
    e => e.code === 'DUPLICATE_IN_RECYCLE_BIN', 'red before the fix: the deleted:0 pre-check alone created a duplicate live instance')
  const live = db.call('queryTodos', { deleted: 0, repeatId: 'r_f2add' })
  assert.equal(live.length, 0, 'no live instance is re-minted for the binned day')
})

/* ---------- [F2-3] delete detaches a focus-bound task ---------- */

test('deleting a focus-bound task writes the tomato attach-null detach command', () => {
  const t = seed({ taskContent: 'f2 detach bound' })
  lib.commit('meta', 'put', ['tomatoRunningSession', JSON.stringify({
    status: 'startTomatoTime', startedAt: Date.now(), attachTaskId: t.taskId, tomatoTime: 25, restTime: 5, at: Date.now()
  })])
  lib.deleteTodo(t.taskId)
  const slot = JSON.parse(db.call('getMeta', 'cliTomatoCmd') || 'null')
  assert.ok(slot, 'red before the fix: the delete left the focus bound to a recycle-bin task')
  assert.equal(slot.action, 'attach')
  assert.equal(slot.taskId, null, 'attach null = the App-side tomato/attach(null) detach (renderer parity)')
  assert.equal(db.call('getById', t.taskId).delete, true, 'the delete itself still went through')
  lib.commit('meta', 'delete', 'cliTomatoCmd')
})

test('deleting an unbound task writes no tomato command slot', () => {
  const t = seed({ taskContent: 'f2 detach free' })
  lib.deleteTodo(t.taskId)
  assert.equal(db.call('getMeta', 'cliTomatoCmd'), null, 'no phantom detach for an unbound delete')
})

test('a STALE cliTomatoState receipt alone does not trigger the detach (session row wins)', () => {
  // No tomatoRunningSession row; a >15s-old receipt referencing the task must be ignored
  const t = seed({ taskContent: 'f2 detach stale receipt' })
  lib.commit('meta', 'put', ['cliTomatoState', JSON.stringify({
    seq: 1, status: 'startTomatoTime', startedAt: Date.now() - 600000,
    attach: { taskId: t.taskId, content: 'x' }, at: Date.now() - 60000, todayTomatoCount: 0
  })])
  lib.deleteTodo(t.taskId)
  const slot = db.call('getMeta', 'cliTomatoCmd')
  assert.equal(slot, null, 'a stale single-slot receipt must not trigger a phantom detach write')
  lib.commit('meta', 'delete', 'cliTomatoState')
})
