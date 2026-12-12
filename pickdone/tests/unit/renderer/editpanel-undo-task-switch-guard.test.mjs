/**
 * Undo-task-switch guards — behavior tests driving the REAL module code.
 *
 * The undo closures of delSubWithUndo (subtaskOps) and removeTagWithUndo (tags) fire up to 5s
 * after the removal. If the EditPanel hydrates ANOTHER task inside that window, an unguarded undo
 * would splice/write the old task's payload into the new task's list/title and persist it —
 * cross-task corruption. Rule: the undo refuses when the panel now shows another task or no task
 * at all; a same-task undo still restores in place. These tests simulate the hydrate switch and
 * assert the refusal.
 *
 * The undo closure is captured the way a user would reach it: through the real undo toast's
 * link vnode (window.Vue.h is stubbed to hand back props, so the stubbed $message receives
 * the message vnode tree — the undo link's onClick is what EP renders as the undo link).
 *
 * Run: node --test tests/unit/renderer/editpanel-undo-task-switch-guard.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'

const OPS = await import('../../../renderer/js/components/editpanel/subtaskOps.js')
const TAGS = await import('../../../renderer/js/components/edit-panel/tags.js')
const CONFIRM = await import('../../../renderer/js/utils/confirm.js')

// VNode-capturing h: keep tag/props/children so the stubbed $message can dig out the undo link.
if (!globalThis.window.Vue) globalThis.window.Vue = {}
globalThis.window.Vue.h = (tag, propsOrChildren, children) => (
  Array.isArray(propsOrChildren) ? { tag, props: null, children: propsOrChildren } : { tag, props: propsOrChildren, children }
)

/** Find the first onClick handler in a (nested) vnode tree — the undo link the user clicks. */
function findUndoOnClick (node) {
  if (!node) return null
  if (node.props && node.props.onClick) return node.props.onClick
  if (Array.isArray(node.children)) {
    for (const c of node.children) {
      const found = findUndoOnClick(c)
      if (found) return found
    }
  }
  return null
}

/** $message stub that closes the toast immediately (no 5s timer left pending) and records
 *  the undo-link click handler + warning toasts. */
function messageStub (record) {
  const fn = (opts) => {
    const undo = opts && findUndoOnClick(opts.message)
    if (undo) record.undo = undo
    if (opts && opts.onClose) opts.onClose()
    return { close () {} }
  }
  fn.warning = (m) => { record.warnings.push(m) }
  const bound = fn.bind(null)
  bound.warning = fn.warning
  return bound
}

function makeCtx (taskId, { e = {}, ...vmExtra } = {}) {
  const record = { warnings: [], undo: null }
  return {
    record,
    ctx: {
      e: { taskId, ...e },
      $message: messageStub(record),
      $t: k => k,
      ...vmExtra
    }
  }
}

test('subtask undo: after the panel hydrates another task, undo refuses and B list stays intact', () => {
  const { ctx: vm, record } = makeCtx('tA', {
    subList: [{ _key: 'k1', text: 'A-step' }],
    markDirty () {},
    queueSave () { record.saved = (record.saved || 0) + 1 }
  })
  const subA = vm.subList[0]
  OPS.delSubWithUndo(vm, subA, CONFIRM.removeWithUndo)
  assert.equal(vm.subList.length, 0, 'removal lands on the owner task')
  assert.equal(typeof record.undo, 'function', 'sanity: undo link reachable through the toast')

  // hydrate switches the panel to task B (fresh subList, fresh e.taskId)
  vm.e = { taskId: 'tB' }
  const subB = { _key: 'k2', text: 'B-step' }
  vm.subList = [subB]

  record.undo() // user clicks undo after the switch
  assert.equal(vm.subList.length, 1, 'no subtask spliced into B list')
  assert.equal(vm.subList[0], subB, "B's own row is untouched")
  assert.equal(record.saved, 1, 'only the removal persisted; the refused undo adds no save')
  assert.deepEqual(record.warnings, ['statsJ.EditPanel.undoStaleTaskMsg'], 'user is told why undo was skipped')
})

test('subtask undo: same-task undo still restores in place and saves', () => {
  const { ctx: vm, record } = makeCtx('tA', {
    subList: [{ _key: 'k1', text: 'step' }],
    markDirty () {},
    queueSave () { record.saved = (record.saved || 0) + 1 }
  })
  const sub = vm.subList[0]
  OPS.delSubWithUndo(vm, sub, CONFIRM.removeWithUndo)
  record.undo()
  assert.deepEqual(vm.subList, [sub], 'same-task undo restores the row')
  assert.equal(record.saved, 2, 'same-task remove + undo both persist')
  assert.deepEqual(record.warnings, [], 'no warning on the happy path')
})

test('subtask undo: no current task (panel closed) also refuses instead of misplacing the row', () => {
  const { ctx: vm, record } = makeCtx('tA', {
    subList: [{ _key: 'k1', text: 'A-step' }],
    markDirty () {},
    queueSave () { record.saved = (record.saved || 0) + 1 }
  })
  const sub = vm.subList[0]
  OPS.delSubWithUndo(vm, sub, CONFIRM.removeWithUndo)
  vm.e = null // panel dehydrated (closed) before the undo click
  vm.subList = []
  record.undo()
  assert.equal(vm.subList.length, 0, 'nothing restored into a detached list')
  assert.equal(record.saved, 1, 'only the removal persisted; the refused undo adds no save')
})

test('tag undo: after the panel hydrates another task, undo refuses and B title stays intact', () => {
  const patches = []
  const { ctx, record } = makeCtx('tA', {
    e: { title: 'plan #work' },
    fieldPatch: (f, v) => { ctx.e.title = v; patches.push([f, v]) }
  })
  TAGS.removeTagWithUndo(ctx, 'work')
  assert.equal(ctx.e.title, 'plan', 'tag removed from A title')
  assert.equal(patches.length, 1, 'fieldPatch persisted the removal')

  // hydrate switches the panel to task B
  ctx.e = { taskId: 'tB', title: 'B title' }
  record.warnings.length = 0

  record.undo() // user clicks undo after the switch
  assert.equal(ctx.e.title, 'B title', "no '#work' written into B's title")
  assert.equal(patches.length, 1, 'no extra fieldPatch from the refused undo')
  assert.deepEqual(record.warnings, ['statsJ.EditPanel.undoStaleTaskMsg'], 'user is told why undo was skipped')
})

test('tag undo: same-task undo re-inserts the tag at its original offset', () => {
  const { ctx, record } = makeCtx('tA', {
    e: { title: 'plan #work done' },
    fieldPatch: (f, v) => { ctx.e.title = v }
  })
  TAGS.removeTagWithUndo(ctx, 'work')
  assert.equal(ctx.e.title, 'plan done')
  record.undo()
  assert.equal(ctx.e.title, 'plan #work done', 'same-task undo restores the tag at the original offset')
  assert.deepEqual(record.warnings, [], 'no warning on the happy path')
})
