/**
 * [W92 F2] deleteWithUndo honesty on a structured not-found: todo/deleteTodo RESOLVES with the
 * structured { notFound: true, taskId } object (truthy) when the task is already gone (a peer or
 * the CLI removed it first). The old unconditional .then success path showed a fake "deleted"
 * toast with an undo link whose click could only warn "restore failed".
 * Observable behavior: on a not-found resolution NO success undo toast fires and the call reports
 * false (like the not-deleted paths); on a real deletion the toast still fires and it reports true.
 * Run: node --test tests/unit/renderer/delete-notfound-no-undo-toast.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deleteWithUndo } from '../../../renderer/js/utils/confirm.js'

// showUndoToast builds its link through window.Vue.h (same stub shape as the completeAction tests)
globalThis.window.Vue = { h: (tag, props) => ({ tag, props }) }

function makeVm () {
  const successToasts = []
  const warnings = []
  const message = opts => {
    if (opts && opts.type === 'success') successToasts.push(opts)
    else if (opts && opts.type === 'warning') warnings.push(opts)
    return { close () {}, $el: null }
  }
  message.closeAll = () => {}
  return { vm: { $message: message }, successToasts, warnings }
}

function makeStore (resolved, dispatched = []) {
  return {
    state: { todo: { todoList: [], recycleList: [] } },
    dispatch (action, payload) { dispatched.push([action, payload]); return Promise.resolve(resolved) }
  }
}

test('an already-gone task (notFound resolution) shows no success undo toast and reports false', async () => {
  const { vm, successToasts } = makeVm()
  const store = makeStore({ notFound: true, taskId: 'gone_1' })
  const res = await deleteWithUndo(vm, store, { taskId: 'gone_1', taskContent: 'ghost' })
  assert.equal(res, false, 'the not-found delete reports false (not deleted)')
  assert.equal(successToasts.length, 0, 'no fake "deleted" undo toast for a write that never landed')
})

test('a landed delete keeps its success undo toast and reports true (unchanged behavior)', async () => {
  const { vm, successToasts } = makeVm()
  const store = makeStore({ taskId: 't1', taskContent: 'real', delete: true })
  const res = await deleteWithUndo(vm, store, { taskId: 't1', taskContent: 'real' })
  assert.equal(res, true, 'the landed delete reports true')
  assert.equal(successToasts.length, 1, 'the success undo toast still fires when the delete lands')
})
