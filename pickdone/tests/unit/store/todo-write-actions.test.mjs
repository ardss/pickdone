/*
 * Unit tests for renderer/js/store/todo.js write actions and derived getters — the seams the
 * existing store suites leave uncovered, driven through the module's own actions/mutations with
 * an injected Vuex context and a stubbed window.todoAPI. Pins real contracts: the byCategory
 * bucket memo (same-array identity while unchanged, rebuild on an in-place categoryId move,
 * the shared EMPTY_ROWS for unknown ids), the views day-grouping getter, addTodo's
 * dayOverride-only todoTime convergence, the reorder/deleteTodosMany putMany failure path
 * (the batch stays queued and the quit-flush replay lands it), deleteTodosMany's getById
 * resolution of a memory-miss id plus the surfaced notFound ids, restoreFromRecycle's
 * REPEAT_TWIN_EXISTS repeat-twin guard and its read-failure fallback (restore proceeds, the
 * UNIQUE index backstops), the dangling repeatId strip versus the keep-the-chain-on-read-error
 * discipline, and undo/redo round-tripping an edit through the whole-table snapshots.
 * Run: node --test tests/unit/store/todo-write-actions.test.mjs
 */
import '../../support/shims.mjs'
import { test, beforeEach, afterEach } from 'vitest'
import assert from 'node:assert/strict'
import todo, { _testInternals } from '../../../renderer/js/store/todo.js'
import { snapshotString } from '../../../renderer/js/store/helpers/snapshotString.js'
import { dayStart } from '../../../renderer/js/utils/todayBounds.js'

const tick = (ms = 5) => new Promise(r => setTimeout(r, ms))

/** Per-op behavior config + a record of every op the store attempted. */
const stubs = { ops: [], getAll: [], getById: {}, meta: () => null, queryTodos: () => [], planAll: [], fail: {}, criticalWrites: [] }

function installBridge () {
  globalThis.window.todoAPI = {
    dbCall: async (op, params) => {
      stubs.ops.push([op, params])
      const f = stubs.fail[op]
      if (f) throw typeof f === 'function' ? f(params) : f
      if (op === 'getAll') return stubs.getAll
      if (op === 'getById') return stubs.getById[params] || null
      if (op === 'getMeta') return stubs.meta(params)
      if (op === 'queryTodos') return stubs.queryTodos(params)
      if (op === 'planAll') return stubs.planAll
      return {}
    },
    writeCriticalStateBackup: async blob => { stubs.criticalWrites.push(blob.length) },
    onAppQuittingFlush: () => {}
  }
}

let root, s
const dispatches = [] // every dispatch, including cross-module ones that are recorded not executed
function freshState () {
  s = todo.state()
  root = {
    state: {
      todo: s,
      settings: { newTodoCategoryId: 7, newTodoDefaultSort: 'top', isCompleteWithSubtasks: true },
      auth: { user: { userId: 1 } },
      tomato: { attachTodo: null },
      ui: {}
    }
  }
  return s
}

/** Run a real action the way Vuex would: `this` is the root store (actions read this.state.todo),
 *  the ctx carries the module state, and commit/dispatch resolve bare names inside the module. */
function run (name, payload) {
  const bare = t => String(t).includes('/') ? String(t).split('/')[1] : String(t)
  const ctx = {
    state: s,
    rootState: root.state,
    commit: (type, p) => { const m = todo.mutations[bare(type)]; if (m) m(s, p) },
    dispatch: async (type, p, opts) => {
      dispatches.push([type, p, opts])
      const a = todo.actions[bare(type)]
      if (a) return a.call(root, { state: s, rootState: root.state, commit: ctx.commit, dispatch: ctx.dispatch }, p)
      return { unrouted: type } // cross-module dispatches are recorded, not executed
    }
  }
  return todo.actions[name].call(root, ctx, payload)
}

function wipeLs () {
  const n = globalThis.localStorage.length
  for (let i = n - 1; i >= 0; i--) {
    const k = globalThis.localStorage.key(i)
    if (k != null) globalThis.localStorage.removeItem(k)
  }
}

beforeEach(() => {
  wipeLs()
  freshState()
  dispatches.length = 0
  stubs.ops.length = 0
  stubs.criticalWrites.length = 0
  stubs.getAll = []
  stubs.getById = {}
  stubs.meta = () => null
  stubs.queryTodos = () => []
  stubs.planAll = []
  stubs.fail = {}
  _testInternals.pendingUpserts.length = 0 // the retry queue is module state: reset between tests
  installBridge()
})

