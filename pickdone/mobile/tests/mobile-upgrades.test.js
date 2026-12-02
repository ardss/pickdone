import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openRepository } from '../src/repository.js'
import { classifyFirstScreen } from '../src/firstscreen.js'
import { taskToDto, taskFromDto } from '../src/sync/pair-contract.js'
import { mergePull, planPush } from '../src/sync/sync-cycle.js'
import {
  createDurableSessionStorage,
  createPersistentBridgeClient,
  createBridgeSession
} from '../src/sync/pair-client.js'
import {
  createPomodoroState,
  startFocus,
  pauseTimer,
  resumeTimer,
  tickTimer,
  computeWorkloadSummary
} from '../../shared/cross-platform/pomodoro-engine.mjs'

test('scheduledDay converts YYYYMMDD <-> desktop local-midnight epoch ms across push and pull', async () => {
  const day = 20261203
  const expectedMs = new Date(2026, 11, 3, 0, 0, 0, 0).getTime()

  // Outbound mobile task -> desktop DTO carries epoch ms
  const outDto = taskToDto({
    id: 'sched-1',
    content: 'Ship Android upgrade',
    scheduledDay: day,
    priority: 3,
    estimate: 2,
    projectId: 'prj_alpha',
    subtasks: [{ id: 's1', title: 'Test', done: false }],
    reminders: [{ at: expectedMs + 3600_000 }],
    updatedAt: 1000
  })
  assert.equal(outDto.scheduledDay, expectedMs)
  assert.equal(outDto.priority, 3)
  assert.equal(outDto.estimate, 2)
  assert.equal(outDto.projectId, 'prj_alpha')
  assert.equal(outDto.subtasks.length, 1)
  assert.equal(outDto.reminders.length, 1)

  // Inbound desktop DTO with epoch ms -> mobile row carries YYYYMMDD and lands on Today Zone 1
  const pulledRow = taskFromDto({
    taskId: 'desk-sched-1',
    title: 'Desktop planned task',
    scheduledDay: expectedMs,
    priority: 2,
    estimate: 3,
    projectId: 'prj_alpha',
    updatedAt: Date.now() + 10_000
  })
  assert.equal(pulledRow.scheduledDay, day)

  const repo = await openRepository()
  const { changes } = mergePull({ todos: await repo.rawAll('todos') }, {
    todos: [{ taskId: 'desk-sched-2', title: 'Pulled for today', scheduledDay: expectedMs, updatedAt: Date.now() + 20_000 }]
  })
  for (const ch of changes) await repo.applyPulled(ch.entity, ch.row)
  const stored = (await repo.tasks()).find(t => t.id === 'desk-sched-2')
  assert.equal(stored.scheduledDay, day)

  const cockpit = classifyFirstScreen({ tasks: [stored], episodes: [], conflicts: [], today: day })
  assert.equal(cockpit.push.total, 1)
  assert.equal(cockpit.push.rows[0].id, 'desk-sched-2')
})

