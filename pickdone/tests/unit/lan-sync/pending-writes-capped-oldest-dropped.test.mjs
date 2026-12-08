/**
 * pendingWrites are capped. While a flush (or its quarantine parking) keeps failing the buffer
 * segments are RETAINED and every later ingest keeps pushing rows; capPendingWrites trims each
 * buffer to PENDING_WRITES_CAP at flush entry, dropping the OLDEST rows, with a log.error trace
 * per drop. The cap is conservative — bounded memory but orders of magnitude above a normal
 * segment — and the trim composes with the flush.
 * Run: node --test tests/unit/lan-sync/pending-writes-capped-oldest-dropped.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const flush = require('../../../src/main/sync-apply-flush.js')

function mockState (buffers) {
  return {
    db: { call: () => null },
    pendingWrites: { todos: [], settings: [], tomatoes: [], categories: [], plans: [], filters: [], ...buffers },
    applyCache: null, engine: null, node: null, timers: [],
    peerWatermarks: new Map(), pendingToSeq: 0, getWindowSenders: () => [],
  }
}

test('capPendingWrites drops only the OLDEST rows over the cap, per buffer', () => {
  const state = mockState()
  state.pendingWrites.todos = Array.from({ length: flush.PENDING_WRITES_CAP + 10 }, (_, i) => ({ taskId: 't' + i }))
  state.pendingWrites.plans = [{ id: 'p1' }] // under the cap: untouched
  flush.capPendingWrites(state)
  assert.equal(state.pendingWrites.todos.length, flush.PENDING_WRITES_CAP, 'trimmed to exactly the cap')
  assert.equal(state.pendingWrites.todos[0].taskId, 't10', 'the OLDEST 10 rows were dropped (shift-side)')
  assert.equal(state.pendingWrites.todos.at(-1).taskId, 't' + (flush.PENDING_WRITES_CAP + 9), 'newest rows kept')
  assert.equal(state.pendingWrites.plans.length, 1, 'under-cap buffers untouched')
})

test('flushPendingWrites drains a capped buffer normally (trim composes with the flush)', () => {
  const state = mockState()
  state.pendingWrites.settings = Array.from({ length: flush.PENDING_WRITES_CAP + 1 }, (_, i) => ({ key: 'k' + i, value: i }))
  const r = flush.flushPendingWrites(state)
  assert.equal(r.ok, true)
  assert.equal(state.pendingWrites.settings.length, 0, 'flush still clears the buffer after the trim')
})

test('the cap is conservative — bounded memory but orders of magnitude above a normal segment', () => {
  // Quarantine cap precedent is 50 ENTRIES per op (samples, not full rows); the row buffer must
  // allow normal ack-sized segments (tens of rows) to flow without ever trimming.
  assert.ok(flush.PENDING_WRITES_CAP >= 1000, 'cap must not threaten normal traffic')
  assert.ok(flush.PENDING_WRITES_CAP <= 20000, 'cap must actually bound worst-case memory')
})
