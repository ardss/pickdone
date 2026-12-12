/**
 * buildTaskMenu's per-item action fns and the generic taskContextMenu handler — each menu row
 * must wire to the exact store channel it claims:
 *   - edit → ui/openEdit with the RAW store row (not the possibly stale menu argument)
 *   - complete → toggleCompleteWithUndo: todo/toggleComplete dispatch + announce after resolve
 *   - tomato → tomato/attach toggles the focus attachment (attach id / null)
 *   - winbind (caps.winbind only, only for tasks WITH bindings) → winbind/activate + winbind/unbind
 *   - del → deleteWithUndo: todo/deleteTodo + undo toast; a repeating row diverts to the
 *     repeat-scope confirmation instead; a not-found resolution shows no fake success toast
 *   - taskContextMenu → e.preventDefault + ui/openMenu with the built items (empty menu = no open)
 * Run: node --test tests/unit/renderer/taskmenu-inline-item-actions.test.mjs
 */
import '../../support/shims.mjs'
import { test, afterEach } from 'vitest'
import assert from 'node:assert/strict'
import { buildTaskMenu, taskContextMenu } from '../../../renderer/js/utils/taskMenu.js'
import { trackPendingTimers } from '../../support/timers.mjs'

const timers = trackPendingTimers() // complete/delete undo toasts arm real 5s timers
afterEach(() => timers.clearAll())

// undoToast.js reads window.Vue.h; Vue's h(tag, propsOrChildren, children)
globalThis.window.Vue = { h: (tag, propsOrChildren, children) => (
  children === undefined ? { tag, props: null, children: propsOrChildren } : { tag, props: propsOrChildren, children }
) }

/** message stub that captures the toast options so undo links stay reachable */
function messageStub () {
  let last = null
  const fn = opts => { last = opts; return { close () {} } }
  fn.last = () => last
  fn.undoClick = () => { if (!last) throw new Error('no toast rendered'); last.message.children[1].props.onClick() }
  return fn
}

function makeVm (task, over = {}) {
  const commits = []; const dispatches = []
  const vm = {
    $t: k => k,
    $message: messageStub(),
    $store: {
      state: {
        todo: { todoList: [task], recycleList: over.recycleList || [] },
        tomato: over.tomato || { attachTodo: null, tomatoRecordList: [] },
        winbind: over.winbind || null
      },
      commit: (type, payload) => commits.push({ type, payload }),
      dispatch: async (type, payload) => (over.dispatchImpl ? over.dispatchImpl(type, payload) : true)
    },
    $announce: m => (over.announced || (over.announced = [])).push(m),
    ...over
  }
  vm._commits = commits
  vm._dispatches = dispatches
  return vm
}

const RAW = { taskId: 't1', taskContent: 'fresh row', complete: false }
const STALE = { taskId: 't1', taskContent: 'stale menu copy', complete: false }

/* ---------- edit item ---------- */

test('edit item opens the editor with the RAW store row, not the menu argument', () => {
  const vm = makeVm(RAW)
  const edit = buildTaskMenu(vm, STALE).find(i => i.icon === 'edit')
  assert.ok(edit, 'edit item present by default caps')
  edit.fn()
  assert.deepEqual(vm._commits, [{ type: 'ui/openEdit', payload: RAW }], 'ui/openEdit receives the live store row object')
})

/* ---------- complete item ---------- */

test('complete item toggles through todo/toggleComplete and announces only after the dispatch resolves', async () => {
  const announced = []
  const vm = makeVm(RAW, { announced })
  vm.$store.dispatch = async (type, payload) => { vm._dispatches.push({ type, payload }); return { ok: true } }
  const check = buildTaskMenu(vm, STALE).find(i => i.icon === 'check')
  assert.equal(check.label, 'statsJ.TodoItem.markDone', 'an incomplete row offers mark-done')
  check.fn()
  assert.deepEqual(vm._dispatches, [{ type: 'todo/toggleComplete', payload: RAW }], 'the dispatch carries the raw row')
  assert.deepEqual(announced, [], 'no announce before the write resolves (d23 P2 honesty)')
  await new Promise(r => setTimeout(r, 0))
  assert.equal(announced.length, 1, 'exactly one completion announce after resolve')
  assert.ok(String(announced[0]).includes('fresh row'), 'the announce names the task content')
})

test('complete item label flips to mark-incomplete for a completed row', () => {
  const done = { ...RAW, complete: true }
  const vm = makeVm(done)
  const check = buildTaskMenu(vm, done).find(i => i.icon === 'check')
  assert.equal(check.label, 'statsE.TodoItem.markIncomplete')
})

/* ---------- tomato attach item ---------- */

test('tomato item attaches this task when another one (or nothing) is attached', async () => {
  const vm = makeVm(RAW, { tomato: { attachTodo: { taskId: 't2' }, tomatoRecordList: [] } })
  vm.$store.dispatch = async (type, payload) => { vm._dispatches.push({ type, payload }) }
  const item = buildTaskMenu(vm, RAW).find(i => i.icon === 'timer')
  assert.ok(item, 'timer item present for an incomplete task')
  item.fn()
  assert.deepEqual(vm._dispatches, [{ type: 'tomato/attach', payload: 't1' }], 'the menu attaches its own task id')
})

