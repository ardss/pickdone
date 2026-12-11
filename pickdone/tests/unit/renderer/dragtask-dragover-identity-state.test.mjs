/**
 * Native-drag identity state (utils/dragTask.js): dragover events cannot read dataTransfer, so
 * drop targets (the Today time rail's hovered-hour ghost) read the module-level dragging-task
 * id that TodoItem sets on dragstart and clears on dragend.
 *
 * Pinned contract: stringified passthrough, falsy ids collapsing to '', overwrite semantics.
 *
 * Run: node --test tests/unit/renderer/dragtask-dragover-identity-state.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'

const { setDraggingTask, getDraggingTask } = await import('../../../renderer/js/utils/dragTask.js')

test('the module starts with no dragging task (empty string, drop targets read it on every dragover)', () => {
  assert.equal(getDraggingTask(), '')
})

test('setDraggingTask stringifies the id; falsy ids collapse to the empty state', () => {
  setDraggingTask(42)
  assert.equal(getDraggingTask(), '42', 'numeric taskId is read back as a string')
  setDraggingTask('t-abc')
  assert.equal(getDraggingTask(), 't-abc')
  setDraggingTask('')
  assert.equal(getDraggingTask(), '', 'dragend clears with an empty string')
  setDraggingTask(undefined)
  assert.equal(getDraggingTask(), '', 'undefined also collapses to ""')
  setDraggingTask(null)
  assert.equal(getDraggingTask(), '', 'null also collapses to ""')
})

test('a new dragstart overwrites the previous identity (no stale ghost name)', () => {
  setDraggingTask('task-a')
  setDraggingTask('task-b')
  assert.equal(getDraggingTask(), 'task-b')
  setDraggingTask(0)
  assert.equal(getDraggingTask(), '', 'a falsy id still clears, it is not stringified to "0"')
})
