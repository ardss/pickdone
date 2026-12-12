/**
 * projectV2 store — the identity/membership paths the archive tests don't reach:
 *   - create: mints a fresh 'prj_'-suffixed id via crypto.randomUUID (makeId), puts the verified
 *     record through the meta bus, refreshes the in-memory list; duplicate names are rejected
 *   - assign: a task must exist live, the project must exist+active (findProject); assigning
 *     puts the taskProject meta row, unassigning deletes it and verifies the delete landed
 *   - getters: all/byId/forTask/tasksOf over the replaced state (archived rows invisible)
 *   - failed: the mutation records the refresh failure reason
 * Storage is an in-memory Map behind the same window.commands / window.todoAPI seams the
 * production bridge uses — no disk, no IPC.
 * Run: node --test tests/unit/renderer/project-v2-create-assign-getters.test.mjs
 */
import { test, beforeEach, afterEach } from 'vitest'
import assert from 'node:assert/strict'
import projectV2 from '../../../renderer/js/store/projectV2.js'
import { PROJECT_V2_PREFIX, TASK_PROJECT_V2_PREFIX } from '../../../shared/project-v2.mjs'

const meta = new Map()

beforeEach(() => meta.clear())

const savedWindow = { commands: globalThis.window && globalThis.window.commands, todoAPI: globalThis.window && globalThis.window.todoAPI }
afterEach(() => {
  if (!globalThis.window) globalThis.window = {}
  globalThis.window.commands = savedWindow.commands
  globalThis.window.todoAPI = savedWindow.todoAPI
})

/** The same bridge shape the archive tests use: command-bus writes + dbCall reads over one Map. */
function bridge () {
  if (!globalThis.window) globalThis.window = {}
  globalThis.window.commands = {
    commit: async (kind, verb, payload) => {
      assert.equal(kind, 'meta')
      if (verb === 'put') meta.set(payload[0], payload[1])
      else if (verb === 'delete') meta.delete(payload)
      else throw Error('UNEXPECTED_VERB:' + verb)
      return { results: [true], failedIndex: -1 }
    }
  }
  globalThis.window.todoAPI = {
    dbCall: async (op, key) => {
      if (op === 'projectV2Keys') return [...meta.keys()]
      if (op === 'getMeta') return meta.get(key) ?? null
      throw Error('UNEXPECTED_DB_OP:' + op)
    },
    getMetaMany: async keys => keys.map(key => ({ key, value: meta.get(key) ?? null }))
  }
}

function fixture ({ projects = [], taskProjects = {}, todoList = [] } = {}) {
  bridge()
  // seeded projects must ALSO be durable: refresh() rebuilds the in-memory list from meta
  for (const p of projects) meta.set(PROJECT_V2_PREFIX + p.projectId, JSON.stringify(p))
  for (const [tid, pid] of Object.entries(taskProjects)) meta.set(TASK_PROJECT_V2_PREFIX + tid, pid)
  const state = projectV2.state()
  Object.assign(state, { projects, taskProjects })
  const commit = (action, payload) => projectV2.mutations[action](state, payload)
  const rootState = {
    category: { list: [{ categoryId: 99, categoryName: 'Legacy', delete: false }] },
    todo: { todoList }
  }
  const dispatch = (action, payload) => projectV2.actions[action]({ state, commit, dispatch, rootState }, payload)
  return { state, commit, dispatch, rootState }
}

const sample = (projectId, name, deleted) => ({
  schemaVersion: 1, projectId, name, status: 'active', deleted: !!deleted, origin: 'native-project-v2'
})

/* ---------- failed + getters ---------- */

test('failed records the refresh failure reason on state', () => {
  const x = fixture()
  assert.equal(x.state.error, null)
  projectV2.mutations.failed(x.state, 'ipc bridge down')
  assert.equal(x.state.error, 'ipc bridge down', 'the reason is surfaced for the projects page')
})

test('getters: all/byId hide archived rows; forTask and tasksOf read the membership map', () => {
  const live = sample('prj_live1', 'Live', false)
  const archived = sample('prj_arch1', 'Archived', true)
  const x = fixture({
    projects: [live, archived],
    taskProjects: { tid_a: 'prj_live1', tid_b: 'prj_arch1', tid_gone: 'prj_missing' }
  })
  assert.deepEqual(projectV2.getters.all(x.state).map(p => p.projectId), ['prj_live1'], 'archived rows are not listed')
  assert.equal(projectV2.getters.byId(x.state)('prj_live1'), live, 'byId returns the live record')
  assert.equal(projectV2.getters.byId(x.state)('prj_arch1'), null, 'byId hides archived records')
  assert.equal(projectV2.getters.byId(x.state)('prj_nope'), null, 'unknown ids are null, not a throw')
  assert.equal(projectV2.getters.forTask(x.state)('tid_a'), 'prj_live1', 'forTask reads the membership map')
  assert.equal(projectV2.getters.forTask(x.state)('tid_b'), 'prj_arch1', 'forTask reports the raw mapping even for archived projects')
  assert.equal(projectV2.getters.forTask(x.state)('tid_unknown'), null)
  const todoList = [
    { taskId: 'tid_a', delete: false },
    { taskId: 'tid_b', delete: false },
    { taskId: 'tid_del', delete: true }
  ]
  x.state.taskProjects.tid_del = 'prj_live1'
  assert.deepEqual(projectV2.getters.tasksOf(x.state)('prj_live1', todoList).map(t => t.taskId), ['tid_a'],
    'tasksOf skips soft-deleted rows and other projects')
  assert.deepEqual(projectV2.getters.tasksOf(x.state)('prj_live1', null), [], 'a null list is tolerated')
})