test('tomato item detaches when THIS task is the attached one', async () => {
  const vm = makeVm(RAW, { tomato: { attachTodo: { taskId: 't1' }, tomatoRecordList: [] } })
  vm.$store.dispatch = async (type, payload) => { vm._dispatches.push({ type, payload }) }
  buildTaskMenu(vm, RAW).find(i => i.icon === 'timer').fn()
  assert.deepEqual(vm._dispatches, [{ type: 'tomato/attach', payload: null }], 'clicking again detaches (null payload)')
})

/* ---------- winbind rows (caps.winbind opt-in) ---------- */

test('winbind rows appear only for tasks with bindings, and dispatch activate/unbind', async () => {
  const task = { taskId: 'tid_w1', complete: false }
  const vm = makeVm(task, { winbind: { bindings: { tid_w1: [{}, {}, {}] } }, $t: (k, params) => (params && params.n != null ? k + ':' + params.n : k) })
  vm.$store.dispatch = async (type, payload) => { vm._dispatches.push({ type, payload }) }
  const items = buildTaskMenu(vm, task, { winbind: true })
  const activate = items.find(i => i.icon === 'locate')
  const unbind = items.find(i => i.icon === 'x')
  assert.ok(activate && unbind, 'both workspace rows present for a bound task')
  assert.ok(String(activate.label).includes('3'), 'the activate label names the window count')
  activate.fn()
  unbind.fn()
  assert.deepEqual(vm._dispatches, [
    { type: 'winbind/activate', payload: { taskId: 'tid_w1' } },
    { type: 'winbind/unbind', payload: { taskId: 'tid_w1' } }
  ])
})

test('no winbind rows for an unbound task even with the cap on', () => {
  const task = { taskId: 'tid_w2', complete: false }
  const vm = makeVm(task, { winbind: { bindings: {} } })
  const items = buildTaskMenu(vm, task, { winbind: true })
  assert.ok(!items.some(i => i.icon === 'locate' || i.icon === 'x'), 'no workspace rows without a binding')
})

/* ---------- del item ---------- */

test('del item routes a plain task through todo/deleteTodo and renders the undo toast', async () => {
  const vm = makeVm(RAW)
  vm.$store.dispatch = async (type, payload) => { vm._dispatches.push({ type, payload }); return true }
  const del = buildTaskMenu(vm, STALE).find(i => i.icon === 'trash')
  assert.equal(del.danger, true, 'the trash row is marked danger')
  const r = await del.fn()
  assert.equal(r, true, 'deleteWithUndo resolves true after a real delete')
  assert.deepEqual(vm._dispatches, [{ type: 'todo/deleteTodo', payload: RAW }])
  assert.ok(vm.$message.last(), 'the undo toast was rendered')
})

test('del item diverts a repeating task to the repeat-scope confirmation (no delete dispatch)', async () => {
  const repeat = { ...RAW, repeatId: 'rpt_1' }
  const vm = makeVm(repeat)
  const del = buildTaskMenu(vm, repeat).find(i => i.icon === 'trash')
  const r = await del.fn()
  assert.equal(r, false, 'diverted to the modal: nothing deleted')
  assert.deepEqual(vm._commits, [{ type: 'ui/askRepeatDelete', payload: 't1' }], 'the scope modal is asked instead')
  assert.deepEqual(vm._dispatches, [], 'no delete dispatch bypassed the modal')
})

test('del item on an already-gone task resolves false with NO success toast', async () => {
  const vm = makeVm(RAW)
  vm.$store.dispatch = async (type, payload) => { vm._dispatches.push({ type, payload }); return { notFound: true, taskId: 't1' } }
  const r = await buildTaskMenu(vm, RAW).find(i => i.icon === 'trash').fn()
  assert.equal(r, false, 'the W92 F2 not-found contract: resolves false')
  assert.equal(vm.$message.last(), null, 'no "deleted" toast for a row that is not in the bin')
})

/* ---------- taskContextMenu ---------- */

test('taskContextMenu prevents the native menu and opens ui/openMenu offset by 2px', () => {
  let prevented = 0
  const vm = makeVm(RAW)
  const e = { preventDefault: () => prevented++, clientX: 11, clientY: 22 }
  taskContextMenu(vm, RAW, e)
  assert.equal(prevented, 1, 'the browser context menu is suppressed')
  const open = vm._commits.find(c => c.type === 'ui/openMenu')
  assert.ok(open, 'the built menu was opened')
  assert.equal(open.payload.x, 13, 'x = clientX + 2')
  assert.equal(open.payload.y, 24, 'y = clientY + 2')
  assert.ok(Array.isArray(open.payload.items) && open.payload.items.length > 0, 'real items inside')
  assert.ok(open.payload.items.some(i => i.icon === 'edit'), 'the item set is the builtTaskMenu one')
})

test('taskContextMenu with an empty menu (deleted row, no recycle cap) opens nothing', () => {
  const vm = makeVm(RAW)
  const gone = { ...RAW, delete: true }
  taskContextMenu(vm, gone, { preventDefault: () => {}, clientX: 0, clientY: 0 })
  assert.deepEqual(vm._commits.filter(c => c.type === 'ui/openMenu'), [], 'a soft-deleted row outside the recycle view builds no menu')
})