test('persistent pairing session survives restart via durable storage and auto-refreshes via /crossplatform/refresh', async () => {
  const localMap = new Map()
  const prefMap = new Map()
  const fakeLocal = {
    getItem: k => (localMap.has(k) ? localMap.get(k) : null),
    setItem: (k, v) => localMap.set(k, String(v)),
    removeItem: k => localMap.delete(k)
  }
  const fakePrefs = {
    get: async ({ key }) => ({ value: prefMap.has(key) ? prefMap.get(key) : null }),
    set: async ({ key, value }) => { prefMap.set(key, String(value)) },
    remove: async ({ key }) => { prefMap.delete(key) }
  }

  let currentTime = 1_000_000
  const calls = []
  const fakeFetch = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) })
    if (url.endsWith('/crossplatform/pair')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          token: 'tok-v1',
          csrfHeader: 'csrf-v1',
          expiresAt: currentTime + 10 * 60_000,
          scope: 'WRITE',
          deviceId: 'android-9'
        })
      }
    }
    if (url.endsWith('/crossplatform/refresh')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          token: 'tok-v2',
          csrfHeader: 'csrf-v2',
          expiresAt: currentTime + 60 * 60_000,
          scope: 'WRITE',
          deviceId: 'android-9'
        })
      }
    }
    if (url.endsWith('/crossplatform/pull')) {
      assert.equal(init.headers.Authorization, 'Bearer tok-v2', 'pull must use refreshed token')
      assert.equal(init.headers['X-PickDone-Request'], 'csrf-v2')
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          result: { entities: { todos: [], categories: [], work_episodes: [] }, projectsV2: [{ id: 'prj_1', name: 'Core' }], pulledAt: currentTime }
        })
      }
    }
    throw new Error('Unexpected URL: ' + url)
  }

  const storage1 = createDurableSessionStorage({ storage: fakeLocal, nativePreferences: fakePrefs })
  const client1 = createPersistentBridgeClient({ fetchImpl: fakeFetch, storage: storage1, now: () => currentTime })
  const paired = await client1.pair({ endpoint: 'http://127.0.0.1:52119/', challengeId: 'ch1', code: '654321', deviceId: 'android-9' })
  assert.equal(paired.ok, true)
  assert.equal(localMap.size, 1)
  assert.equal(prefMap.size, 1)

  // Simulate app restart with a brand new client reading from the same durable storage
  const storage2 = createDurableSessionStorage({ storage: fakeLocal, nativePreferences: fakePrefs })
  const client2 = createPersistentBridgeClient({ fetchImpl: fakeFetch, storage: storage2, now: () => currentTime })
  const restored = await client2.loadSession()
  assert.equal(restored.endpoint, 'http://127.0.0.1:52119')
  assert.equal(restored.token, 'tok-v1')
  assert.equal(restored.csrfHeader, 'csrf-v1')
  assert.equal(restored.deviceId, 'android-9')

  // Advance clock within 5-min refresh margin -> pull silently triggers /crossplatform/refresh first
  currentTime += 7 * 60_000
  const pulled = await client2.pull()
  assert.equal(pulled.ok, true)
  assert.equal(pulled.result.projectsV2[0].id, 'prj_1')
  assert.equal(client2.getSession().token, 'tok-v2')
  assert.equal(calls.some(c => c.url.endsWith('/crossplatform/refresh')), true)

  // Clear session wipes both stores
  await client2.clearSession()
  assert.equal(localMap.size, 0)
  assert.equal(prefMap.size, 0)
})

test('createBridgeSession autoRefresh option retries on 401 token_expired', async () => {
  let refreshedCreds = null
  let pullAttempts = 0
  const fakeFetch = async (url, init) => {
    if (url.endsWith('/crossplatform/refresh')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, token: 'new-tok', csrfHeader: 'new-csrf', expiresAt: 9999999999999, scope: 'WRITE', deviceId: 'android-1' })
      }
    }
    pullAttempts += 1
    if (pullAttempts === 1) {
      return { ok: false, status: 401, json: async () => ({ ok: false, error: 'token_expired' }) }
    }
    assert.equal(init.headers.Authorization, 'Bearer new-tok')
    return { ok: true, status: 200, json: async () => ({ ok: true, result: { entities: { todos: [] }, pulledAt: 1 } }) }
  }
  const session = createBridgeSession({
    baseUrl: 'http://127.0.0.1:52119',
    credentials: { token: 'old-tok', csrfNonce: 'old-csrf', expiresAt: 9999999999999, scope: 'WRITE', deviceId: 'android-1' },
    deviceId: 'android-1',
    fetchImpl: fakeFetch,
    autoRefresh: true,
    onRefresh: c => { refreshedCreds = c }
  })
  const res = await session.pull()
  assert.deepEqual(res.entities.todos, [])
  assert.equal(refreshedCreds.token, 'new-tok')
})

