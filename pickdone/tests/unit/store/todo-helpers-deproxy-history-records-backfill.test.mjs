/*
 * Renderer store/utils behaviour pins:
 *   1. deproxyRows: nested reactive proxies survive a shallow spread and break IPC structured cloning;
 *      a JSON round-trip produces cloneable plain rows (reorderTodos / syncTodos use it like safeUpsert).
 *   2. purgeIds / purgeAllRecycle re-baseline the undo history after a successful hard delete
 *      (barrier, no whole-stack wipe) so undo can never resurrect hard-deleted rows; history is kept
 *      when every hardDelete failed.
 *   3. toggleComplete / reorderTodos / restoreFromRecycle break the 400ms undo merge window.
 *   4. quit-flush of pending task upserts requeues failures (no silent loss, mirrors the tomato ledger).
 *   5. habit.records normalization for old backups missing the field (readLs / replaceAll path).
 *   6. taskMenu one-step backfill: dateKey derives from endTime (DB re-derives from endTime), the
 *      id shape is idempotent tmt_m_<startTs>_<minutes>_<taskId-suffix> (free-slot suffix without a
 *      task), the clamp is 1..600 (DB single source; input above FOCUS_MAX_MINUTES is rejected).
 * Isolation: no electron required - minimal window/localStorage/dayjs mocks.
 * Run: node --test tests/unit/store/todo-helpers-deproxy-history-records-backfill.test.mjs
 */
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

