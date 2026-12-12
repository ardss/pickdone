/**
 * todoPurge.js (purgeIdsCore & purgeAllRecycleCore) must scrub purged task IDs from native
 * Project V2 milestone blobs (`projectMilestones:prj_<uuid>`) in addition to legacy category
 * milestone blobs (`projectMilestones:<categoryId>`), eliminating phantom linked task counts.
 *
 * Run: node --test tests/unit/store/purge-scrubs-project-v2-milestones.test.mjs
 */
import '../../support/shims.mjs'
import { test, beforeEach } from 'vitest'
import assert from 'node:assert/strict'

const metaStore = new Map()
globalThis.window.location = globalThis.window.location || { hash: '' }
globalThis.window.todoAPI = {
  dbCall: async (op, params) => {
    if (op === 'getMeta') return metaStore.has(params) ? metaStore.get(params) : null
    if (op === 'setMeta') { metaStore.set(params[0], params[1]); return 'ok' }
    if (op === 'deleteMeta') { metaStore.delete(params); return 'ok' }
    if (op === 'hardDeleteMany') return Array.isArray(params) ? params : []
    if (op === 'hardDelete') return true
    return 'ok'
  },
  purgeRecycleBin: async () => true,
  deleteTodoFilesMany: async () => {}
}

const { purgeIdsCore, purgeAllRecycleCore } = await import('../../../renderer/js/store/helpers/todoPurge.js')

beforeEach(() => {
  metaStore.clear()
})

test('purgeIdsCore scrubs purged task ids from native Project V2 milestones and legacy category milestones', async () => {
  metaStore.set('projectMilestones:prj_native_abc123', JSON.stringify([
    { id: 'ms_v2', title: 'V2 Release', date: 1735689600000, taskIds: ['tid_dead', 'tid_live'] }
  ]))
  metaStore.set('projectMilestones:prj_archived_999', JSON.stringify([
    { id: 'ms_arch', title: 'Archived', date: 1735689600000, taskIds: ['tid_dead'] }
  ]))
  metaStore.set('projectMilestones:7', JSON.stringify([
    { id: 'ms_cat', title: 'Legacy Cat', date: 1735689600000, taskIds: ['tid_dead', 'tid_cat_live'] }
  ]))

  const state = {
    todoList: [{ taskId: 'tid_live', delete: false }],
    recycleList: [{ taskId: 'tid_dead', categoryId: 7, delete: true }]
  }
  const ctx = {
    commit: () => {},
    dispatch: async () => true,
    state,
    rootState: {
      tomato: {},
      category: { list: [{ categoryId: 7, delete: false }] },
      projectV2: {
        projects: [
          { projectId: 'prj_native_abc123', name: 'Native V2', deleted: false },
          { projectId: 'prj_archived_999', name: 'Archived V2', deleted: true }
        ]
      }
    }
  }

  const res = await purgeIdsCore(ctx, ['tid_dead'])
  assert.deepEqual(res.done, ['tid_dead'])

  const v2 = JSON.parse(metaStore.get('projectMilestones:prj_native_abc123'))
  assert.deepEqual(v2[0].taskIds, ['tid_live'], 'native Project V2 milestone scrubbed of purged task id')

  const cat = JSON.parse(metaStore.get('projectMilestones:7'))
  assert.deepEqual(cat[0].taskIds, ['tid_cat_live'], 'legacy category milestone still scrubbed')

  const arch = JSON.parse(metaStore.get('projectMilestones:prj_archived_999'))
  assert.deepEqual(arch[0].taskIds, ['tid_dead'], 'deleted/archived project blob left untouched')
})

test('purgeAllRecycleCore scrubs purged task ids from native Project V2 milestones', async () => {
  metaStore.set('projectMilestones:prj_native_xyz789', JSON.stringify([
    { id: 'ms_bulk', title: 'Bulk V2', date: 1735689600000, taskIds: ['tid_bin_1', 'tid_bin_2', 'tid_survive'] }
  ]))

  const state = {
    todoList: [{ taskId: 'tid_survive', delete: false }],
    recycleList: [
      { taskId: 'tid_bin_1', categoryId: 0, delete: true },
      { taskId: 'tid_bin_2', categoryId: 0, delete: true }
    ]
  }
  const ctx = {
    commit: () => {},
    dispatch: async () => true,
    state,
    rootState: {
      tomato: {},
      category: { list: [] },
      projectV2: {
        projects: [{ projectId: 'prj_native_xyz789', name: 'Native Bulk', deleted: false }]
      }
    }
  }

  const ok = await purgeAllRecycleCore(ctx)
  assert.equal(ok, true)

  const v2 = JSON.parse(metaStore.get('projectMilestones:prj_native_xyz789'))
  assert.deepEqual(v2[0].taskIds, ['tid_survive'], 'purgeAllRecycleCore scrubs all binned ids from native V2 milestone')
})
