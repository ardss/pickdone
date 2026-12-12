/**
 * createPersistProbe cancellation during an in-flight flush():
 * Once the backoff timer fires, timer becomes null while flush() is awaiting settlement.
 * cancel() (unmount) or a new schedule() (task switch) must stop the in-flight .then()
 * continuation from reprobing an unmounted panel or hijacking another task's probe.
 *
 * Run: node --test tests/unit/utils/persist-probe-inflight-cancel.test.mjs
 */
import { test, vi, afterEach } from 'vitest'

// fake timers never leak from one test into the next
afterEach(() => vi.useRealTimers())
import assert from 'node:assert/strict'
import { createPersistProbe } from '../../../renderer/js/utils/editSave.js'

const drain = () => new Promise(r => setImmediate(() => setImmediate(r)))

function deferred () {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

test('cancel() while flush() is in-flight stops post-unmount reprobe and further retries', async (t) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const queue = [{ op: 'upsert', params: { taskId: 'tid_a' } }]
  const inFlight = deferred()
  let flushCalls = 0
  const probe = createPersistProbe(() => queue, {
    delayMs: 100,
    backoffBaseMs: 200,
    flush: () => {
      flushCalls += 1
      return inFlight.promise
    }
  })

  const verdicts = []
  probe.schedule('tid_a', (still, id) => verdicts.push({ still, id }))

  vi.advanceTimersByTime(100) // initial probe fires -> stillQueued = true -> arms 200ms retry timer
  await drain()
  assert.equal(verdicts.length, 1)
  assert.equal(flushCalls, 0)

  vi.advanceTimersByTime(200) // retry timer fires -> timer = null, flush() now in-flight
  await drain()
  assert.equal(flushCalls, 1)

  // Panel unmounts while flush() is still in-flight
  probe.cancel()

  // In-flight flush finally settles
  inFlight.resolve()
  await drain()

  // Advance timers far into the future: no post-unmount reprobe or retry may occur
  vi.advanceTimersByTime(60000)
  await drain()

  assert.equal(verdicts.length, 1, 'onVerdict must not fire after cancel() during in-flight flush')
  assert.equal(flushCalls, 1, 'no further retry flush may be scheduled after cancel()')
})

test('schedule() for task B while task A flush() is in-flight cannot be hijacked by task A settling', async (t) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const queue = [
    { op: 'upsert', params: { taskId: 'tid_a' } },
    { op: 'upsert', params: { taskId: 'tid_b' } }
  ]
  const inFlightA = deferred()
  let flushCalls = 0
  const probe = createPersistProbe(() => queue, {
    delayMs: 100,
    backoffBaseMs: 200,
    flush: () => {
      flushCalls += 1
      return flushCalls === 1 ? inFlightA.promise : Promise.resolve()
    }
  })

  const verdictsA = []
  const verdictsB = []
  probe.schedule('tid_a', (still, id) => verdictsA.push({ still, id }))

  vi.advanceTimersByTime(100) // probe A fires
  await drain()
  assert.equal(verdictsA.length, 1)

  vi.advanceTimersByTime(200) // retry A fires -> flush A in-flight
  await drain()
  assert.equal(flushCalls, 1)

  // Switch panel to task B while flush A is still in-flight
  probe.schedule('tid_b', (still, id) => verdictsB.push({ still, id }))

  // Now task A's flush resolves -> must NOT call verdictsA or cancel/hijack task B's timer
  inFlightA.resolve()
  await drain()
  assert.equal(verdictsA.length, 1, 'task A continuation must be ignored after task B scheduled')
  assert.equal(verdictsB.length, 0, 'task B timer has not elapsed yet')

  // Task B's own settle window elapses cleanly
  vi.advanceTimersByTime(100)
  await drain()
  assert.deepEqual(verdictsB, [{ still: true, id: 'tid_b' }], 'task B probe fires undisturbed')
  assert.equal(verdictsA.length, 1, 'task A never fires again')
})
