import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import {
  scheduledDayToEpochMs,
  epochMsToScheduledDay
} from '../../../shared/cross-platform/dto.mjs'
import {
  createCrossPlatformClient,
  buildConflictResolution
} from '../../../shared/cross-platform/client-sdk.mjs'
import {
  createPomodoroState,
  startFocus,
  pauseTimer,
  resumeTimer,
  tickTimer,
  computeWorkloadSummary
} from '../../../shared/cross-platform/pomodoro-engine.mjs'
import { CrossPlatformBridge } from '../../../src/main/cross-platform/http-bridge.mjs'

const require = createRequire(import.meta.url)
const { startCaptureServer } = require('../../../src/main/capture-endpoint/server')

function memStore (init = null) {
  let val = init
  return { load: () => val, save: v => { val = v } }
}

function makeFakeRepo () {
  const todos = new Map()
  return {
    entities: ['todos', 'categories', 'work_episodes', 'source_refs', 'task_source_links'],
    get (entity, id) {
      return entity === 'todos' ? (todos.get(String(id)) || null) : null
    },
    put (entity, row) {
      if (entity === 'todos') todos.set(String(row.id), row)
    },
    allRows (entity) {
      return entity === 'todos' ? [...todos.values()] : []
    },
    listProjectsV2 () {
      return [{ id: 'prj_demo', name: 'Q3 Launch', color: '#0f9d8f' }]
    }
  }
}

test('scheduledDay round-trips cleanly between YYYYMMDD and local midnight epoch ms', () => {
  const ms = scheduledDayToEpochMs(20261203)
  assert.ok(ms > 1700000000000)
  assert.equal(epochMsToScheduledDay(ms), 20261203)
  assert.equal(epochMsToScheduledDay(20261203), 20261203)
  assert.equal(scheduledDayToEpochMs(ms), ms)
  assert.equal(scheduledDayToEpochMs(0), 0)
  assert.equal(epochMsToScheduledDay(0), 0)
})

test('shared pomodoro engine supports pause/resume, episode completion, and workload overload detection', () => {
  let s = createPomodoroState({ focusMinutes: 1, breakMinutes: 1 })
  s = startFocus(s, { taskId: 't1', taskTitle: 'Draft Q3 deck', now: 1000 })
  assert.equal(s.phase, 'focus')
  s = pauseTimer(s)
  assert.equal(s.phase, 'paused')
  const pausedTick = tickTimer(s, 10, 2000)
  assert.equal(pausedTick.state.remainingSeconds, 60)
  s = resumeTimer(s)
  assert.equal(s.phase, 'focus')
  const done = tickTimer(s, 60, 61000)
  assert.equal(done.state.phase, 'break')
  assert.equal(done.state.completedToday, 1)
  assert.equal(done.completedEpisode.taskId, 't1')

  const wl = computeWorkloadSummary([
    { taskId: 'a', estimate: 4, complete: false },
    { taskId: 'b', estimate: 5, complete: false },
    { taskId: 'c', estimate: 2, complete: true }
  ], 8)
  assert.equal(wl.plannedUnits, 11)
  assert.equal(wl.completedUnits, 2)
  assert.equal(wl.overloaded, true)
  assert.equal(wl.overloadBy, 3)
})