afterEach(async () => {
  await tick(20) // let safeUpsert's fire-and-forget writes and chip-sync microtasks settle
  _testInternals.pendingUpserts.length = 0
  delete globalThis.window.todoAPI
})

const upserts = () => stubs.ops.filter(([op]) => op === 'upsert')
const upsertManys = () => stubs.ops.filter(([op]) => op === 'upsertMany')

test('byCategory buckets once, keeps array identity while unchanged, and rebuilds after an in-place move', () => {
  const r1 = { taskId: 'r1', categoryId: 1 }
  const r2 = { taskId: 'r2', categoryId: 1 }
  const r3 = { taskId: 'r3', categoryId: 2 }
  s.todoList = [r1, r2, r3]
  const byCat = todo.getters.byCategory(s)
  const first = byCat(1)
  assert.deepEqual(first, [r1, r2])
  assert.equal(byCat(1), first, 'an unchanged table returns the SAME bucket array (the W62 memo)')
  assert.equal(byCat(999), byCat(888), 'unknown ids share the one shared EMPTY_ROWS')
  r1.categoryId = 2 // rows are edited IN PLACE — a reference-only cache would serve stale buckets
  assert.deepEqual(byCat(1), [r2], 'the moved row leaves its old bucket')
  assert.deepEqual(byCat(2), [r1, r3], 'the bucket rebuild picks up the new membership in table order')
  assert.deepEqual(todo.getters.activeList(s), [r1, r2, r3])
  r2.delete = true
  assert.deepEqual(todo.getters.activeList(s), [r1, r3], 'activeList drops deleted rows')
})

test('views getter derives the day groups from state and settings', () => {
  const today = dayStart(Date.now())
  s.todoList = [
    { taskId: 't1', dayStart: today, complete: false, delete: false },
    { taskId: 't2', dayStart: 0, complete: false, delete: false },
    { taskId: 't3', dayStart: today, complete: true, completedAt: Date.now(), delete: false }
  ]
  s.recycleList = [{ taskId: 'g1', delete: true, deletedAt: 5 }]
  const v = todo.getters.views(s, todo.getters, { settings: {} })
  assert.deepEqual(v.todayTodoList.map(t => t.taskId), ['t1'])
  assert.deepEqual(v.todayDoneList.map(t => t.taskId), ['t3'], 'a task completed today groups by completion time, not due date')
  assert.deepEqual(v.todoBox.map(t => t.taskId), ['t2'], 'an undated incomplete row lands in the todo-box group')
  assert.deepEqual(v.recycleBin.map(t => t.taskId), ['g1'])
})

test('addTodo: a dayOverride-only add derives the converging todoTime (local midnight of that day)', async () => {
  const d = dayStart(Date.now())
  const t = await run('addTodo', { todoContent: '  planned  ', dayOverride: d })
  await tick()
  assert.equal(t.dayStart, d, 'dayOverride is authoritative for dayStart')
  assert.equal(t.todoTime, dayStart(d), 'the derived todoTime converges to that day local midnight (W8 fix)')
  assert.equal(t.taskContent, 'planned', 'content is trimmed')
  assert.equal(t.categoryId, 7, 'the category default comes from the settings module')
  assert.equal(s.recentlyAddedTaskId, t.taskId)
  const up = upserts()[0]
  assert.equal(up[1].taskId, t.taskId, 'the row was persisted through the todo.put command door')
})

test('reorderTodos: a failed putMany stays queued and the quit-flush replay lands it', async () => {
  s.todoList = [
    { taskId: 'a', taskSort: 10, updateTime: 1, delete: false },
    { taskId: 'b', taskSort: 20, updateTime: 1, delete: false }
  ]
  stubs.fail.upsertMany = new Error('db busy')
  await run('reorderTodos', [{ taskId: 'a', taskSort: 5 }])
  await tick()
  assert.equal(s.todoList.find(t => t.taskId === 'a').taskSort, 5, 'memory is re-sorted optimistically')
  const q = _testInternals.pendingUpserts
  assert.equal(q.length, 1, 'the whole batch is queued, not dropped')
  assert.equal(q[0].op, 'upsertMany')
  assert.deepEqual(q[0].params.map(r => r.taskId), ['a'])
  stubs.fail.upsertMany = null
  const opsBefore = upsertManys().length
  await _testInternals.flushPendingUpserts()
  await tick()
  assert.equal(upsertManys().length, opsBefore + 1, 'the replay re-sent the batch')
  assert.equal(q.length, 0, 'success removes the entry from the retry queue')
})

