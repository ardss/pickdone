/**
 * editSave requeue() merge precedence + discardPending() cleanup:
 * When an older in-flight dispatch ("v1") fails AFTER the user has already queued a newer edit
 * ("v2") for the same task, requeue() must let the newer pending value win while preserving
 * non-conflicting fields from the failed patch.
 *
 * Run: node --test tests/unit/utils/editsave-requeue-preserves-newer.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSaveQueue } from '../../../renderer/js/utils/editSave.js'

function deferred () {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

test('requeue after failed debounce dispatch keeps newer pending edit on top of older failed patch', async () => {
  const writes = []
  const firstInFlight = deferred()
  let callIndex = 0
  const store = {
    dispatch (type, payload) {
      writes.push(payload)
      callIndex += 1
      if (callIndex === 1) return firstInFlight.promise
      return Promise.resolve(payload)
    }
  }
  const q = createSaveQueue(store, {
    getTaskId: () => 'tid_1',
    debounceMs: 10,
    dirtyPatchFor: () => ({}),
    onFail: () => {}
  })
  q.boot()

  // Older edit ("v1") enters debounce and starts dispatching
  q.queueSave({ taskContent: 'v1', taskDescribe: 'desc-v1' })
  await new Promise(r => setTimeout(r, 25))
  assert.equal(writes.length, 1, 'first dispatch is now in-flight')

  // While v1 is still in-flight, user edits title to "v2" (queued in pending)
  q.queueSave({ taskContent: 'v2' })

  // Now the older in-flight dispatch fails -> requeue merges failed v1 with pending v2
  firstInFlight.reject(new Error('transient io error'))
  await new Promise(r => setTimeout(r, 30))

  assert.equal(writes.length, 2, 'retry dispatch fired after debounce')
  assert.equal(writes[1].taskId, 'tid_1')
  assert.equal(writes[1].patch.taskContent, 'v2', 'newer pending edit v2 must NOT be overwritten by older failed v1')
  assert.equal(writes[1].patch.taskDescribe, 'desc-v1', 'non-conflicting field from failed patch survives for retry')
})

test('requeue after failed flushSave keeps newer pending edit on top of older failed patch', async () => {
  const writes = []
  const firstInFlight = deferred()
  let callIndex = 0
  const store = {
    dispatch (type, payload) {
      writes.push(payload)
      callIndex += 1
      if (callIndex === 1) return firstInFlight.promise
      return Promise.resolve(payload)
    }
  }
  const q = createSaveQueue(store, {
    getTaskId: () => 'tid_2',
    debounceMs: 500,
    dirtyPatchFor: () => ({}),
    onFail: () => {}
  })
  q.boot()

  q.queueSave({ taskContent: 'v1', priority: 2 })
  const flushPromise = q.flushSave()
  assert.equal(writes.length, 1)

  // User enters a newer edit while flushSave's dispatch is in-flight
  q.queueSave({ taskContent: 'v2' })

  // Older flush fails -> requeues
  firstInFlight.reject(new Error('disk busy'))
  const settled = await flushPromise
  assert.deepEqual(settled, [false])

  // Next flush must carry v2 (newer) + priority: 2 (non-conflicting from failed patch)
  const retry = await q.flushSave()
  assert.deepEqual(retry, [true])
  assert.equal(writes.length, 2)
  assert.deepEqual(writes[1].patch, { taskContent: 'v2', priority: 2 })
})

test('discardPending clears pending patch, debounce timer, dirty flags, and dirty owner', async () => {
  const writes = []
  const current = 'tid_a'
  const store = {
    dispatch (type, payload) {
      writes.push(payload)
      return Promise.resolve(payload)
    }
  }
  const q = createSaveQueue(store, {
    getTaskId: () => current,
    debounceMs: 15,
    dirtyPatchFor: k => ({ [k]: 'val-' + k })
  })
  q.boot()

  q.queueSave({ taskContent: 'draft-a' })
  q.markDirty('subtasks')
  q.discardPending()

  await q.flushSave()
  await new Promise(r => setTimeout(r, 35))
  assert.equal(writes.length, 0, 'discardPending suppresses both immediate flush and debounced timer')
})