test('cross-platform bridge enforces lock guard (423), refreshes expired tokens, triggers onMutate, and shares SDK session', async () => {
  let locked = false
  let mutated = 0
  let clock = 1700000000000
  const bridge = new CrossPlatformBridge({
    repo: makeFakeRepo(),
    stores: {
      pairingSecret: memStore(null),
      sessionNonce: memStore(null),
      revocations: memStore([])
    },
    allowedOrigins: [],
    isLocked: () => locked,
    onMutate: () => { mutated += 1 },
    now: () => clock
  })
  const { port } = await bridge.start({ port: 0 })
  const endpoint = `http://127.0.0.1:${port}`
  const bag = new Map()
  const storage = {
    getItem: k => bag.get(k) || null,
    setItem: (k, v) => bag.set(k, v),
    removeItem: k => bag.delete(k)
  }
  try {
    const ch = bridge.issuePairing('android-1', { scope: 'WRITE' })
    const client = createCrossPlatformClient({ storage, now: () => clock })
    const paired = await client.pair({ endpoint, challengeId: ch.challengeId, code: ch.code, deviceId: 'android-1' })
    assert.equal(paired.ok, true)
    assert.ok(bag.size === 1, 'session persisted in storage')

    // Pull returns projectsV2
    const pull1 = await client.pull()
    assert.equal(pull1.ok, true)
    assert.equal(pull1.result.projectsV2[0].id, 'prj_demo')

    // Push triggers onMutate
    const push1 = await client.push([{
      entity: 'todos',
      rows: [{ taskId: 'mob_1', title: 'Write quarterly review', updatedAt: clock, deleted: 0 }]
    }])
    assert.equal(push1.ok, true)
    assert.equal(mutated, 1)

    // Advance clock past initial 15m token TTL: client auto-refreshes silently via /crossplatform/refresh
    clock += 20 * 60 * 1000
    const pullAfterRefresh = await client.pull()
    assert.equal(pullAfterRefresh.ok, true)

    // Security lock blocks requests with 423
    locked = true
    const lockedPull = await client.pull()
    assert.equal(lockedPull.ok, false)
    assert.equal(lockedPull.status, 423)
    assert.equal(lockedPull.error, 'app_locked')
    locked = false

    // Revoking device blocks refresh & clears local session
    bridge.revokeDevice('android-1')
    const afterRevoke = await client.refresh()
    assert.equal(afterRevoke.ok, false)
    assert.equal(afterRevoke.error, 'token_revoked')
    assert.equal(bag.size, 0)
  } finally {
    await bridge.close()
  }
})

test('capture-endpoint enforces lock guard (423), allows GET in CORS, exposes projectV2, and calls onMutate', async () => {
  let locked = false
  let mutated = 0
  const srv = startCaptureServer({
    port: 0,
    isEnabled: () => true,
    isLocked: () => locked,
    onMutate: () => { mutated += 1 },
    getSecret: () => 'test-secret-48',
    ingest: () => ({ ok: true, status: 201, taskId: 'cap-test-1' }),
    query: (op, arg) => {
      if (op === 'projectV2Keys') return ['pd.project.v2:prj_alpha']
      if (op === 'getMetaMany') return { 'pd.project.v2:prj_alpha': JSON.stringify({ id: 'prj_alpha', name: 'Alpha', color: '#0f9d8f' }) }
      if (op === 'categoriesAllRows') return [{ id: 1, name: 'Work', deleted: 0 }]
      return []
    }
  })
  const port = await srv.ready
  const base = `http://127.0.0.1:${port}`
  try {
    const pre = await fetch(`${base}/projects`, { method: 'OPTIONS' })
    assert.equal(pre.status, 204)
    assert.match(pre.headers.get('access-control-allow-methods') || '', /GET/)

    const projRes = await fetch(`${base}/projects`, { headers: { 'X-PickDone-Key': 'test-secret-48' } })
    assert.equal(projRes.status, 200)
    const projs = await projRes.json()
    assert.ok(projs.some(p => p.projectId === 'prj_alpha' && p.kind === 'projectV2'))

    const capRes = await fetch(`${base}/capture`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-PickDone-Key': 'test-secret-48' },
      body: JSON.stringify({ content: 'Review landing copy' })
    })
    assert.equal(capRes.status, 201)
    assert.equal(mutated, 1)

    locked = true
    const lockedRes = await fetch(`${base}/projects`, { headers: { 'X-PickDone-Key': 'test-secret-48' } })
    assert.equal(lockedRes.status, 423)
  } finally {
    await srv.close()
  }
})

test('buildConflictResolution produces valid local/push plans for all 3 strategies', () => {
  const conflict = {
    local: { taskId: 't1', title: 'Local title', updatedAt: 100 },
    remote: { taskId: 't1', title: 'Remote title', updatedAt: 200 }
  }
  const rRemote = buildConflictResolution(conflict, 'take-remote', 300)
  assert.equal(rRemote.saveLocal[0].title, 'Remote title')
  assert.equal(rRemote.pushRows.length, 0)

  const rLocal = buildConflictResolution(conflict, 'keep-local', 300)
  assert.ok(rLocal.pushRows[0].updatedAt > 200)

  const rBoth = buildConflictResolution(conflict, 'keep-both', 300)
  assert.equal(rBoth.saveLocal.length, 2)
  assert.equal(rBoth.pushRows.length, 1)
  assert.match(rBoth.pushRows[0].title, /\(copy\)$/)
})
