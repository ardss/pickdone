/**
 * Cross-midnight view regroup regression (2026-11-24): the view groups used to read the wall
 * clock (dayjs().startOf('day')) with no state dependency, and the day-rollover tick's
 * computeViews action never bumped the explicit `viewEpoch` invalidation token — after a quiet
 * midnight the Today/Yesterday/Recent groups kept answering with YESTERDAY's caliber until an
 * unrelated row write happened to re-trigger the getter.
 * Observable behavior covered here:
 *   1. buildViews derives its grouping basis from the REACTIVE state.todo.todayTimestamp
 *      (setTodayTs channel), so a midnight timestamp flip alone re-buckets every group.
 *   2. the computeViews day-tick action commits setTodayTs AND bumps viewEpoch (the getter's
 *      explicit invalidation token, mutated through the real mutation).
 * Run: node --test tests/unit/store/cross-midnight-view-regroup.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

import todo from '../../../renderer/js/store/todo.js'
import { buildViews } from '../../../renderer/js/store/helpers/todoComputeViews.js'

const DAY = 86400000
const midnightOf = ts => { const d = new Date(ts); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() }
const today0 = midnightOf(Date.now())

const T = (over = {}) => ({
  taskId: 't' + Math.random().toString(36).slice(2),
  taskContent: '任务', dayStart: today0, todoTime: today0, createTime: Date.now(),
  updateTime: Date.now(), complete: false, delete: false, taskSort: 0,
  ...over
})

const settings = { recycleBinAutoDeleteDays: 30 }
const viewsOf = todoState => buildViews(todoState, settings)

test('buildViews groups by the reactive todayTimestamp: a midnight flip alone re-buckets today rows into overdue', () => {
  const row = T({ taskId: 'a', dayStart: today0 })
  const before = viewsOf({ todoList: [row], recycleList: [], todayTimestamp: today0 })
  assert.deepEqual(before.todayTodoList.map(t => t.taskId), ['a'], 'precondition: on today\'s caliber the row is Today')
  // Quiet midnight: no row write, only the store's todayTimestamp rolls to the new day.
  const after = viewsOf({ todoList: [row], recycleList: [], todayTimestamp: today0 + DAY })
  assert.deepEqual(after.todayTodoList, [], 'the row left Today after the midnight flip')
  assert.ok(after.recent.expiredUncompleted.some(t => t.taskId === 'a'), 'the un-done row is now overdue')
  // 2026-12-06: the Today (Lab) view was retired — the retired x-next group must not linger.
  assert.ok(!('todayXNext' in after) && !('todayXOpen' in after), 'the retired TodayX groups are gone from buildViews output')
})

test('buildViews normalizes a non-midnight todayTimestamp to its own day (setTodayTs caliber)', () => {
  const row = T({ taskId: 'a', dayStart: today0 })
  const v = viewsOf({ todoList: [row], recycleList: [], todayTimestamp: today0 + 3600000 })
  assert.deepEqual(v.todayTodoList.map(t => t.taskId), ['a'], 'a same-day non-midnight basis still buckets as Today')
})

test('computeViews day-tick commits setTodayTs and bumps the viewEpoch invalidation token', async () => {
  const todoState = { todoList: [], recycleList: [], todayTimestamp: today0, viewEpoch: 0, holidayList: [] }
  const applied = []
  const ctx = {
    commit (name, payload) {
      applied.push(name)
      // apply the REAL mutations, the way the store would — the observable effect is the state change
      if (name === 'setTodayTs') todo.mutations.setTodayTs(todoState, payload)
      if (name === 'bumpViewEpoch') todo.mutations.bumpViewEpoch(todoState)
    },
    dispatch () { return Promise.resolve() },
    state: { todo: todoState, recycleList: todoState.recycleList }
  }
  await todo.actions.computeViews.call({ state: { todo: todoState } }, ctx)
  assert.ok(applied.includes('setTodayTs'), 'the grouping basis (todayTimestamp) is refreshed')
  assert.ok(applied.includes('bumpViewEpoch'), 'the explicit invalidation token is bumped')
  assert.equal(todoState.viewEpoch, 1, 'viewEpoch moved from 0 (a later getter read re-derives)')
  assert.equal(todoState.todayTimestamp, midnightOf(Date.now()), 'todayTimestamp is normalized to local midnight')
})