test('deleteTodosMany: a memory-miss id resolves via getById and joins the batch; a true miss is surfaced', async () => {
  const live1 = { taskId: 'a1', taskContent: 'one', delete: false, updateTime: 1, dayStart: 0 }
  const live2 = { taskId: 'a2', taskContent: 'two', delete: false, updateTime: 1, dayStart: 0 }
  s.todoList = [live1, live2]
  stubs.getById.peer1 = { taskId: 'peer1', taskContent: 'peer row', delete: false, updateTime: 2, dayStart: 0 }
  root.state.tomato.attachTodo = { taskId: 'a1' }
  const ids = await run('deleteTodosMany', [{ taskId: 'a1' }, { taskId: 'ghost' }, { taskId: 'peer1' }])
  await tick()
  assert.deepEqual(ids, ['a1', 'peer1'], 'the ghost id is excluded; the getById-resolved peer joins the batch')
  assert.equal(s.recycleList.find(t => t.taskId === 'peer1').delete, true, 'the peer row was hydrated into memory and binned')
  assert.equal(s.todoList.length, 1, 'the found live rows left the active table')
  assert.equal(upsertManys().length, 1, 'ONE putMany for the whole batch')
  const batch = upsertManys()[0][1]
  assert.deepEqual(batch.map(r => r.taskId), ['a1', 'peer1'])
  assert.ok(batch.every(r => r.version === 0 && r.status === 'delete' && !('deleting' in r)),
    'version resets to 0 (re-delete must re-enter sync) and the local-dialect deleting flag is stripped')
  assert.equal(s.undoStack.length, 1, 'exactly ONE pre-batch history snapshot (one undo step for the whole batch)')
  assert.deepEqual(upserts(), [], 'single-row upsert is never used for the batch')
  const detach = dispatches.find(([type]) => type === 'tomato/attach')
  assert.ok(detach, 'the focus-bound row detaches the tomato timer')
  assert.equal(detach[1], null)
  assert.equal(detach[2] && detach[2].root, true)
})

test('deleteTodosMany: a failed putMany also queues the batch for the quit-flush replay', async () => {
  const live = { taskId: 'b1', taskContent: 'x', delete: false, updateTime: 1, dayStart: 0 }
  s.todoList = [live]
  stubs.fail.upsertMany = new Error('db busy')
  await run('deleteTodosMany', [{ taskId: 'b1' }])
  await tick()
  assert.equal(s.recycleList.length, 1, 'memory moved the row to the bin before the write')
  assert.equal(_testInternals.pendingUpserts.length, 1, 'the delete batch is queued, not dropped')
  assert.equal(_testInternals.pendingUpserts[0].op, 'upsertMany')
  stubs.fail.upsertMany = null
  const before = upsertManys().length
  await _testInternals.flushPendingUpserts()
  await tick()
  assert.equal(upsertManys().length, before + 1)
  assert.equal(_testInternals.pendingUpserts.length, 0)
})

test('restoreFromRecycle: a live repeat twin on the same day cancels the restore with REPEAT_TWIN_EXISTS', async () => {
  const binned = { taskId: 'y', repeatId: 'rid1', dayStart: 2000000000000, delete: true, updateTime: 5, deletedAt: 6 }
  s.recycleList = [binned]
  stubs.queryTodos = p => (p.deleted === 0 && p.repeatId === 'rid1') ? [{ taskId: 'twin', dayStart: p.dayStartFrom }] : []
  await assert.rejects(
    () => run('restoreFromRecycle', { taskId: 'y', repeatId: 'rid1' }),
    e => e.code === 'REPEAT_TWIN_EXISTS',
    'the structured cancel reaches every restore caller error toast')
  assert.equal(binned.delete, true, 'the row stays binned')
  assert.equal(upserts().length, 0, 'no write was attempted')
})

test('restoreFromRecycle: a twin-query read failure does not block the restore; a GCed rule strips the dangling repeatId', async () => {
  const binned = { taskId: 'y', repeatId: 'rid2', dayStart: 2000000000000, delete: true, updateTime: 5, deletedAt: 6 }
  s.recycleList = [binned]
  stubs.fail.queryTodos = new Error('db busy') // the UNIQUE index backstops; restore is explicit user intent
  // stubs.meta stays () => null: the repeatRule meta is absent — the rule was GCed
  const r = await run('restoreFromRecycle', { taskId: 'y', repeatId: 'rid2' })
  await tick()
  assert.equal(r.delete, false)
  const live = s.todoList.find(t => t.taskId === 'y')
  assert.ok(live, 'the row moved back into the active table')
  assert.equal(live.repeatId, null, 'a rule-less repeatId would silently kill the chain on the next completion — stripped')
  assert.equal(upserts().length, 2, 'the restore patch and the repeatId strip patch both persisted')
})

