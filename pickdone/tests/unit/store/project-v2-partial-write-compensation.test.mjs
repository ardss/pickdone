/**
 * projectV2 partial-write compensation regression (fromCategory / recoverLegacy):
 * these actions are multi-write sequences (mint the project record, then one verifiedPut per
 * task link). A mid-loop failure used to leave the minted record + a SUBSET of task links
 * durable with no compensation, and a retry took the existing-record fast path and stayed
 * half-linked. Contract now: on a per-task failure, best-effort roll back exactly what THIS
 * call made durable (restore prior taskProject values / delete keys that were absent), remove
 * a record freshly minted by this call when no durable link survives, and rethrow the original
 * error. A pre-existing project record is never removed.
 * Run: node --test tests/unit/store/project-v2-partial-write-compensation.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import projectV2 from '../../../renderer/js/store/projectV2.js'

const PK = id => 'pd.project.v2:' + id
const TK = taskId => 'pd.taskProject.v2:' + taskId

function fixture ({ taskProjects = {}, projects = [], failPutKey = null } = {}) {
  const meta = new Map(projects.map(p => [PK(p.projectId), JSON.stringify(p)]))
  for (const [taskId, projectId] of Object.entries(taskProjects)) meta.set(TK(taskId), projectId)
  const failures = []
  globalThis.window = {
    commands: { commit: async (kind, verb, payload) => {
      assert.equal(kind, 'meta')
      if (verb === 'put') {
        const key = payload[0]
        if (key === failPutKey) { failures.push(key); throw Error('PROJECT_V2_WRITE_FAILED:' + key) }
        meta.set(key, payload[1])
      } else if (verb === 'delete') meta.delete(payload)
      else throw Error('UNEXPECTED_VERB:' + verb)
      return { results: [true], failedIndex: -1 }
    } },
    todoAPI: {
      dbCall: async (op, key) => {
        if (op === 'projectV2Keys') return [...meta.keys()]
        if (op === 'getMeta') return meta.get(key) ?? null
        throw Error('UNEXPECTED_DB_OP:' + op)
      },
      getMetaMany: async keys => keys.map(key => ({ key, value: meta.get(key) ?? null }))
    }
  }
  const state = projectV2.state()
  const commit = (action, payload) => projectV2.mutations[action](state, payload)
  const rootState = {
    category: { list: [{ categoryId: 7, categoryName: 'Work', delete: false }], projectIds: [7] },
    todo: { todoList: [
      { taskId: 'tid_one', categoryId: 7, delete: false },
      { taskId: 'tid_two', categoryId: 7, delete: false }
    ] }
  }
  const dispatch = (action, payload) => projectV2.actions[action]({ state, commit, dispatch, rootState }, payload)
  return { meta, state, dispatch, failures }
}

const tasksOf = meta => [...meta.entries()].filter(([k]) => k.startsWith('pd.taskProject.v2:'))

test('fromCategory: a mid-loop failure rolls back all task links and removes the freshly minted record', async () => {
  const x = fixture({ failPutKey: TK('tid_two') })
  await x.dispatch('refresh')
  await assert.rejects(x.dispatch('fromCategory', { categoryId: 7 }), /PROJECT_V2_WRITE_FAILED/)
  assert.deepEqual(tasksOf(x.meta), [], 'both attempted task links are rolled back (pre-fix: t1 stayed half-linked)')
  assert.equal(x.meta.get(PK('prj_legacy_7')), undefined, 'the freshly minted project record is removed (no ghost zero-member project)')
})

test('fromCategory: the archived-record restore fast path still bypasses the write loop entirely', async () => {
  const old = { schemaVersion: 1, projectId: 'prj_legacy_7', name: 'Work', status: 'active', deleted: true, origin: 'native-project-v2' }
  const x = fixture({ projects: [old], failPutKey: TK('tid_two') })
  await x.dispatch('refresh')
  const r = await x.dispatch('fromCategory', { categoryId: 7 })
  assert.equal(r.deleted, false, 'archived linked project is restored through update, no compensation involved')
  assert.equal(x.failures.length, 0, 'the restore fast path never reaches the per-task write loop')
})

test('recoverLegacy: freshly minted record is removed on mid-loop failure and the original error rethrows', async () => {
  const x = fixture({ failPutKey: TK('tid_two') })
  await x.dispatch('refresh')
  await assert.rejects(x.dispatch('recoverLegacy', { legacyCategoryId: 7, name: 'Work Restored' }), /PROJECT_V2_WRITE_FAILED/)
  assert.equal(x.meta.get(PK('prj_legacy_7')), undefined, 'no minted record survives the failure')
  assert.deepEqual(tasksOf(x.meta), [], 'no half-linked task remains')
})

test('recoverLegacy: a pre-existing record is never removed on failure', async () => {
  const old = { schemaVersion: 1, projectId: 'prj_legacy_7', name: 'Work', status: 'active', deleted: false, legacyCategoryId: 7, origin: 'manually-confirmed-legacy-recovery' }
  const x = fixture({ projects: [old], failPutKey: TK('tid_two') })
  await x.dispatch('refresh')
  await assert.rejects(x.dispatch('recoverLegacy', { legacyCategoryId: 7, name: 'Work' }), /PROJECT_V2_WRITE_FAILED/)
  assert.ok(x.meta.get(PK('prj_legacy_7')), 'the pre-existing record stays (compensation is narrow, not destructive)')
  assert.deepEqual(tasksOf(x.meta), [], 'attempted task links are rolled back')
})

test('compensation is skipped entirely when the writes succeed (happy path unchanged)', async () => {
  const x = fixture({})
  await x.dispatch('refresh')
  const r = await x.dispatch('fromCategory', { categoryId: 7 })
  assert.equal(r.linkedTasks, 2)
  assert.deepEqual(tasksOf(x.meta).map(([, v]) => v), ['prj_legacy_7', 'prj_legacy_7'])
  assert.equal(x.failures.length, 0, 'no write failures observed')
})
