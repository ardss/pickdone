/**
 * Completion feedback is honest about a not-found write. updateTodoFields resolves a
 * durable-store miss with the structured { notFound: true } OBJECT (truthy, not a rejection), so
 * completeAction has to branch on it. Rules:
 *  - on a not-found resolution the success announce never fires and the shared failure toast
 *    appears, exactly like a rejected dispatch;
 *  - unlock feedback is suppressed on not-found (no advisory toast for a dead write);
 *  - a landed completion keeps its success announce.
 * Run: node --test tests/unit/renderer/complete-notfound-no-success-announce.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { toggleCompleteWithUndo } from '../../../renderer/js/utils/completeAction.js'

// showUndoToast builds its link through window.Vue.h (same stub the d23 completeAction tests use)
globalThis.window.Vue = { h: (tag, props) => ({ tag, props }) }

function makeStore (resolved) {
  return {
    state: { todo: { todoList: [{ taskId: 't1', taskContent: 'A', complete: false }], recycleList: [] } },
    dispatch: () => Promise.resolve(resolved)
  }
}

function makeMessage () {
  const toasts = []
  const message = m => toasts.push(m)
  message.closeAll = () => {}
  return { message, toasts }
}

test('a not-found completion resolves silently honest: no success announce, failure toast shown', async () => {
  const { message, toasts } = makeMessage()
  const announced = []
  const store = makeStore({ notFound: true, taskId: 't1' })
  const p = toggleCompleteWithUndo({ store, message, todo: { taskId: 't1', taskContent: 'A' }, announce: m => announced.push(m) })
  await p
  assert.equal(announced.length, 0, 'no "已完成" announce for a write that never landed')
  const err = toasts.find(t => t && t.type === 'error')
  assert.ok(err, 'the failure toast is shown instead')
})

test('a landed completion keeps its success announce', async () => {
  const { message, toasts } = makeMessage()
  const announced = []
  const store = makeStore({ taskId: 't1', taskContent: 'A', complete: true })
  const p = toggleCompleteWithUndo({ store, message, todo: { taskId: 't1', taskContent: 'A' }, announce: m => announced.push(m) })
  await p
  assert.equal(announced.length, 1, 'the success announce fires when the write lands')
  assert.ok(announced[0].includes('A'))
  assert.ok(!toasts.some(t => t && t.type === 'error'), 'no failure toast on success')
})

test('unlock feedback is suppressed on not-found (no advisory toast for a dead write)', async () => {
  const { message, toasts } = makeMessage()
  const store = makeStore({ notFound: true, taskId: 't1', _unlocked: ['B'] })
  const p = toggleCompleteWithUndo({ store, message, todo: { taskId: 't1', taskContent: 'A' } })
  await p
  assert.ok(!toasts.some(t => t && t.type === 'success' && /B/.test(t.message)), 'no unlock success toast')
  assert.ok(toasts.some(t => t && t.type === 'error'), 'the failure toast still surfaces')
})
