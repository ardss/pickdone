/**
 * Undo history merge window and the yesterday bucket caliber:
 *  1. historyPush's 400ms merge window merges ONLY a same-content push (echo of the stack top).
 *     HISTORY_ACTION dispatches fire for nested actions too (a repeat completion's renewal addTodo,
 *     purge/restore strips); a differing push inside the window is skipped and _histLastPushAt is
 *     left untouched, so the outer user operation's baseline snapshot survives as the undo point.
 *     A push after the window closes is a fresh entry.
 *  2. todoComputeViews: the yesterdayTodoList filter uses the same coarse
 *     Math.round((dayStart - today) / DAY_MS) diff as the main bucketing loop, so a clock-drifted
 *     dayStart lands in yesterdayTodoList AND the expired side consistently.
 * Run: node --test tests/unit/renderer/undo-nested-snapshot-and-yesterday-caliber.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createStore } from 'vuex'
import todo from '../../../renderer/js/store/todo.js'
import { historyPush } from '../../../renderer/js/store/helpers/undo.js'
import { dayjs, DAY_MS } from '../../../renderer/js/utils/core.js'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const freshState = () => ({ undoStack: [], redoStack: [], _histLastPushAt: 0, _histBytes: 0, _histRedoBytes: 0, _histEpoch: 0 })

/* ---------- fix 1: nested HISTORY_ACTION snapshots must not displace the outer baseline ---------- */

test('differing push inside the 400ms window is skipped — stack top (outer baseline) survives', () => {
  const s = freshState()
  historyPush(s, '{"todoList":[],"recycleList":[]}') // outer user op's pre-mutation baseline, starts the window
  const baseline = s.undoStack[s.undoStack.length - 1]
  // Nested dispatch's before-hook snapshot 100ms later: state already differs (post-mutation intermediate)
  historyPush(s, '{"todoList":[{"taskId":"renewal"}],"recycleList":[]}')
  assert.equal(s.undoStack.length, 1, 'no new entry stacked for the nested intermediate snapshot')
  assert.equal(s.undoStack[s.undoStack.length - 1], baseline, 'the OUTER baseline snapshot is still the stack top')
  assert.equal(s._histBytes, baseline.length, 'byte accounting untouched by the skipped push')
})

test('_histLastPushAt is NOT refreshed by a skipped push (window does not extend)', async () => {
  const s = freshState()
  historyPush(s, 'A')
  const firstAt = s._histLastPushAt
  historyPush(s, 'B') // differing → skipped
  assert.equal(s._histLastPushAt, firstAt, 'skip leaves the window anchor at the outer push time')
})

test('same-content push inside the window still merges (echo semantics preserved)', () => {
  const s = freshState()
  const snap = '{"todoList":[],"recycleList":[]}'
  historyPush(s, snap)
  historyPush(s, snap) // identical content (e.g. a dispatch that does not mutate) → merge branch
  assert.equal(s.undoStack.length, 1, 'identical snapshot merges into the top as before')
  assert.equal(s.undoStack[0], snap)
  assert.equal(s.redoStack.length, 0, 'merge still clears the redo stack')
})

test('push after the window closes is a fresh independent entry (real undo points not lost)', () => {
  const s = freshState()
  historyPush(s, 'A')
  s._histLastPushAt = Date.now() - 500 // window expired
  historyPush(s, 'B')
  assert.equal(s.undoStack.length, 2, 'outside the window both entries stack as before')
  assert.deepEqual(s.undoStack, ['A', 'B'])
})

test('repeat-task scenario — outer toggle baseline survives the nested renewal addTodo push', () => {
  const s = freshState()
  const beforeToggle = JSON.stringify({ todoList: [{ taskId: 'r1', complete: false }], recycleList: [] })
  const afterToggleBeforeRenewal = JSON.stringify({ todoList: [{ taskId: 'r1', complete: true }], recycleList: [] })
  const afterRenewal = JSON.stringify({ todoList: [{ taskId: 'r1', complete: true, updateTime: 2 }], recycleList: [] })
  historyPush(s, beforeToggle) // before-hook of the outer toggleComplete
  historyPush(s, afterToggleBeforeRenewal) // before-hook of the NESTED renewal addTodo (old code overwrote the baseline here)
  historyPush(s, afterRenewal) // before-hook of a further nested dispatch
  assert.equal(s.undoStack.length, 1)
  assert.equal(s.undoStack[0], beforeToggle, 'one undo lands on the pre-toggle state — the "complete" step stays undoable')
})

/* ---------- fix 2: yesterday filter uses the same coarse diff caliber as the loop ---------- */

const today = +dayjs().startOf('day')

const buildStore = rows => createStore({
  modules: {
    todo: { ...todo, state: () => ({ ...todo.state(), todoList: rows }) },
    settings: {
      namespaced: true,
      state: { recycleBinAutoDeleteDays: 0, showNoDate: false, todoBoxCategoryId: -1, todoBoxSortOrder: 'asc', todoBoxSortMethod: 'created', sortMode: 'default' }
    }
  }
})

const row = (id, patch = {}) => ({
  taskId: id, taskContent: id, delete: false, complete: false,
  dayStart: 0, todoTime: 0, createTime: 1000, updateTime: 1000, completedAt: 0,
  ...patch
})

test('drifted yesterday dayStart lands in yesterdayTodoList AND the expired side consistently', async () => {
  // A few hours INTO yesterday (past its midnight): coarse round gives -1, the old strict === missed it
  const driftedEarly = today - DAY_MS + 5 * 3600 * 1000
  // A few hours BEFORE yesterday's midnight (drifted clock): coarse round still gives -1, old === missed it
  const driftedLate = today - DAY_MS - 5 * 3600 * 1000
  const store = buildStore([
    row('drift-early', { dayStart: driftedEarly }),
    row('drift-late', { dayStart: driftedLate }),
    row('exact-yesterday', { dayStart: today - DAY_MS }),
    row('today', { dayStart: today })
  ])
  const yIds = store.getters['todo/views'].yesterdayTodoList.map(t => t.taskId)
  assert.ok(yIds.includes('drift-early'), 'drifted-early row is grouped as yesterday (was silently dropped by the strict ===)')
  assert.ok(yIds.includes('drift-late'), 'drifted-late row stays grouped as yesterday')
  assert.ok(yIds.includes('exact-yesterday'), 'exact yesterday row unchanged')
  assert.ok(!yIds.includes('today'), 'today row not misfiled into yesterday')
  // Consistency with the loop's coarse buckets: a coarse -1 row must not appear in today/tomorrow
  const views = store.getters['todo/views']
  const allGrouped = [
    ...views.recent.today.map(t => t.taskId),
    ...views.recent.tomorrow.map(t => t.taskId),
    ...views.recent.dayAfterTomorrow.map(t => t.taskId)
  ]
  for (const id of ['drift-early', 'drift-late', 'exact-yesterday']) {
    assert.ok(!allGrouped.includes(id), `${id} does not double-list in the today/tomorrow/after2 groups`)
  }
})

test('helper source — yesterday filter carries the coarse Math.round caliber (no strict === on dayStart)', () => {
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../renderer/js/store/helpers/todoComputeViews.js'), 'utf8')
  const m = src.match(/const yesterday = live\.filter\([\s\S]*?\}\)/)
  assert.ok(m, 'yesterday filter block found')
  assert.ok(m[0].includes('Math.round'), 'uses the same coarse round diff as the main loop')
  assert.ok(!m[0].includes('=== +dayjs'), 'no strict dayStart === (startOf day -1) comparison left')
})
