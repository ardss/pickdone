/**
 * The context menu's postpone/move-to-today is the single production day-move path
 * (utils/taskMenu.js buildTaskMenu). TodoItem's old inline moveDay was a dead duplicate of it
 * and has been removed — these tests pin the REAL path's behavior:
 *   - postpone lands on max(today+1, base+1) and a 14:30 schedule keeps 14:30
 *     (crossDayMovePatch single source, same as the drag path);
 *   - a no-time task is re-anchored as an all-day marker on the target day;
 *   - completed rows offer no day-move items.
 *
 * Run: node --test tests/unit/renderer/taskmenu-postpone-day-move.test.mjs
 */
import '../../support/shims.mjs'
import { test, afterEach } from 'vitest'
import assert from 'node:assert/strict'
import { buildTaskMenu } from '../../../renderer/js/utils/taskMenu.js'
import { today0 } from '../../../renderer/js/utils/todayBounds.js'
import { trackPendingTimers } from '../../support/timers.mjs'

const timers = trackPendingTimers() // moveWithUndo's 5s undo toast arms a real timer
afterEach(() => timers.clearAll())

const dayjs = (await import('dayjs')).default
const todayMid = today0()
const atHour = (day, h) => +dayjs(day).startOf('day').add(h, 'hour')

function vmWith (task) {
  const dispatches = []
  const vm = {
    $t: k => k,
    $store: {
      state: { todo: { todoList: [task] } },
      dispatch: async (type, payload) => { dispatches.push({ type, payload }) },
      commit: () => {}
    }
  }
  return { vm, dispatches }
}

const postponeItem = vm => buildTaskMenu(vm, vm.$store.state.todo.todoList[0]).find(i => i.label === 'statsE.TodoItem.postponeToTomorrow')
const moveToTodayItem = vm => buildTaskMenu(vm, vm.$store.state.todo.todoList[0]).find(i => i.label === 'statsE.TodoItem.moveToToday')

/** vm whose moveWithUndo actually renders the undo toast (window.Vue.h stub + a message fn that
 *  captures the toast options), so the revert patch is reachable through the real undo click. */
function vmWithUndo (task) {
  const dispatches = []
  let toastOpts = null
  const prevVue = globalThis.window.Vue
  // Vue's h(tag, propsOrChildren, children): a 2-arg call means the second arg is the children
  globalThis.window.Vue = { h: (tag, propsOrChildren, children) => (
    children === undefined ? { tag, props: null, children: propsOrChildren } : { tag, props: propsOrChildren, children }
  ) }
  const vm = {
    $t: k => k,
    $message: opts => { toastOpts = opts; return { close () {} } },
    $store: {
      state: { todo: { todoList: [task] } },
      dispatch: async (type, payload) => { dispatches.push({ type, payload }) },
      commit: () => {}
    }
  }
  return {
    vm,
    dispatches,
    // the toast children are [label, undo-link vnode]; the undo link's onClick is the revert
    undoClick: () => { if (!toastOpts) throw new Error('no undo toast was rendered'); toastOpts.message.children[1].props.onClick() },
    restoreVue: () => { globalThis.window.Vue = prevVue }
  }
}

test('postpone moves a 14:30 task to tomorrow 14:30 (wall clock kept, crossDayMovePatch source)', async () => {
  const task = { taskId: 't1', complete: false, dayStart: todayMid, todoTime: atHour(todayMid, 14) + 1800e3 }
  const { vm, dispatches } = vmWith(task)
  const item = postponeItem(vm)
  assert.ok(item, 'postpone item present for an incomplete task')
  await item.fn()
  assert.equal(dispatches.length, 1)
  assert.equal(dispatches[0].type, 'todo/updateTodoFields')
  const patch = dispatches[0].payload.patch
  assert.equal(patch.dayStart, +dayjs(todayMid).add(1, 'day').startOf('day'), 'target day is tomorrow')
  assert.equal(patch.todoTime, atHour(+dayjs(todayMid).add(1, 'day').startOf('day'), 14) + 1800e3, '14:30 survives the move')
})

test('postpone of a past no-time task re-anchors it as an all-day marker on its next day', async () => {
  const yesterday = +dayjs(todayMid).subtract(1, 'day').startOf('day')
  const task = { taskId: 't2', complete: false, dayStart: yesterday, todoTime: 0 }
  const { vm, dispatches } = vmWith(task)
  const item = postponeItem(vm)
  await item.fn()
  const patch = dispatches[0].payload.patch
  // base is yesterday+1 = today, but postpone is at least tomorrow
  assert.equal(patch.dayStart, +dayjs(todayMid).add(1, 'day').startOf('day'))
  assert.equal(patch.todoTime, patch.dayStart, 'no-time task keeps the all-day marker shape')
})

test('a completed task offers no postpone/move-to-today items', () => {
  const task = { taskId: 't3', complete: true, dayStart: todayMid, todoTime: todayMid }
  const { vm } = vmWith(task)
  const labels = buildTaskMenu(vm, task).map(i => i.label)
  assert.ok(!labels.includes('statsE.TodoItem.postponeToTomorrow'), 'no postpone for completed rows')
  assert.ok(!labels.includes('statsE.TodoItem.moveToToday'), 'no move-to-today for completed rows')
})

test('move-to-today pulls a future 09:00 task back to today 09:00 (offset 0 target is today, not max(today, base))', async () => {
  const future = +dayjs(todayMid).add(3, 'day').startOf('day')
  const task = { taskId: 't4', complete: false, dayStart: future, todoTime: atHour(future, 9) }
  const { vm, dispatches } = vmWith(task)
  const item = moveToTodayItem(vm)
  assert.ok(item, 'move-to-today item present for an incomplete task')
  await item.fn()
  assert.equal(dispatches.length, 1)
  assert.equal(dispatches[0].type, 'todo/updateTodoFields')
  const patch = dispatches[0].payload.patch
  assert.equal(patch.dayStart, todayMid, 'the target day is today')
  assert.equal(patch.todoTime, atHour(todayMid, 9), 'the 09:00 wall-clock schedule survives the pull-back')
  assert.equal(patch.status, 'update')
})

test('the undo link of a postpone dispatches the revert patch (original dayStart + todoTime)', async () => {
  const task = { taskId: 't5', complete: false, dayStart: todayMid, todoTime: atHour(todayMid, 14) + 1800e3 }
  const x = vmWithUndo(task)
  try {
    const item = postponeItem(x.vm)
    await item.fn()
    assert.equal(x.dispatches.length, 1, 'the apply patch was dispatched once')
    x.undoClick()
    await new Promise(r => setTimeout(r, 0)) // the undo dispatch is async
    assert.equal(x.dispatches.length, 2, 'the undo click dispatched the revert')
    const revert = x.dispatches[1].payload
    assert.equal(revert.taskId, 't5')
    assert.equal(revert.patch.dayStart, todayMid, 'the revert restores the original dayStart')
    assert.equal(revert.patch.todoTime, atHour(todayMid, 14) + 1800e3, 'the revert restores the original todoTime')
    assert.equal(revert.patch.status, 'update')
  } finally {
    x.restoreVue()
  }
})