test('repository preserves rich task fields on partial edits, tombstones via deleteTask, and persists projectsV2', async () => {
  const repo = await openRepository()
  const created = await repo.saveTask({
    content: 'Design review',
    priority: 3,
    estimate: 4,
    projectId: 'prj_v2_design',
    subtasks: [{ id: 'sub-1', title: 'Mockups', done: true }],
    reminders: [{ at: 1764720000000 }],
    handoffTo: 'android-1',
    handoffFrom: 'desktop-main',
    handoffNote: 'Check dark mode'
  })

  // Partial edit (toggle completion) must preserve all rich fields
  const toggled = await repo.saveTask({ id: created.id, complete: 1 })
  assert.equal(toggled.complete, 1)
  assert.equal(toggled.priority, 3)
  assert.equal(toggled.estimate, 4)
  assert.equal(toggled.projectId, 'prj_v2_design')
  assert.deepEqual(toggled.subtasks, [{ id: 'sub-1', title: 'Mockups', done: true }])
  assert.deepEqual(toggled.reminders, [{ at: 1764720000000 }])
  assert.equal(toggled.handoffTo, 'android-1')
  assert.equal(toggled.handoffFrom, 'desktop-main')
  assert.equal(toggled.handoffNote, 'Check dark mode')

  // deleteTask creates tombstone with bumped updatedAt and hides task from live view
  const tomb = await repo.deleteTask(created.id)
  assert.equal(tomb.deleted, 1)
  assert.ok(tomb.deletedAt > 0)
  assert.ok(tomb.updatedAt > toggled.updatedAt)
  assert.equal(tomb.version, toggled.version + 1)
  assert.equal((await repo.tasks()).some(t => t.id === created.id), false)
  assert.equal((await repo.rawAll('todos')).find(t => t.id === created.id)?.deleted, 1)
  await assert.rejects(() => repo.saveTask({ id: created.id, content: 'Cannot revive' }), /Deleted task/)

  // projectsV2 persistence across repository reopen
  await repo.saveProjectsV2([
    { id: 'prj_v2_1', name: 'PickDone Core', color: '#0f9d8f' },
    { id: 'prj_v2_archived', name: 'Old', archived: true },
    { id: 'prj_v2_deleted', name: 'Gone', deleted: true }
  ])
  const reopened = await openRepository()
  const v2List = await reopened.projectsV2()
  assert.equal(v2List.length, 1)
  assert.equal(v2List[0].id, 'prj_v2_1')
  assert.equal(v2List[0].name, 'PickDone Core')
})

test('pomodoro focus completion logs a syncable work_episode and workload detects overload', async () => {
  const workload = computeWorkloadSummary([
    { id: 'w1', estimate: 4, complete: 0 },
    { id: 'w2', estimate: 6, complete: 0 },
    { id: 'w3', estimate: 5, complete: 0, deleted: 1 }
  ], 8)
  assert.equal(workload.plannedUnits, 10)
  assert.equal(workload.overloaded, true)
  assert.equal(workload.overloadBy, 2)

  let state = createPomodoroState({ focusMinutes: 1, breakMinutes: 1 })
  state = startFocus(state, { taskId: 'focus-task-1', taskTitle: 'Deep work', now: 100_000 })
  state = pauseTimer(state)
  assert.equal(state.phase, 'paused')
  state = resumeTimer(state)
  assert.equal(state.phase, 'focus')
  const { state: doneState, completedEpisode } = tickTimer(state, 60, 160_000)
  assert.equal(doneState.phase, 'break')
  assert.equal(doneState.completedToday, 1)
  assert.equal(completedEpisode.taskId, 'focus-task-1')

  const repo = await openRepository()
  const savedEp = await repo.saveEpisode({
    taskId: completedEpisode.taskId,
    startedAt: completedEpisode.startedAt,
    endedAt: completedEpisode.endedAt,
    note: 'Completed focus session (1 min)'
  })
  const { ops } = planPush({ todos: [], categories: [], work_episodes: [savedEp] })
  assert.equal(ops.length, 1)
  assert.equal(ops[0].entity, 'work_episodes')
  assert.equal(ops[0].rows[0].episodeId, savedEp.id)
  assert.equal(ops[0].rows[0].taskId, 'focus-task-1')
})
