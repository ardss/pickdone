/**
 * EditPanel restore flush, multi-task save failure reporting, and repeat-complete undo:
 *  1. restoreFromBin awaits flushSave() before taking the dirty marks: flushSave consumes the
 *     pending immediate save slot, so an edit made inside the debounce window survives a
 *     "restore from bin" (not merely a debounce-timer cancel).
 *  2. editSave.queueSave multi-task branch: onFail is lit when any entry failed and onDone fires
 *     ONLY when failedEntries is empty (a same-task dispatch failure goes to the outer catch:
 *     onFail without onDone; a healthy multi-task save fires onDone exactly once).
 *  3. Undoing completion of a repeat task removes the renewed next instance through
 *     removeRenewedInstance (the store's toggleComplete cleanup is mirrored); a non-repeat task's
 *     undo leaves the group cleanup untouched.
 * Run: node --test tests/unit/renderer/restore-flush-save-failure-and-repeat-undo.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const url = p => 'file://' + path.join(ROOT, p).replace(/\\/g, '/')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')
const tick = (ms = 30) => new Promise(r => setTimeout(r, ms))

function stubStorage () {
  const map = new Map()
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)) },
    removeItem: k => { map.delete(k) },
    key: i => [...map.keys()][i] ?? null,
    get length () { return map.size }
  }
}

test('flushSave consumes the pending immediate patch (the restoreFromBin contract)', async () => {
  const { createSaveQueue } = await import(url('renderer/js/utils/editSave.js?w20a=' + Math.random()))
  const dispatched = []
  const store = { dispatch: (op, { taskId, patch }) => { dispatched.push({ taskId, patch }); return Promise.resolve() } }
  const q = createSaveQueue(store, { getTaskId: () => 't1', debounceMs: 100 })
  q.boot()
  q.queueSave({ title: 'typed then restore clicked' }) // lands in the immediate slot, timer armed
  await q.flushSave() // what restoreFromBin now awaits before takeDirty
  assert.ok(dispatched.some(d => d.taskId === 't1' && d.patch.title === 'typed then restore clicked'),
    'the <350ms immediate edit is persisted by the flush instead of being dropped')
})

test('anchor: restoreFromBin awaits flushSave, not just clearTimer', () => {
  // structure-size ratchet: the impl moved verbatim to editpanel/binRestore.js; anchors follow the move
  const src = read('renderer/js/components/editpanel/binRestore.js')
  const m = src.match(/export async function restoreFromBin \(ctx\) \{[\s\S]*?\n}/)
  assert.ok(m, 'restoreFromBin block found')
  assert.ok(/await ctx\._save\.flushSave\(\)/.test(m[0]), 'restoreFromBin flushes (consuming the immediate slot) before takeDirty')
  assert.ok(!/this\._save\.clearTimer\(\)/.test(m[0]), 'the discard-only clearTimer is gone from restoreFromBin')
})

test('multi-task queueSave failure lights onFail and does NOT fire onDone', async () => {
  const { createSaveQueue } = await import(url('renderer/js/utils/editSave.js?w20b=' + Math.random()))
  // Task switches inside the debounce window → the per-entry multi-task branch; "a"'s dispatch fails
  let cur = 'a'
  const store = { dispatch: (op, { taskId }) => taskId === 'a' ? Promise.reject(new Error('db busy')) : Promise.resolve() }
  let done = 0; let fail = 0
  const q = createSaveQueue(store, { getTaskId: () => cur, debounceMs: 30, onDone: () => done++, onFail: () => fail++ })
  q.queueSave({ title: 'x' }) // enqueue-time task "a"
  cur = 'b'
  await tick(80)
  assert.equal(fail, 1, 'the failure banner fires')
  assert.equal(done, 0, 'onDone is suppressed in the same tick — no fake "saved"')
})

test('multi-task queueSave success still fires onDone exactly once', async () => {
  const { createSaveQueue } = await import(url('renderer/js/utils/editSave.js?w20c=' + Math.random()))
  const dispatched = []
  const store = { dispatch: (op, { taskId, patch }) => { dispatched.push({ taskId, patch }); return Promise.resolve() } }
  let cur = 'a'
  let done = 0; let fail = 0
  // Task switches inside the debounce window → the per-entry multi-task branch runs
  const q = createSaveQueue(store, { getTaskId: () => cur, debounceMs: 30, onDone: () => done++, onFail: () => fail++ })
  q.queueSave({ title: 'x' }) // enqueue-time task "a"
  cur = 'b'
  await tick(80)
  assert.equal(done, 1, 'the success path keeps its single onDone')
  assert.equal(fail, 0, 'no failure banner on success')
  assert.ok(dispatched.some(d => d.taskId === 'a' && d.patch.title === 'x'), 'the queued patch is dispatched to its enqueue-time task')
})

test('same-task dispatch failure goes to the outer catch: onFail without onDone', async () => {
  const { createSaveQueue } = await import(url('renderer/js/utils/editSave.js?w20d=' + Math.random()))
  const store = { dispatch: () => Promise.reject(new Error('db busy')) }
  let done = 0; let fail = 0
  const q = createSaveQueue(store, { getTaskId: () => 't1', debounceMs: 5, onDone: () => done++, onFail: () => fail++ })
  q.queueSave({ title: 'x' })
  await tick(60)
  assert.equal(fail, 1, 'failure surfaces via onFail')
  assert.equal(done, 0, 'a failed sameTask write never reports success')
})

test('undo of a completed repeat task removes the renewed next instance', async () => {
  globalThis.localStorage = stubStorage()
  globalThis.window.Vue = { h: (tag, x) => ({ tag, x }) }
  try {
    const { toggleCompleteWithUndo } = await import(url('renderer/js/utils/completeAction.js?w20=' + Math.random()))
    const cur = { taskId: 't1', taskContent: 'R', repeatId: 'r1', complete: true, dayStart: 20261030, subtasks: '[]' }
    const renewed = { taskId: 't2', taskContent: 'R', repeatId: 'r1', complete: false, dayStart: 20261106 }
    const store = {
      state: { todo: { todoList: [cur, renewed], recycleList: [] } },
      dispatch: () => Promise.resolve(),
      commit: (op, row) => { store.state.todo.todoList = store.state.todo.todoList.map(t => t.taskId === row.taskId ? row : t) }
    }
    const toasts = []
    const message = m => toasts.push(m)
    message.closeAll = () => {}
    toggleCompleteWithUndo({ store, message, todo: cur, announce: () => {} })
    // Extract the undo callback the same way showUndoToast receives it: the vnode child of the toast
    const toastArg = toasts[toasts.length - 1]
    const children = toastArg.message.x
    const undoVnode = children.find(c => c && c.tag === 'a')
    assert.ok(undoVnode, 'the toast carries the undo affordance')
    await undoVnode.x.onClick()
    const t2 = store.state.todo.todoList.find(t => t.taskId === 't2')
    assert.equal(t2.delete, true, 'the renewed "下一次" instance is soft-deleted by the undo (no ghost on the calendar)')
    assert.equal(t2.status, 'delete', 'the removal follows the deleteTodo row shape')
  } finally { delete globalThis.window.Vue }
})

test('undo of a non-repeat task does not touch the group cleanup', async () => {
  globalThis.localStorage = stubStorage()
  globalThis.window.Vue = { h: (tag, x) => ({ tag, x }) }
  try {
    const { toggleCompleteWithUndo } = await import(url('renderer/js/utils/completeAction.js?w20b=' + Math.random()))
    const cur = { taskId: 't1', taskContent: 'A', complete: true, subtasks: '[]' }
    const dispatched = []
    const store = {
      state: { todo: { todoList: [cur], recycleList: [] } },
      dispatch: (op, p) => { dispatched.push({ op, p }); return Promise.resolve() },
      commit: () => {}
    }
    const toasts = []
    const message = m => toasts.push(m)
    message.closeAll = () => {}
    toggleCompleteWithUndo({ store, message, todo: cur, announce: () => {} })
    const children = toasts[toasts.length - 1].message.x
    await children.find(c => c && c.tag === 'a').x.onClick()
    assert.ok(dispatched.some(d => d.op === 'todo/updateTodoFields' && d.p.patch.complete === true), 'the completion revert still lands (snapshot reverts to pre-toggle complete=true)')
    assert.ok(!dispatched.some(d => d.op === 'computeViews'), 'no repeat-group view recompute for a non-repeat task')
  } finally { delete globalThis.window.Vue }
})
