/**
 * Pins the guard against the legacy 'null' repeatId sentinel: a plain task carrying repeatId 'null'
 * is not a repeat task. DepView.quickDelete and EditPanel.isRepeat both route through
 * utils/confirm.js isRepeatTask, the single judgment source.
 * - isRepeatTask: 'null', null, '' and a missing repeatId are not repeats; a real repeatId is.
 * - DepView.quickDelete sends sentinel tasks to plain delete and real repeats to the delete modal
 *   (a sentinel batch query would otherwise delete every other sentinel task).
 * - EditPanel.isRepeat uses the shared predicate (repeat-chip / repeat rules do not misfire).
 * Run: node --test tests/unit/components/repeat-sentinel-delete-guard.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isRepeatTask } from '../../../renderer/js/utils/confirm.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

function extractBlock (src, anchor) {
  const open = src.indexOf('{', src.indexOf(anchor))
  assert.ok(open > -1, 'anchor found: ' + anchor)
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(open + 1, i) }
  }
  assert.ok(false, 'block closed: ' + anchor)
}

test('isRepeatTask predicate: legacy null sentinel is not a repeat', () => {
  assert.equal(isRepeatTask({ repeatId: 'null' }), false, "legacy 'null' sentinel is a plain task")
  assert.equal(isRepeatTask({ repeatId: null }), false)
  assert.equal(isRepeatTask({ repeatId: '' }), false)
  assert.equal(isRepeatTask({}), false)
  assert.equal(isRepeatTask(null), false)
  assert.equal(isRepeatTask({ repeatId: 'r1' }), true, 'a real repeatId is a repeat')
})

test('DepView.quickDelete routes sentinel tasks to plain delete, real repeats to the modal', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/js/components/DepView.vue'), 'utf8')
  const body = extractBlock(src, 'quickDelete (t)')
  const fn = new Function('isRepeatTask', 'deleteWithUndo',
    'return function quickDelete (t) {' + body + '}')
  const calls = { modal: [], plain: [] }
  const store = { commit (type, id) { calls.modal.push([type, id]) } }
  const fakeThis = {
    $store: store,
    rawOf: (t) => t.raw
  }
  const deleteWithUndo = (ctx, st, todo) => { calls.plain.push(todo.taskId) }

  // plain task wearing the legacy 'null' sentinel: plain delete, NOT the repeat modal
  fn(isRepeatTask, deleteWithUndo).call(fakeThis, { raw: { taskId: 't1', repeatId: 'null' } })
  assert.deepEqual(calls.modal, [], "'null' sentinel must not open RepeatDeleteModal")
  assert.deepEqual(calls.plain, ['t1'], "'null' sentinel goes through deleteWithUndo")

  // real repeating instance: RepeatDeleteModal route
  fn(isRepeatTask, deleteWithUndo).call(fakeThis, { raw: { taskId: 't2', repeatId: 'r1' } })
  assert.deepEqual(calls.modal, [['ui/askRepeatDelete', 't2']], 'real repeatId opens the repeat-delete modal')
})

test('EditPanel.isRepeat uses the shared predicate (sentinel is not a repeat)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/js/components/EditPanel.vue'), 'utf8')
  const body = extractBlock(src, 'isRepeat ()')
  const fn = new Function('isRepeatTask', 'return function isRepeat () {' + body + '}')
  assert.equal(fn(isRepeatTask).call({ e: { repeatId: 'null' } }), false, "'null' sentinel task is not a repeat in the edit panel")
  assert.equal(fn(isRepeatTask).call({ e: { repeatId: 'r9' } }), true)
  assert.equal(fn(isRepeatTask).call({ e: null }), false)
})