// ---- env mocks (must exist before any renderer module is imported) ----
const startOfDayTs = ts => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime() }
const ymdOf = ts => {
  const d = new Date(ts)
  const pad = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
const mkDayjs = ts => {
  const t = ts == null ? Date.now() : (ts && typeof ts === 'object' && ts.valueOf ? ts.valueOf() : ts)
  const o = {
    format: f => f === 'YYYY-MM-DD' ? ymdOf(t) : String(t),
    valueOf: () => t,
    startOf: u => u === 'day' ? mkDayjs(startOfDayTs(t)) : o,
    add: () => o,
    subtract: () => o,
    isSame: () => false,
    hour: () => ({ minute: () => ({ second: () => ({ valueOf: () => t }) }) })
  }
  return o
}
const dayjsModule = ts => mkDayjs(ts == null ? undefined : ts)
dayjsModule.startOf = ts => mkDayjs(startOfDayTs(ts))
globalThis.dayjs = dayjsModule
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
try { globalThis.navigator = { language: 'zh-CN' } } catch { /* Node >=21 exposes a read-only navigator */ }

const dbCalls = []
let dbHandler = (op, params) => { dbCalls.push([op, params]); return Promise.resolve(null) }
globalThis.window = {
  location: { hash: '' },
  dayjs: dayjsModule,
  todoAPI: {
    dbCall: (op, params) => dbHandler(op, params),
    writeCriticalStateBackup: () => Promise.resolve(),
    purgeRecycleBin: () => Promise.resolve(true)
  }
}

const todoMod = await import('../../../renderer/js/store/todo.js')
const todoActions = todoMod.default.actions
const { deproxyRows, safeUpsert, flushPendingUpserts, pendingUpserts } = todoMod._testInternals

const habitsMod = await import('../../../renderer/js/store/habits.js')
const habitsMutations = habitsMod.default.mutations
const { normalizeHabitRecords } = habitsMod

const { buildTaskMenu } = await import('../../../renderer/js/utils/taskMenu.js')

const row = (taskId, over = {}) => ({
  taskId, taskContent: 't-' + taskId, delete: false, dayStart: 0, todoTime: 0,
  updateTime: 1, status: 'update', ...over
})

function waitFor (fn, ms = 500) {
  const t0 = Date.now()
  return new Promise((resolve, reject) => {
    const tick = () => {
      try { if (fn()) return resolve() } catch (e) { return reject(e) }
      if (Date.now() - t0 > ms) return reject(new Error('waitFor timeout'))
      setTimeout(tick, 5)
    }
    tick()
  })
}

beforeEach(() => {
  dbCalls.length = 0
  pendingUpserts.splice(0, pendingUpserts.length)
  dbHandler = (op, params) => { dbCalls.push([op, params]); return Promise.resolve(null) }
  globalThis.window.todoAPI.dbCall = (op, params) => dbHandler(op, params)
})

// ---- #1 de-proxy round-trip ----
test('nested proxies survive a shallow spread and break structuredClone; deproxyRows fixes it', () => {
  const offsets = new Proxy([5, 10], {})
  const shallow = { ...row('a', { reminderOffsets: offsets }) }
  assert.throws(() => structuredClone(shallow), undefined,
    'precondition: shallow spread leaves the nested proxy in place and IPC cloning must fail')
  const plain = deproxyRows([shallow])
  const back = structuredClone(plain) // must not throw
  assert.deepEqual(back[0].reminderOffsets, [5, 10])
  assert.equal(Object.getPrototypeOf(plain[0].reminderOffsets), Array.prototype)
})

test('deproxyRows drops proxy wrappers while keeping values', () => {
  const nested = new Proxy({ deep: new Proxy([1], {}) }, {})
  const out = deproxyRows([{ taskId: 'x', sub: nested }])
  assert.equal(out[0].sub.deep[0], 1)
  assert.doesNotThrow(() => structuredClone(out))
})

// ---- #2 purge invalidates stale undo baselines (D15 TL-6: targeted historyBarrier re-baseline,
// not a whole-stack historyClear — the purged-generation guard in persistSnapshotDiffCore makes
// replaying even a stale baseline safe, so the user's remaining history stays reachable) ----
test('purgeIds re-baselines history after a successful hard delete (barrier, no whole-stack wipe)', async () => {
  const commits = []
  const ctx = {
    commit: (t, p) => commits.push([t, p]),
    dispatch: async () => ({}),
    rootState: {}
  }
  dbHandler = op => (op === 'hardDelete' ? Promise.resolve(true) : Promise.resolve(null))
  await todoActions.purgeIds.call({}, ctx, ['a', 'b'])
  const hardRemoveIdx = commits.findIndex(c => c[0] === 'hardRemove')
  const barrierIdx = commits.findIndex(c => c[0] === 'historyBarrier')
  assert.ok(hardRemoveIdx >= 0, 'hardRemove committed')
  assert.ok(barrierIdx > hardRemoveIdx, 'historyBarrier only after the rows are really gone')
  assert.ok(!commits.some(c => c[0] === 'historyClear'), 'the purge does NOT wipe the whole undo/redo stack')
})

test('purgeIds does not clear history when every hardDelete failed', async () => {
  const commits = []
  dbHandler = () => Promise.reject(new Error('db down'))
  await todoActions.purgeIds.call({}, { commit: (t, p) => commits.push([t, p]), dispatch: async () => ({}), rootState: {} }, ['a'])
  assert.equal(commits.some(c => c[0] === 'historyClear' || c[0] === 'historyBarrier'), false)
  assert.equal(commits.some(c => c[0] === 'hardRemove'), false)
})

test('purgeAllRecycle re-baselines history after emptying the bin (barrier, no whole-stack wipe)', async () => {
  const commits = []
  const state = { recycleList: [row('a', { delete: true }), row('b', { delete: true })] }
  await todoActions.purgeAllRecycle.call({}, { commit: (t, p) => commits.push([t, p]), dispatch: async () => ({}), state })
  const hardRemoveIdx = commits.findIndex(c => c[0] === 'hardRemove')
  const barrierIdx = commits.findIndex(c => c[0] === 'historyBarrier')
  assert.ok(hardRemoveIdx >= 0)
  assert.ok(barrierIdx > hardRemoveIdx, 'historyBarrier strictly after hardRemove')
  assert.ok(!commits.some(c => c[0] === 'historyClear'), 'the bulk purge does NOT wipe the whole undo/redo stack')
})

// ---- #3 break the 400ms merge window ----
test('toggleComplete breaks the undo merge after the update lands', async () => {
  const commits = []
  const t = row('a', { complete: false })
  const ctx = {
    state: { todoList: [t] },
    commit: (ty, p) => commits.push([ty, p]),
    dispatch: async (type, payload) => {
      assert.equal(type, 'updateTodoFields')
      return { ok: true }
    },
    rootState: { settings: {}, auth: { user: { userId: 'u' } } }
  }
  await todoActions.toggleComplete.call({}, ctx, t)
  assert.equal(commits.some(c => c[0] === 'historyBreakMerge'), true)
})

test('restoreFromRecycle breaks the undo merge after the restore lands', async () => {
  const commits = []
  const ctx = {
    commit: (ty, p) => commits.push([ty, p]),
    dispatch: async () => ({ ok: true })
  }
  await todoActions.restoreFromRecycle.call({}, ctx, row('a'))
  assert.equal(commits.some(c => c[0] === 'historyBreakMerge'), true)
})

test('reorderTodos breaks the undo merge and de-proxies the upsertMany batch', async () => {
  const commits = []
  const offsets = new Proxy([3], {})
  const live = row('a', { taskSort: 2, reminderOffsets: offsets })
  const fakeThis = { state: { todo: { todoList: [live], recycleList: [] } } }
  await todoActions.reorderTodos.call(fakeThis, {
    commit: (t, p) => commits.push([t, p]),
    dispatch: async () => {}
  }, [{ taskId: 'a', taskSort: 9 }])
  const up = dbCalls.find(c => c[0] === 'upsertMany')
  assert.ok(up, 'upsertMany issued')
  assert.doesNotThrow(() => structuredClone(up[1]), 'batch must be cloneable (no proxy residue)')
  assert.equal(up[1][0].taskSort, 9)
  assert.equal(up[1][0].reminderOffsets[0], 3)
  assert.equal(commits.some(c => c[0] === 'historyBreakMerge'), true)
})

// ---- #4 quit-flush failure requeue ----
test('flushPendingUpserts keeps failed entries queued and replays them on the next flush', async () => {
  // maint-d7: failed entries NEVER leave the queue (splice-on-success only), so a failed entry
  // survives ANY number of failed flushes — previously the requeue lived in the Promise.all
  // aggregate callback, which never ran if the process exited first (permanent loss).
  dbHandler = () => Promise.reject(new Error('ipc down at quit'))
  safeUpsert(row('a', { taskContent: 'keep' }))
  await new Promise(r => setTimeout(r, 20)) // let the initial safeUpsert attempt fail
  assert.equal(pendingUpserts.length, 1, 'failed initial write stays queued')
  flushPendingUpserts() // quit flush, also failing
  await new Promise(r => setTimeout(r, 20))
  assert.equal(pendingUpserts.length, 1, 'failed flush does not drop the entry')
  // next flush succeeds
  dbHandler = op => { dbCalls.push([op]); return Promise.resolve(null) }
  flushPendingUpserts()
  await waitFor(() => pendingUpserts.length === 0)
})

// ---- #6 habits records normalization ----
test('normalizeHabitRecords backfills missing records maps', () => {
  const habits = [{ id: 'h1', name: 'no-records' }, { id: 'h2', records: null }, { id: 'h3', records: { '2026-01-01': true } }, null]
  normalizeHabitRecords(habits)
  assert.deepEqual(habits[0].records, {})
  assert.deepEqual(habits[1].records, {})
  assert.deepEqual(habits[2].records, { '2026-01-01': true })
})

test('replaceAll (DB restore path) normalizes habits missing records', () => {
  const s = { habits: [], moments: [], savedAt: 0 }
  habitsMutations.replaceAll(s, { habits: [{ id: 'h1', name: 'old backup' }], moments: [], savedAt: 99 })
  assert.deepEqual(s.habits[0].records, {})
})

// ---- #7/#8 taskMenu backfill ----
function backfillCommit (promptValue) {
  const commits = []
  const task = row('task-12345678', { taskContent: 'My Task' })
  const vm = {
    $t: k => k,
    $store: {
      state: { todo: { todoList: [task] }, tomato: {} },
      commit: (ty, p) => commits.push([ty, p]),
      dispatch: async () => {}
    },
    $message: { success: () => {}, warning: () => {} },
    $prompt: () => Promise.resolve({ value: promptValue })
  }
  const menu = buildTaskMenu(vm, task, {}, [])
  // D6 (2026-10-22): the pomodoro item now owns the 'timer' glyph; backfill moved to 'plus'
  const item = menu.find(i => i.icon === 'plus')
  assert.ok(item, 'backfill menu item present')
  return Promise.resolve(item.fn()).then(() => commits)
}

test('backfill dateKey derives from endTime (DB re-derives from endTime, never from startTs)', async () => {
  const commits = await backfillCommit('25')
  const rec = commits.find(c => c[0] === 'tomato/addRecord')[1]
  const endTime = rec.endTime
  assert.equal(rec.dateKey, ymdOf(endTime))
  // cross-midnight backfill: startTs on the previous day must NOT leak into dateKey
  const startTs = endTime - rec.focusDuration * 60000
  if (ymdOf(startTs) !== ymdOf(endTime)) {
    assert.notEqual(rec.dateKey, ymdOf(startTs))
  }
})

// [maint-0925 A14] the silent clamp-to-600 contract was replaced: over-limit input is rejected
// with an explicit hint toast (silent clamping dropped the tail of any focus > 4h... and then the
// 600 cap itself was quiet). The id shape is asserted on an at-cap 600 instead.
test('backfill id shape matches the CLI contract; at-cap 600 accepted', async () => {
  // W87-F1 re-contract: a backfill whose window crosses midnight now books the real clamped
  // window, so this at-cap pin must freeze the clock mid-afternoon or it is time-of-day dependent.
  const realNow8 = Date.now
  Date.now = () => startOfDayTs(new Date()) + 14 * 3600000 // 14:00 today; 600min back = 04:00 today, no midnight crossing
  let commits
  try { commits = await backfillCommit('600') } finally { Date.now = realNow8 }
  const rec = commits.find(c => c[0] === 'tomato/addRecord')[1]
  assert.equal(rec.focusDuration, 600, 'the cap itself is accepted')
  // D27: full taskId (the slice(-8) twin-mint collision is fixed in taskMenu.js, matching the CLI)
  // W25: taskMenu mints carry the same random salt tail as DayRail/TaskAccountModal (same-minute
  // same-length double backfill is a legal scenario and must not be deduped away)
  assert.match(rec.tomatoId, /^tmt_m_\d+_600_task-12345678[a-z0-9]{0,6}$/, 'id = tmt_m_<startTs>_<minutes>_<full taskId><optional salt>')
})

test('backfill input above FOCUS_MAX_MINUTES is rejected with a hint, no record minted', async () => {
  const warns = []
  const commits = []
  const task = row('task-12345678', { taskContent: 'My Task' })
  const vm = {
    $t: k => k,
    $store: {
      state: { todo: { todoList: [task] }, tomato: {} },
      commit: (ty, p) => commits.push([ty, p]),
      dispatch: async () => {}
    },
    $message: { success: () => {}, warning: m => warns.push(m) },
    $prompt: () => Promise.resolve({ value: '9999' })
  }
  const menu = buildTaskMenu(vm, task, {}, [])
  const item = menu.find(i => i.icon === 'plus')
  await item.fn()
  assert.deepEqual(commits, [], 'no record for over-limit input')
  assert.equal(warns.length, 1, 'explicit hint instead of a silent clamp')
})

test('backfill without a task uses the free-slot id suffix', async () => {
  const commits = []
  const task = { taskId: '', taskContent: '', delete: false }
  const vm = {
    $t: k => k,
    $store: {
      state: { todo: { todoList: [task] }, tomato: {} },
      commit: (ty, p) => commits.push([ty, p]),
      dispatch: async () => {}
    },
    $message: { success: () => {} },
    $prompt: () => Promise.resolve({ value: '25' })
  }
  const menu = buildTaskMenu(vm, task, {}, [])
  const item = menu.find(i => i.icon === 'plus')
  await item.fn()
  const rec = commits.find(c => c[0] === 'tomato/addRecord')[1]
  assert.match(rec.tomatoId, /^tmt_m_\d+_25_free[a-z0-9]{0,6}$/, 'free-slot id + optional W25 salt tail')
  assert.equal(rec.focusTaskId, '')
})
