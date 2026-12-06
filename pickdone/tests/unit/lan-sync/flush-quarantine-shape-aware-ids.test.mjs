/* W91 F3 (P1) regression: quarantine id extraction is shape-aware.
 *
 * sync-apply-flush.quarantineFlushRows used to read only `r.id`, but todos buffer rows are
 * app-shape (taskId — see sync-apply.js todos buffer / relay-apply rowToTodo) and tomatoes
 * are rec-shape (tomatoId). The parked entry therefore recorded ids: [] for todo/tomato
 * batches, quarantineTodoIds() returned nothing, the relay pull path's parked-verdict stayed
 * 'ok', the cursor advanced and the parked envelopes were relay-GC'd — the W39 F2 silent-loss
 * path re-opened for poison batches over the 500-row sample (ids are the only full capture;
 * row blobs are truncated past QUARANTINE_ROW_SAMPLE).
 *
 * Run: node --test tests/unit/lan-sync/flush-quarantine-shape-aware-ids.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { flushPendingWrites, quarantineTodoIds, META_FLUSH_QUARANTINE_PREFIX } from '../../../src/main/sync-apply-flush.js'

function quarantineState ({ failOp, buffers }) {
  const meta = {}
  const state = {
    deviceId: 'devW91F3',
    pendingWrites: {
      todos: [], tomatoes: [], categories: [], plans: [], filters: [], settings: [], ...buffers,
    },
    db: {
      call: (op, p) => {
        if (op === failOp) throw new Error('poison row')
        if (op === 'getMeta') return meta[p] != null ? meta[p] : null
        if (op === 'setMeta') { meta[p[0]] = p[1]; return true }
        return true
      },
    },
  }
  return { state, meta }
}

test('a parked app-shape todos batch records its taskIds in the quarantine blob', () => {
  const { state, meta } = quarantineState({
    failOp: 'upsertMany',
    buffers: {
      todos: [
        { taskId: 'task-a', updateTime: 1000, content: 'one' },
        { taskId: 'task-b', updateTime: 2000, content: 'two' },
      ],
    },
  })

  const r = flushPendingWrites(state)
  assert.equal(r.ok, true, 'successful quarantine lets the round ack')
  const parked = JSON.parse(meta[META_FLUSH_QUARANTINE_PREFIX + 'upsertMany'])
  assert.equal(parked.length, 1)
  assert.deepEqual(parked[0].ids, ['task-a', 'task-b'], 'app-shape taskId rows must be captured (pre-fix: [])')
  assert.deepEqual(r.quarantined[0].ids, ['task-a', 'task-b'], 'the flush result carries the parked ids')
  assert.deepEqual(r.parkedIds, ['task-a', 'task-b'], 'parkedIds feed the relay hold-verdict')
  assert.deepEqual(quarantineTodoIds(state), ['task-a', 'task-b'],
    'quarantineTodoIds must expose parked taskIds so the relay never GCs the envelopes')
})

test('a parked rec-shape tomatoes batch records its tomatoIds', () => {
  const { state, meta } = quarantineState({
    failOp: 'tomatoAppendMany',
    buffers: { tomatoes: [{ tomatoId: 'tom-1', updatedAt: 1000 }] },
  })

  const r = flushPendingWrites(state)
  assert.equal(r.ok, true)
  const parked = JSON.parse(meta[META_FLUSH_QUARANTINE_PREFIX + 'tomatoAppendMany'])
  assert.deepEqual(parked[0].ids, ['tom-1'], 'rec-shape tomatoId rows must be captured')
  assert.deepEqual(r.parkedIds, ['tom-1'])
})

test('per-row rejections of an app-shape todos batch keep their taskIds in the quarantine', () => {
  const { state, meta } = quarantineState({ failOp: null, buffers: { todos: [] } })
  // Drive the rejected-rows mapping (flushOne's non-throw path): make the bulk op succeed but
  // return a `rejected` list, mirroring upsertMany surfacing skipped rows.
  let calls = 0
  state.db.call = (op, p) => {
    if (op === 'upsertMany') { calls++; return { rejected: [{ index: 1, reason: 'invalid value' }] } }
    if (op === 'getMeta') return meta[p] != null ? meta[p] : null
    if (op === 'setMeta') { meta[p[0]] = p[1]; return true }
    return true
  }
  state.pendingWrites.todos = [
    { taskId: 'task-ok', updateTime: 1000 },
    { taskId: 'task-rej', updateTime: 2000 },
  ]

  const r = flushPendingWrites(state)
  assert.equal(calls, 1)
  assert.equal(r.ok, true)
  const parked = JSON.parse(meta[META_FLUSH_QUARANTINE_PREFIX + 'upsertMany'])
  assert.equal(parked.length, 1)
  assert.deepEqual(parked[0].ids, ['task-rej'], 'the rejected row (app-shape) is captured by taskId')
  assert.match(parked[0].rows[0].taskId, /task-rej/)
})
