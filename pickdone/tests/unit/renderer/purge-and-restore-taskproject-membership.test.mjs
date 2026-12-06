/**
 * W80-F4 — project-v2 membership (`pd.taskProject.v2:<taskId>`) lifecycle, behavior tests
 * (real store action cores driven with a fake ctx, same paradigm as f2-repeat-restore-deps).
 *
 * Covered:
 *   [purge] purgeIdsCore drops the purged tasks' membership meta keys (same meta-delete door
 *           as the snapshot/estimate families) — a purged task must not leak an orphan
 *           membership key into every future projectV2Keys backup enumeration.
 *   [purge] purgeAllRecycleCore (whole-bin purge) drops the membership keys too.
 *   [restore] restoreFromRecycle with a TOMBSTONED project record drops the stale membership
 *           key instead of restoring a ghost membership.
 *   [restore] restoreFromRecycle with a LIVE project record keeps the membership key.
 *   [restore] a failed project-record read keeps the membership key (read failure ≠ absence,
 *           same discipline as the dangling-repeatId guard).
 *
 * Run: node --test tests/unit/renderer/purge-and-restore-taskproject-membership.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const todo = (await import('../../../renderer/js/store/todo.js')).default
const todoPurge = (await import('../../../renderer/js/store/helpers/todoPurge.js')).default ||
  (await import('../../../renderer/js/store/helpers/todoPurge.js'))

const MKEY = id => 'pd.taskProject.v2:' + id
const PKEY = id => 'pd.project.v2:' + id
const liveProjectRecord = id => JSON.stringify({ schemaVersion: 1, projectId: id, name: 'Live', status: 'active', deleted: false })
const deadProjectRecord = id => JSON.stringify({ schemaVersion: 1, projectId: id, name: 'Dead', status: 'active', deleted: true })

/** Fake store ctx: records every meta 'deleteMeta' op routed through the command bus
 *  (commandBus falls back to window.todoAPI.dbCall in unit suites) and dispatch calls. */
function makeCtx ({ todoList = [], recycleList = [], dbMeta = {}, hardDeleteResult } = {}) {
  const deletedKeys = []
  const dispatches = []
  const dbCall = async (op, params) => {
    if (op === 'deleteMeta') { deletedKeys.push(params); return true }
    if (op === 'getMeta') return dbMeta[params] != null ? dbMeta[params] : null
    if (op === 'hardDeleteMany') return hardDeleteResult
    if (op === 'queryTodos') return []
    return null
  }
  globalThis.window.todoAPI = {
    dbCall,
    deleteTodoFilesMany: async () => {},
    purgeRecycleBin: async () => recycleList.map(t => t.taskId)
  }
  const dispatch = async (action, payload) => {
    dispatches.push([action, payload])
    if (action === 'writeEventBackup' || action === 'writeCriticalBackup') return true
    if (action === 'updateTodoFields') return Object.assign({ taskId: payload && payload.taskId }, (payload && payload.patch) || {})
    return null
  }
  const ctx = {
    commit: () => {},
    dispatch,
    rootState: { settings: {}, tomato: null, category: { list: [] } },
    state: { todoList, recycleList }
  }
  return { ctx, deletedKeys, dispatches }
}

const binRow = (id, over = {}) => Object.assign({
  taskId: id, taskContent: 'binned', delete: true, complete: false,
  status: 'delete', version: 0, updateTime: 1
}, over)

/* ---------- purge paths ---------- */

test('[W80-F4] purgeIdsCore drops the purged tasks\' pd.taskProject.v2 membership keys', async () => {
  const { ctx, deletedKeys } = makeCtx({ hardDeleteResult: ['tid_p1', 'tid_p2'] })
  const res = await todoPurge.purgeIdsCore(ctx, ['tid_p1', 'tid_p2'])
  assert.deepEqual(res.done.sort(), ['tid_p1', 'tid_p2'], 'both purges succeeded (precondition)')
  assert.ok(deletedKeys.includes(MKEY('tid_p1')), 'membership key of tid_p1 died with the row')
  assert.ok(deletedKeys.includes(MKEY('tid_p2')), 'membership key of tid_p2 died with the row')
})

test('[W80-F4] purgeAllRecycleCore (whole-bin purge) drops the membership keys too', async () => {
  const { ctx, deletedKeys } = makeCtx({ recycleList: [binRow('tid_b1'), binRow('tid_b2')] })
  const ok = await todoPurge.purgeAllRecycleCore(ctx)
  assert.equal(ok, true, 'bin purge succeeded (precondition)')
  assert.ok(deletedKeys.includes(MKEY('tid_b1')), 'membership key of tid_b1 died with the bin')
  assert.ok(deletedKeys.includes(MKEY('tid_b2')), 'membership key of tid_b2 died with the bin')
})

/* ---------- restore path ---------- */

test('[W80-F4] restore with a tombstoned project record drops the stale membership key', async () => {
  const { ctx, deletedKeys } = makeCtx({ dbMeta: { [MKEY('tid_r1')]: 'prj_dead', [PKEY('prj_dead')]: deadProjectRecord('prj_dead') } })
  const r = await todo.actions.restoreFromRecycle.call({ state: ctx.state }, ctx, { taskId: 'tid_r1' })
  assert.ok(r && !r.notFound, 'the restore itself went through (precondition)')
  assert.ok(deletedKeys.includes(MKEY('tid_r1')), 'ghost membership key dropped, not restored verbatim')
})

test('[W80-F4] restore with a live project record keeps the membership key', async () => {
  const { ctx, deletedKeys } = makeCtx({ dbMeta: { [MKEY('tid_r2')]: 'prj_live', [PKEY('prj_live')]: liveProjectRecord('prj_live') } })
  const r = await todo.actions.restoreFromRecycle.call({ state: ctx.state }, ctx, { taskId: 'tid_r2' })
  assert.ok(r && !r.notFound, 'the restore itself went through (precondition)')
  assert.ok(!deletedKeys.includes(MKEY('tid_r2')), 'a live membership must survive the restore untouched')
})

test('[W80-F4] a failed project-record read keeps the membership key (read failure ≠ absence)', async () => {
  const { ctx, deletedKeys } = makeCtx({
    dbMeta: { [MKEY('tid_r3')]: 'prj_x' },
  })
  // wrap: the project-record read throws, the membership read succeeds
  const orig = globalThis.window.todoAPI.dbCall
  globalThis.window.todoAPI.dbCall = async (op, params) => {
    if (op === 'getMeta' && params === PKEY('prj_x')) throw new Error('ipc down')
    return orig(op, params)
  }
  const r = await todo.actions.restoreFromRecycle.call({ state: ctx.state }, ctx, { taskId: 'tid_r3' })
  assert.ok(r && !r.notFound, 'the restore itself went through (precondition)')
  assert.ok(!deletedKeys.includes(MKEY('tid_r3')), 'a read failure must not strip a possibly-valid membership')
})