/* ---------- create (and makeId) ---------- */

test('create mints a fresh prj id, persists the record and refreshes the list', async () => {
  const x = fixture()
  const entity = await x.dispatch('create', { name: '  Launch  ', color: '#123456' })
  assert.ok(entity.projectId.startsWith('prj_'), 'makeId prefixes prj_')
  assert.match(entity.projectId, /^prj_[0-9a-f]{32}$/, 'the id is a 32-hex uuid without dashes')
  assert.equal(entity.name, 'Launch', 'the name is trimmed')
  assert.equal(entity.status, 'active')
  assert.equal(entity.deleted, false)
  assert.equal(entity.color, '#123456')
  const stored = JSON.parse(meta.get(PROJECT_V2_PREFIX + entity.projectId))
  assert.equal(stored.name, 'Launch', 'the durable record carries the same identity')
  assert.equal(stored.origin, 'native-project-v2')
  assert.deepEqual(x.state.projects.map(p => p.projectId), [entity.projectId], 'refresh() seats the new project in memory')
  assert.equal(x.state.ready, true)
})

test('create applies the default color and rejects duplicate active names', async () => {
  const x = fixture({ projects: [sample('prj_a', 'Alpha', false)] })
  const entity = await x.dispatch('create', { name: 'Beta' })
  assert.equal(entity.color, '#7ac74f', 'the default color when none is passed')
  await assert.rejects(x.dispatch('create', { name: 'alpha' }), /PROJECT_V2_DUPLICATE_NAME/,
    'the duplicate check is NFKC+case-insensitive')
  await assert.rejects(x.dispatch('create', { name: '   ' }), /PROJECT_V2_NAME_INVALID/, 'an empty name is invalid')
})

/* ---------- assign (and findProject) ---------- */

const T = tid => ({ taskId: tid, taskContent: 'task ' + tid, delete: false })

test('assign links a live task to a live project through the taskProject meta row', async () => {
  const x = fixture({ projects: [sample('prj_p1', 'P1', false)], todoList: [T('tid_x1')] })
  await x.dispatch('assign', { taskId: 'tid_x1', projectId: 'prj_p1' })
  assert.equal(meta.get(TASK_PROJECT_V2_PREFIX + 'tid_x1'), 'prj_p1', 'the membership row is durable')
  assert.equal(x.state.taskProjects.tid_x1, 'prj_p1', 'refresh() seats the link in memory')
})

test('assign refuses missing tasks and unknown/archived projects (findProject)', async () => {
  const x = fixture({ projects: [sample('prj_p1', 'P1', false), sample('prj_arch', 'Arch', true)], todoList: [T('tid_x1')] })
  await assert.rejects(x.dispatch('assign', { taskId: 'tid_ghost', projectId: 'prj_p1' }), /PROJECT_V2_TASK_MISSING/,
    'the task must exist live in the todo list')
  await assert.rejects(x.dispatch('assign', { taskId: 'tid_x1', projectId: 'prj_missing' }), /PROJECT_V2_NOT_FOUND/,
    'an unknown project id is rejected')
  await assert.rejects(x.dispatch('assign', { taskId: 'tid_x1', projectId: 'prj_arch' }), /PROJECT_V2_NOT_FOUND/,
    'an archived project cannot take members')
})

test('unassign deletes the membership row and verifies the delete landed', async () => {
  const x = fixture({ projects: [sample('prj_p1', 'P1', false)], todoList: [T('tid_x1')] })
  meta.set(TASK_PROJECT_V2_PREFIX + 'tid_x1', 'prj_p1')
  x.state.taskProjects.tid_x1 = 'prj_p1'
  await x.dispatch('assign', { taskId: 'tid_x1', projectId: null })
  assert.equal(meta.has(TASK_PROJECT_V2_PREFIX + 'tid_x1'), false, 'the meta row is gone')
  assert.equal(x.state.taskProjects.tid_x1, undefined, 'refresh() drops the link from memory')
})

test('unassign fails loudly when the durable delete did not land', async () => {
  const x = fixture({ projects: [], todoList: [T('tid_x1')] })
  // the bridge deletes the row but the read-back lies (a stuck stale read / replication lag)
  globalThis.window.todoAPI.dbCall = async op => (op === 'getMeta' ? 'prj_somewhere' : null)
  await assert.rejects(x.dispatch('assign', { taskId: 'tid_x1', projectId: null }), /PROJECT_V2_UNASSIGN_NOT_VERIFIED/,
    'the delete must be verified before the state refresh')
})