test('restoreFromRecycle: a repeatRule meta READ FAILURE keeps the repeat chain', async () => {
  const binned = { taskId: 'z', repeatId: 'rid3', dayStart: 2000000000000, delete: true, updateTime: 5, deletedAt: 6 }
  s.recycleList = [binned]
  stubs.fail.queryTodos = new Error('db busy')
  stubs.meta = k => { if (k === 'repeatRule:rid3') throw new Error('meta bridge jitter'); return null }
  await run('restoreFromRecycle', { taskId: 'z', repeatId: 'rid3' })
  await tick()
  const live = s.todoList.find(t => t.taskId === 'z')
  assert.equal(live && live.repeatId, 'rid3', 'a failed read is NOT a GCed rule — the chain survives')
  assert.equal(upserts().length, 1, 'no strip patch was written')
})

test('undo then redo round-trips an edit through the whole-table snapshots', async () => {
  const a = { taskId: 'a', taskContent: 'draft', priority: 1, updateTime: 100, dayStart: 0, delete: false }
  s.todoList = [a]
  stubs.getAll = [{ taskId: 'a', updateTime: 100 }] // the durable store knows the row (purged-generation guard must not drop it)
  const ctx = {
    state: s,
    commit: (type, p) => { const m = todo.mutations[type]; if (m) m(s, p) },
    dispatch: async (type, p) => {
      const act = todo.actions[type]
      if (act) return act.call(root, { state: s, rootState: root.state, commit: ctx.commit, dispatch: ctx.dispatch }, p)
      return { unrouted: type, p }
    }
  }
  // the store's subscribeAction before-hook pushes this for every HISTORY_ACTION
  ctx.commit('historyPush', snapshotString(s.todoList, s.recycleList))
  await todo.actions.updateTodoFields.call(root, { state: s, rootState: root.state, commit: ctx.commit, dispatch: ctx.dispatch }, { taskId: 'a', patch: { priority: 2 } })
  assert.equal(s.todoList[0].priority, 2)
  const u = await todo.actions.undo.call(root, ctx)
  assert.equal(u.ok, true)
  assert.equal(u.label, 'draft', 'the undo toast label reuses the diff result')
  assert.equal(s.todoList[0].priority, 1, 'undo restored the pre-edit snapshot')
  assert.equal(s.undoStack.length, 0)
  assert.equal(s.redoStack.length, 1)
  const r = await todo.actions.redo.call(root, ctx)
  assert.equal(r.ok, true)
  assert.equal(s.todoList[0].priority, 2, 'redo reapplies the edit')
  assert.equal(s.undoStack.length, 1, 'redo pushes the intermediate state back as an undo point')
  await tick()
  const written = upserts().map(([, row]) => row.priority)
  assert.ok(written.includes(1), 'undo persisted the restored row (memory and store converge)')
  assert.ok(written.includes(2), 'redo persisted the reapplied row')
})

test('undo with a corrupt top snapshot disposes only the unreadable entry', async () => {
  const a = { taskId: 'a', taskContent: 'keep', updateTime: 1, dayStart: 0, delete: false }
  s.todoList = [a]
  const ctx = {
    state: s,
    commit: (type, p) => { const m = todo.mutations[type]; if (m) m(s, p) },
    dispatch: async () => { return {} }
  }
  const validSnap = snapshotString(s.todoList, s.recycleList)
  ctx.commit('historyPush', validSnap)
  ctx.commit('historyBreakMerge') // escape the 400ms merge window so the corrupt push actually stacks
  ctx.commit('historyPush', '{corrupt') // parse-before-pop: the newer step must not take the older one down
  const u = await todo.actions.undo.call(root, ctx)
  assert.equal(u, false, 'a corrupt step reports no-op instead of throwing')
  assert.deepEqual(s.undoStack, [validSnap], 'the corrupt entry is disposed, the older step stays reachable')
  const u2 = await todo.actions.undo.call(root, ctx)
  assert.equal(u2.ok, true, 'the older (valid) step still undoes')
  assert.equal(s.undoStack.length, 0)
})
