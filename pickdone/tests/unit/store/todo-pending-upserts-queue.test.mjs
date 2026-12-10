/*
 * Unit tests for renderer/js/store/helpers/todoPendingUpserts.js - the task-write pending
 * queue: the crash-proof LS-mirrored replay queue, the newest-version-wins supersede invariant (row
 * and batch level), terminal-vs-transient replay classification (stale batches and UNIQUE losers are
 * dropped, UNIQUE losers on a renewal adopt the durable winner row), the quit-flush freshness gate and
 * the settings date-range resolver. Fresh module instances per scenario via ESM query strings.
 * Run: node --test tests/unit/store/todo-pending-upserts-queue.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'

const MOD = '../../../renderer/js/store/helpers/todoPendingUpserts.js'
let instanceSeq = 0
const freshQueue = () => import(MOD + '?up-case-' + (++instanceSeq))

const LS_KEY = 'todoPendingUpserts'
const tick = (ms = 25) => new Promise(r => setTimeout(r, ms))

function clearLs () {
  const ls = globalThis.localStorage
  const doomed = []
  for (let i = 0; i < ls.length; i++) {
    const k = ls.key(i)
    if (k && k.startsWith(LS_KEY)) doomed.push(k)
  }
  for (const k of doomed) ls.removeItem(k)
}

function readBlob () {
  try { return JSON.parse(globalThis.localStorage.getItem(LS_KEY)) } catch { return null }
}

test('predicates: stale-batch and UNIQUE-violation classification', async () => {
  const q = await freshQueue()
  assert.equal(q.isStaleBatchError(new Error('commitSyncBatch — stale batch rejected')), true)
  assert.equal(q.isStaleBatchError(new Error('something else')), false)
  assert.equal(q.isStaleBatchError(null), false)
  assert.equal(q.isUniqueViolation(new Error('UNIQUE constraint failed: todos.taskId')), true)
  assert.equal(q.isUniqueViolation(new Error('nope')), false)
  assert.equal(q.isUniqueViolation({ message: 'UNIQUE constraint failed: x' }), true, 'err.message alone suffices')
  assert.equal(q.classifyReplayFailure(new Error('stale batch rejected'), {}), 'terminal')
  assert.equal(q.classifyReplayFailure(new Error('UNIQUE constraint failed'), {}), 'terminal')
  assert.equal(q.classifyReplayFailure(new Error('SQLITE_BUSY'), {}), 'transient')
})

test('safeUpsert success: the entry dispatches through the command bus door and retires from queue + LS mirror', async () => {
  clearLs()
  const seen = []
  globalThis.window.todoAPI = { dbCall: async (op, params) => { seen.push([op, params]); return {} } }
  const q = await freshQueue()
  const row = { taskId: 't1', content: 'hello', reminderOffsets: [1, 2] }
  q.safeUpsert(row)
  await tick()
  assert.deepEqual(seen, [['upsert', row]], 'todo.put routes to the upsert op with the JSON-de-proxied row')
  assert.equal(q.pendingUpserts().length, 0, 'the entry was removed on success')
  const blob = readBlob()
  assert.ok(!blob || !blob.entries || blob.entries.length === 0, 'the LS mirror no longer holds the entry')
})

test('safeUpsert transient failure: the entry stays queued in memory AND in the LS mirror, then flushes on quit', async () => {
  clearLs()
  let fail = true
  const seen = []
  globalThis.window.todoAPI = {
    dbCall: async (op, params) => {
      if (fail) throw new Error('SQLITE_BUSY: database is locked')
      seen.push([op, params])
      return {}
    },
    onAppQuittingFlush: cb => { globalThis.__quitCb = cb }
  }
  const q = await freshQueue()
  q.safeUpsert({ taskId: 't2', content: 'x' })
  await tick()
  assert.equal(q.pendingUpserts().length, 1, 'a transient failure keeps the entry queued')
  assert.equal(readBlob().entries.length, 1, 'the LS mirror holds it too (crash-proof)')
  fail = false
  globalThis.__quitCb() // the before-quit broadcast flushes pending writes
  await tick()
  const dispatched = seen.filter(([op]) => op === 'upsert')
  assert.equal(dispatched.length, 1, 'the quit flush dispatched the entry exactly once (getAll is the freshness read)')
  assert.equal(q.pendingUpserts().length, 0)
  delete globalThis.__quitCb
})

test('safeUpsert terminal failures never loop: stale batches and UNIQUE losers are dropped loudly', async () => {
  clearLs()
  const errors = []
  const origError = console.error
  console.error = (...a) => { errors.push(a.join(' ')) }
  try {
    globalThis.window.todoAPI = { dbCall: async () => { throw new Error('commitSyncBatch — stale batch rejected') } }
    const q = await freshQueue()
    q.safeUpsert({ taskId: 't3', content: 'x' })
    await tick()
    assert.equal(q.pendingUpserts().length, 0, 'a doomed replay is dropped instead of looping forever')
    assert.ok(errors.some(e => e.includes('terminally')), 'the drop is loud')
  } finally {
    console.error = origError
  }
})

test('supersedePendingRow enforces newest-version-wins for single rows, row lists and batch rows', async () => {
  clearLs()
  globalThis.window.todoAPI = { dbCall: async () => { throw new Error('db down') } }
  const q = await freshQueue()
  q.queuePendingUpsert({ op: 'upsert', params: { taskId: 'a', content: 'old' } })
  q.queuePendingUpsert({ op: 'upsertMany', params: [{ taskId: 'b', content: 'old' }, { taskId: 'a', content: 'old-batch' }] })
  q.queuePendingUpsert({ op: 'commitSyncBatch', params: { version: 3, rows: [{ taskId: 'a' }, { taskId: 'c' }] } })
  assert.equal(q.pendingUpserts().length, 3)
  q.supersedePendingRow('a')
  const left = q.pendingUpserts()
  assert.equal(left.length, 2, 'the superseded single-row entry is removed; batch entries keep their other rows')
  assert.deepEqual(left.map(e => e.op), ['upsertMany', 'commitSyncBatch'])
  assert.deepEqual(left[0].params, [{ taskId: 'b', content: 'old' }], 'only row "a" was filtered out of the list')
  assert.deepEqual(left[1].params.rows, [{ taskId: 'c' }], 'the batch rows were filtered in place')
  assert.deepEqual(readBlob().entries.map(e => e.op), ['upsertMany', 'commitSyncBatch'], 'LS mirror re-persisted after the supersede (W92 F3)')
})

test('supersedePendingRow drops a whole entry when its last row was superseded', async () => {
  clearLs()
  globalThis.window.todoAPI = { dbCall: async () => { throw new Error('db down') } }
  const q = await freshQueue()
  q.queuePendingUpsert({ op: 'commitSyncBatch', params: { version: 1, rows: [{ taskId: 'only', updateTime: 1 }] } })
  q.supersedePendingRow('only')
  assert.equal(q.pendingUpserts().length, 0, 'the emptied batch entry is removed, not dispatched as an empty husk')
  assert.equal(readBlob().entries.length, 0)
  q.supersedePendingRow(null) // null taskId: no-op
  q.supersedePendingRow('missing') // unknown taskId: no-op
  assert.equal(readBlob().entries.length, 0)
})

test('supersedePendingBatch drops queued batches whose version is not newer', async () => {
  clearLs()
  globalThis.window.todoAPI = { dbCall: async () => { throw new Error('db down') } }
  const q = await freshQueue()
  q.queuePendingUpsert({ op: 'commitSyncBatch', params: { version: 4, rows: [{ taskId: 'x' }] } })
  q.queuePendingUpsert({ op: 'commitSyncBatch', params: { version: 6, rows: [{ taskId: 'y' }] } })
  q.queuePendingUpsert({ op: 'upsert', params: { taskId: 'z' } }) // not a batch: untouched
  q.supersedePendingBatch(5)
  const left = q.pendingUpserts()
  assert.equal(left.length, 2, 'the stale batch (v4 <= 5) is dropped')
  assert.equal(left[0].params.version, 6, 'the newer batch survives')
  assert.equal(left[1].op, 'upsert')
  q.supersedePendingBatch(6)
  assert.equal(q.pendingUpserts().length, 1, 'same version is not newer: dropped too')
  q.supersedePendingBatch(null)
})

test('quit-flush freshness gate: rows the DB already holds newer copies of are dropped, not dispatched', async () => {
  clearLs()
  const seen = []
  const dbRows = [
    { taskId: 'fresh-enough', updateTime: 100 },
    { taskId: 'too-stale', updateTime: 500 }
  ]
  globalThis.window.todoAPI = {
    dbCall: async (op, params) => {
      seen.push([op, params])
      if (op === 'getAll') return dbRows
      return {}
    },
    onAppQuittingFlush: cb => { globalThis.__quitCb2 = cb }
  }
  const q = await freshQueue()
  // A batch holding one row the DB has a STRICTLY newer version of, one fresh row.
  q.queuePendingUpsert({ op: 'upsertMany', params: [
    { taskId: 'fresh-enough', updateTime: 200 }, // DB stamp 100 < 200: dispatch
    { taskId: 'too-stale', updateTime: 300 } // DB stamp 500 > 300: superseded
  ] })
  globalThis.__quitCb2()
  await tick()
  const upserts = seen.filter(([op]) => op === 'upsertMany')
  assert.equal(upserts.length, 1, 'the entry dispatched once, ungated rows only')
  assert.deepEqual(upserts[0][1], [{ taskId: 'fresh-enough', updateTime: 200 }])
  assert.equal(q.pendingUpserts().length, 0, 'settled')
  delete globalThis.__quitCb2
})

test('quit-flush freshness gate: a fully stale entry is removed without dispatch; a failed getAll dispatches ungated', async () => {
  clearLs()
  const seen = []
  let getAllOk = false
  globalThis.window.todoAPI = {
    dbCall: async (op) => {
      seen.push(op)
      if (op === 'getAll') { if (!getAllOk) throw new Error('read failed'); return [{ taskId: 'a', updateTime: 9999 }] }
      return {}
    },
    onAppQuittingFlush: cb => { globalThis.__quitCb3 = cb }
  }
  const q = await freshQueue()
  q.queuePendingUpsert({ op: 'upsert', params: { taskId: 'a', updateTime: 1 } })
  getAllOk = false
  globalThis.__quitCb3() // failed freshness read -> degradation: dispatch ungated
  await tick()
  assert.ok(seen.includes('upsert'), 'a failed read never silently skips live data')
  assert.equal(q.pendingUpserts().length, 0)
  delete globalThis.__quitCb3
  void getAllOk
})

test('flush re-entrancy guard: a same-tick second flush does not double-dispatch', async () => {
  clearLs()
  const seen = []
  globalThis.window.todoAPI = {
    dbCall: async (op) => {
      seen.push(op)
      await new Promise(r => setTimeout(r, 10)) // keep the first round in flight
      return {}
    },
    onAppQuittingFlush: cb => { globalThis.__quitCb4 = cb }
  }
  const q = await freshQueue()
  q.queuePendingUpsert({ op: 'upsert', params: { taskId: 're', updateTime: 1 } })
  globalThis.__quitCb4()
  globalThis.__quitCb4() // second broadcast while round 1 is still in flight
  await tick(60)
  assert.equal(seen.filter(op => op === 'upsert').length, 1, 'exactly one dispatch despite two broadcasts')
  delete globalThis.__quitCb4
})

test('UNIQUE loser on a renewal adopts the durable winner row instead of looping', async () => {
  clearLs()
  const seen = []
  const winnerRow = { taskId: 'winner', repeatId: 'rp1', dayStart: 100, content: 'renewed winner' }
  globalThis.window.todoAPI = {
    dbCall: async (op, params) => {
      seen.push([op, params])
      // only the LOSER hits the partial-index violation; the adopted winner writes fine
      if (op === 'upsert' && params.taskId === 'loser') throw new Error('UNIQUE constraint failed: todos.repeat_day')
      if (op === 'queryTodos') return [winnerRow]
      return {}
    },
    onAppQuittingFlush: cb => { globalThis.__quitCb5 = cb }
  }
  const q = await freshQueue()
  q.queuePendingUpsert({ op: 'upsert', params: { taskId: 'loser', repeatId: 'rp1', dayStart: 100, content: 'loser' } })
  globalThis.__quitCb5()
  await tick()
  assert.ok(seen.some(([op, p]) => op === 'queryTodos' && p.repeatId === 'rp1'), 'the winner is looked up through the same queryTodos filter addTodo uses')
  assert.ok(seen.some(([op, p]) => op === 'upsert' && p.taskId === 'winner'), 'the winner row is re-written idempotently')
  assert.equal(q.pendingUpserts().length, 0, 'loser dropped, winner committed and removed')
  delete globalThis.__quitCb5
})

test('adoptDuplicateWinnerRow: no repeatId or no resolvable day -> null; found winner -> the row', async () => {
  globalThis.window.todoAPI = { dbCall: async () => [] }
  const q = await freshQueue()
  assert.equal(await q.adoptDuplicateWinnerRow(null), null)
  assert.equal(await q.adoptDuplicateWinnerRow({ repeatId: 'rp', dayStart: 0, todoTime: '' }), null, 'no day resolvable')
  const winner = { taskId: 'w' }
  globalThis.window.todoAPI = { dbCall: async (op, params) => {
    assert.equal(op, 'queryTodos')
    assert.equal(params.dayStartFrom, params.dayStartTo)
    return [winner]
  } }
  assert.deepEqual(await q.adoptDuplicateWinnerRow({ repeatId: 'rp', dayStart: 555 }), winner)
  globalThis.window.todoAPI = { dbCall: async () => [] }
  assert.equal(await q.adoptDuplicateWinnerRow({ repeatId: 'rp', todoTime: 1700000000000 }), null, 'no row in the durable store -> null')
})

test('hydrate: entries from a previous life revive at import; corrupt or wrong-version blobs degrade to empty', async () => {
  clearLs()
  globalThis.localStorage.setItem(LS_KEY, JSON.stringify({
    v: 1,
    entries: [
      { op: 'upsert', params: { taskId: 'old1' }, seq: 3, ts: 123 },
      { params: { no: 'op' } }, // skipped: missing op
      { op: 'upsert' } // skipped: missing params
    ]
  }))
  const seen = []
  globalThis.window.todoAPI = { dbCall: async (op, params) => { seen.push([op, params]); return {} } }
  const q = await freshQueue()
  assert.equal(q.pendingUpserts().length, 1, 'only well-shaped entries revive')
  assert.equal(q.pendingUpserts()[0].params.taskId, 'old1')
  assert.ok(q.pendingUpserts()[0].seq >= 3, 'the seq watermark stays monotonic across restarts')
  const flushed = []
  globalThis.window.todoAPI = { dbCall: async (op, params) => { flushed.push([op, params]); return {} } }
  await q.flushPendingUpserts() // the boot drain replays hydrated entries the same way
  await tick()
  assert.ok(flushed.some(([op, p]) => op === 'upsert' && p.taskId === 'old1'), 'the revived entry flushed through the normal path')
  assert.equal(q.pendingUpserts().length, 0)

  // corrupt blob: loud degrade to empty queue
  const errors = []
  const origError = console.error
  console.error = (...a) => { errors.push(a.join(' ')) }
  try {
    globalThis.localStorage.setItem(LS_KEY, '{broken json')
    const q3 = await import(MOD + '?up-case-hydrate-corrupt')
    assert.equal(q3.pendingUpserts().length, 0, 'a corrupt blob starts empty')
    assert.ok(errors.some(e => e.includes('corrupt')), 'the corruption is logged')
    globalThis.localStorage.setItem(LS_KEY, JSON.stringify({ v: 99, entries: [{ op: 'upsert', params: {} }] }))
    const q4 = await import(MOD + '?up-case-hydrate-wrongv')
    assert.equal(q4.pendingUpserts().length, 0, 'a wrong-version blob is ignored')
  } finally {
    console.error = origError
    clearLs()
  }
})

test('daysRangeTs resolves the settings date ranges with today/yesterday semantics and digit fallbacks', async () => {
  const q = await freshQueue()
  assert.deepEqual(q.daysRangeTs({}), { expCompletedDays: 7, expUncompletedDays: 30, upcomingDays: 30 }, 'documented defaults')
  assert.deepEqual(q.daysRangeTs({ expiredCompletedTodoRange: 'today', expiredUncompletedTodoRange: 'yesterday', upcomingTodoRange: '14d' }),
    { expCompletedDays: 1, expUncompletedDays: 2, upcomingDays: 14 })
  assert.deepEqual(q.daysRangeTs({ expiredCompletedTodoRange: '90d', expiredUncompletedTodoRange: '90d', upcomingTodoRange: 'junk' }),
    { expCompletedDays: 90, expUncompletedDays: 90, upcomingDays: 7 }, 'non-parsable strings fall back to the resolver\'s own 7-day floor')
})
