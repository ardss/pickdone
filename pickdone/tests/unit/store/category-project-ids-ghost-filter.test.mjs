/**
 * category/init legacy project-id ghost gate regression:
 * the legacy PROJECT_IDS blob is no longer unioned into state.projectIds verbatim — it is
 * intersected against ids that still exist somewhere (live category rows + in-retention LS
 * tombstones). A ghost id (category hard-purged, or a blob written by an older/CLI client)
 * used to live in state.projectIds forever: loadProjectMeta burned 3 meta reads + a milestone
 * load per ghost on every startup, and projectV2/recoverLegacy minted durable prj_legacy_<ghost>
 * records with zero members. Soft-deleted (tombstoned) ids must STAY — they can still be
 * unmarked/recovered in-app.
 * Run: node --test tests/unit/store/category-project-ids-ghost-filter.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

const LS = {}
globalThis.localStorage = {
  getItem: k => (k in LS ? LS[k] : null),
  setItem: (k, v) => { LS[k] = String(v) },
  removeItem: k => { delete LS[k] }
}
const DAY = 86400000
const liveRows = [{ categoryId: 100, categoryName: 'Live', delete: false }]
LS.categoryState = JSON.stringify({ list: [
  { categoryId: 200, categoryName: 'FreshTombstone', delete: true, deletedAt: Date.now() - 2 * DAY }
] })
// 100 live, 200 soft-deleted-but-recoverable, 300 + 400 ghosts (no row, no tombstone)
const blob = ['100', '200', '300', '400']
const keyOf = params => (Array.isArray(params) ? params[0] : params) // dbCall passes bare meta keys
globalThis.window = { location: { hash: '' }, todoAPI: {
  dbCall: async (op, params) => {
    if (op === 'getAllCategories') return liveRows
    if (op === 'getMeta') return keyOf(params) === 'projectCategoryIds' ? JSON.stringify(blob) : null
    return { accepted: 1 }
  },
  getMetaMany: async keys => keys.map(k => ({ key: k, value: null }))
} }

const mod = await import('../../../renderer/js/store/category.js')
const store = mod.default

function makeCtx () {
  const state = { list: [], projectIds: [], projectMeta: {} }
  const ctx = {
    state,
    rootState: { settings: { recycleBinAutoDeleteDays: 30 } },
    commit (type, payload) {
      if (type === 'setListFromDb') state.list = payload
      if (type === 'setProjectIds') state.projectIds = payload
    }
  }
  const thisStore = { dispatch: () => Promise.resolve() }
  return { state, run: () => store.actions.init.call(thisStore, ctx) }
}

test('ghost ids in the legacy project blob are filtered out of projectIds on init', async () => {
  const { state, run } = makeCtx()
  await run()
  assert.ok(!state.projectIds.includes(300), 'hard-purged ghost id 300 is dropped (pre-fix: kept forever)')
  assert.ok(!state.projectIds.includes(400), 'stale-tombstone ghost id 400 is dropped')
})

test('live and soft-deleted (recoverable) ids from the blob survive the intersection', async () => {
  const { state, run } = makeCtx()
  await run()
  assert.deepEqual(state.projectIds.map(Number).sort(), [100, 200], 'live id 100 stays and fresh-tombstone id 200 stays (still unmarkable)')
})

test('a per-category project flag still unions a live row id even when absent from the blob', async () => {
  globalThis.window.todoAPI.getMetaMany = async keys => keys.map(k => ({ key: k, value: k === 'projectCategoryFlag:100' ? '1' : null }))
  globalThis.window.todoAPI.dbCall = async (op, params) => {
    if (op === 'getAllCategories') return liveRows
    if (op === 'getMeta') return keyOf(params) === 'projectCategoryIds' ? JSON.stringify([]) : null
    return { accepted: 1 }
  }
  const { state, run } = makeCtx()
  await run()
  assert.deepEqual(state.projectIds, [100], 'per-cat flag union for a live row still works')
})
