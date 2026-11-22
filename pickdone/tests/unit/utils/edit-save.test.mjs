/**
 * Domain: renderer/js/utils/editSave.js — the EditPanel save queue.
 *
 * Merged from the former `d7-utils-fixes.test.mjs` (editSave half) and
 * `w27-editsave-partial-batch-failure.test.mjs` (w27 P2 2026-11-01).
 *
 * Contracts locked here:
 *  - the debounce callback aligns with flushSave: a queued patch commits to its enqueue-time
 *    task even when the current taskId changed or went null mid-debounce, and dirty fields
 *    drained after a task switch go to the CURRENT task (no cross-task contamination);
 *  - partial batch failure must NOT replay already-persisted entries: on failure only the
 *    unsuccessful remainder is requeued, and drained dirty keys are re-flagged only when the
 *    dirty dispatch itself never landed (a replayed stale value is an LWW overwrite of newer
 *    edits made in another window);
 *  - a fully-successful batch performs no restore/requeue.
 * Run: node --test tests/unit/utils/edit-save.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSaveQueue } from '../../../renderer/js/utils/editSave.js'

/** Store stub: fails dispatches for the given taskIds (every time), records every write. */
function makeStore (failTaskIds) {
  const writes = []
  const store = {
    async dispatch (type, payload) {
      if (type !== 'todo/updateTodoFields') return null
      writes.push(payload)
      if (failTaskIds.has(payload.taskId)) throw new Error('write failed: ' + payload.taskId)
      return payload
    }
  }
  return { writes, store }
}

/** Lazy dirty-field collector, mirroring EditPanel's dirtyPatchFor. */
const dirtyPatchFor = k => ({ [k]: 'dirty-' + k })
const flush = (ms = 450) => new Promise(r => setTimeout(r, ms))

// ------------- enqueue-time task alignment (former d7-utils-fixes half) ---------------

test('debounce callback commits the queued patch to its enqueue-time task; switched dirty fields go to the current task', async () => {
  const calls = []
  const store = { async dispatch (type, payload) { calls.push(payload) } }
  let current = 'a'
  const q = createSaveQueue(store, {
    getTaskId: () => current,
    debounceMs: 5,
    dirtyPatchFor: k => ({ subtasks: { subtasks: '["x"]' } }[k])
  })
  q.boot()
  q.queueSave({ title: 'A' }) // enqueued while task 'a' is open
  current = 'b' // task switched inside the debounce window
  q.markDirty('subtasks')
  await new Promise(r => setTimeout(r, 30))
  assert.deepEqual(calls, [
    { taskId: 'a', patch: { title: 'A' } }, // queued patch -> its enqueue-time task only
    { taskId: 'b', patch: { subtasks: '["x"]' } } // dirty fields -> the CURRENT task
  ], 'no cross-task contamination, queued patch never dropped')
})

test('queued patch survives the current taskId going null mid-debounce', async () => {
  const calls = []
  const store = { async dispatch (type, payload) { calls.push(payload) } }
  let current = 'a'
  const q = createSaveQueue(store, { getTaskId: () => current, debounceMs: 5, dirtyPatchFor: () => ({}) })
  q.boot()
  q.queueSave({ title: 'A' })
  current = null // panel closed before the debounce fired
  await new Promise(r => setTimeout(r, 30))
  assert.deepEqual(calls, [{ taskId: 'a', patch: { title: 'A' } }], 'queued patch still commits to its enqueue-time task')
})

// ------------- partial batch failure (former w27-editsave half) -----------------------

test('succeeded entries are never replayed after a batch failure (no stale LWW write)', async () => {
  let current = 'A'
  const { writes, store } = makeStore(new Set(['cur']))
  const q = createSaveQueue(store, { getTaskId: () => current, dirtyPatchFor, onFail: () => {} })
  q.boot()
  // One debounce batch, three enqueue-time tasks: A and B persist, then the dirty-field
  // dispatch for the CURRENT task ('cur') throws into the outer catch.
  current = 'A'
  q.queueSave({ title: 'A-title' })
  current = 'B'
  q.queueSave({ title: 'B-title' })
  current = 'cur'
  q.markDirty('desc')
  q.queueSave({}) // restarts the timer; all three entries share one callback batch
  await flush()
  assert.ok(writes.some(w => w.taskId === 'A' && w.patch.title === 'A-title'), 'A landed in batch 1')
  assert.ok(writes.some(w => w.taskId === 'B' && w.patch.title === 'B-title'), 'B landed in batch 1')

  // The requeued retry (any later queueSave flushes the pending slots): task A's slot must hold
  // ONLY fresh patches. Pre-fix the outer catch requeued ALL entries, so A's stale
  // { title: 'A-title' } was replayed and would LWW-overwrite another window's newer title.
  current = 'A'
  q.queueSave({ note: 'retry-trigger' })
  await flush()
  const aTitleWrites = writes.filter(w => w.taskId === 'A' && 'title' in w.patch)
  assert.equal(aTitleWrites.length, 1,
    'already-persisted A title must be written EXACTLY ONCE — a second write is the stale replay')
})

test('drained dirty keys are dropped on a task switch (stale-owner guard) — never dispatched onto the new task', async () => {
  let current = 'cur'
  const { writes, store } = makeStore(new Set(['A']))
  const q = createSaveQueue(store, { getTaskId: () => current, dirtyPatchFor, onFail: () => {} })
  q.boot()
  current = 'cur'
  q.markDirty('desc')
  q.queueSave({ immediate: 1 })
  current = 'A' // switch inside the debounce window
  q.queueSave({})
  await flush()
  // [contract update — w46 F1 stale-owner guard] the dirty('desc') flag is owned by 'cur'; the
  // old code drained it at fire time and dispatched it onto 'A' via dirtyPatchFor — which reads
  // the CURRENT panel lists — misattributing cur's edit onto A (and then "restoring" it on
  // A's failure). The guard now DROPS stale flags at drain: nothing carrying 'desc' may reach
  // task A, and no phantom retry resurrects it later.
  assert.ok(writes.some(w => w.taskId === 'cur' && w.patch.immediate === 1), 'cur entry landed')
  assert.ok(!writes.some(w => w.taskId === 'A' && 'desc' in w.patch), 'no cross-task desc dispatch onto A')
  current = 'cur'
  q.queueSave({})
  await flush()
  assert.equal(writes.filter(w => w.taskId === 'cur' && 'desc' in w.patch).length, 0, 'the dropped flag is not resurrected by a later queueSave')
})

test('fully-successful batch performs no restore/requeue (failedEntries empty path intact)', async () => {
  let current = 'A'
  const { writes, store } = makeStore(new Set())
  let fails = 0
  const q = createSaveQueue(store, { getTaskId: () => current, dirtyPatchFor, onFail: () => { fails++ } })
  q.boot()
  current = 'A'
  q.queueSave({ title: 'A' })
  current = 'B'
  q.queueSave({ title: 'B' })
  await flush()
  assert.equal(fails, 0)
  assert.equal(writes.filter(w => w.taskId === 'A').length, 1)
  assert.equal(writes.filter(w => w.taskId === 'B').length, 1)
})
