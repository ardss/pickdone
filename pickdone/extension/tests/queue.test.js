import test from 'node:test'
import assert from 'node:assert/strict'
import { createQueue, BACKOFF_MS, QUEUE_KEY } from '../shared/queue.js'
import { createDeliver, DELIVERY_CODES } from '../shared/deliver.js'

function makeMockStorage () {
  const store = {}
  return {
    store,
    async get (key) {
      return { [key]: store[key] }
    },
    async set (obj) {
      Object.assign(store, obj)
    }
  }
}

test('queue deduplicates by fingerprint and drains on successful delivery', async () => {
  const storage = makeMockStorage()
  const delivered = []
  const q = createQueue({
    storage,
    alarms: null,
    deliver: async (payload) => { delivered.push(payload) },
    now: () => 1_000_000
  })

  const e1 = await q.enqueue({ payload: { content: 'Page A' }, canonicalUri: 'https://a.test/', fingerprint: 'fp-a', title: 'Page A' })
  const e2 = await q.enqueue({ payload: { content: 'Page A dup' }, canonicalUri: 'https://a.test/', fingerprint: 'fp-a', title: 'Page A' })
  assert.equal(e1.id, e2.id)
  assert.equal((await q.load()).length, 1)

  const res = await q.flush()
  assert.deepEqual(res.sent, [e1.id])
  assert.equal(res.pending, 0)
  assert.equal(delivered.length, 1)
  assert.equal((await q.load()).length, 0)
})

test('queue applies 1m/5m/30m backoff, marks failed after 4 attempts, and retries on force', async () => {
  const storage = makeMockStorage()
  const alarmsScheduled = []
  let nowMs = 10_000
  let shouldFail = true
  const q = createQueue({
    storage,
    alarms: { create: (name, info) => alarmsScheduled.push({ name, info }) },
    deliver: async () => { if (shouldFail) throw new Error('offline') },
    now: () => nowMs
  })

  await q.enqueue({ payload: { content: 'Task' }, canonicalUri: 'https://b.test/', fingerprint: 'fp-b', title: 'Task' })

  // Attempt 1 -> 1m backoff
  let r = await q.flush()
  assert.equal(r.pending, 1)
  assert.equal(storage.store[QUEUE_KEY][0].attempts, 1)
  assert.equal(storage.store[QUEUE_KEY][0].nextAttemptAt, nowMs + BACKOFF_MS[0])
  assert.equal(alarmsScheduled.length, 1)

  // Inside backoff window without force -> skipped
  nowMs += 30_000
  r = await q.flush()
  assert.equal(storage.store[QUEUE_KEY][0].attempts, 1)

  // Attempt 2 -> 5m backoff
  nowMs += 30_000
  await q.flush()
  assert.equal(storage.store[QUEUE_KEY][0].attempts, 2)
  assert.equal(storage.store[QUEUE_KEY][0].nextAttemptAt, nowMs + BACKOFF_MS[1])

  // Attempt 3 -> 30m backoff
  nowMs += BACKOFF_MS[1]
  await q.flush()
  assert.equal(storage.store[QUEUE_KEY][0].attempts, 3)

  // Attempt 4 -> failed (retained, never silently deleted)
  nowMs += BACKOFF_MS[2]
  r = await q.flush()
  assert.equal(r.failedIds.length, 1)
  assert.equal(storage.store[QUEUE_KEY][0].status, 'failed')

  // Force retry after desktop recovers -> succeeds and clears queue
  shouldFail = false
  r = await q.flush({ force: true })
  assert.equal(r.sent.length, 1)
  assert.equal(r.pending, 0)
  assert.equal((await q.load()).length, 0)
})

test('queue + deliver handles desktop locked (HTTP 423) cleanly and delivers once unlocked', async () => {
  const storage = makeMockStorage()
  let locked = true
  const deliver = createDeliver({
    getEndpoint: async () => 'http://127.0.0.1:7789/capture',
    getKey: async () => 'valid-key',
    fetchImpl: async () => (locked
      ? { ok: false, status: 423, json: async () => ({ error: 'app is locked' }) }
      : { ok: true, status: 201 })
  })

  const alarmsScheduled = []
  let nowMs = 50_000
  const q = createQueue({
    storage,
    alarms: { create: (name, info) => alarmsScheduled.push({ name, info }) },
    deliver,
    now: () => nowMs
  })

  const entry = await q.enqueue({
    payload: { content: 'Capture while locked\nMy note', sourceUrl: 'https://docs.test/guide', dedupeFingerprint: 'fp-lock' },
    canonicalUri: 'https://docs.test/guide',
    fingerprint: 'fp-lock',
    title: 'Capture while locked'
  })

  // Flush while locked -> stays queued with 423 / LOCKED metadata
  const r1 = await q.flush()
  assert.equal(r1.sent.length, 0)
  assert.equal(r1.pending, 1)
  assert.equal(r1.locked, true)
  assert.equal(r1.lastStatus, 423)
  assert.equal(r1.lastCode, DELIVERY_CODES.LOCKED)
  assert.equal(alarmsScheduled.length, 1)

  const stored = (await q.load())[0]
  assert.equal(stored.status, 'queued')
  assert.equal(stored.lastStatus, 423)
  assert.equal(stored.lastCode, DELIVERY_CODES.LOCKED)
  assert.match(stored.lastError, /423/)

  // Unlock desktop and force retry -> delivers cleanly
  locked = false
  const r2 = await q.flush({ force: true })
  assert.deepEqual(r2.sent, [entry.id])
  assert.equal(r2.pending, 0)
  assert.equal(r2.locked, false)
  assert.equal((await q.load()).length, 0)
})
