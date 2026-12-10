import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import {
  launchPickDone,
  makeIsolatedDir,
  seedIsolatedProfile,
  removeDirWithRetry,
  dbCall,
  commitCommand
} from './fixtures/electron.mjs'

const liveTodos = async page => (await dbCall(page, 'queryTodos', { deleted: 0 }))
  .filter(r => !String(r.taskId).includes('-conflict-'))
const binTodos = async page => await dbCall(page, 'queryTodos', { deleted: 1 })
const episodesOf = async (page, taskId) => (await dbCall(page, 'queryEpisodesByTask', taskId)) || []
const sourcesOf = async (page, taskId) => (await dbCall(page, 'querySourcesByTask', taskId)) || []
const syncStatus = async page => await dbCall(page, 'syncGetStatus', {})

function freshRow (row, patch) {
  const copy = { ...row, ...patch }
  delete copy.updateTime
  delete copy.createTime
  delete copy.syncTime
  return copy
}

test('two-instance LAN sync: pairing, todo CRUD, work episodes + file-egress gate, and hard-kill reconnect', async () => {
  test.setTimeout(240_000)
  const dirA = makeIsolatedDir('sync-a')
  const dirB = makeIsolatedDir('sync-b')
  seedIsolatedProfile(dirA, { pinLocale: true })
  seedIsolatedProfile(dirB, { pinLocale: true })

  let instA = null
  let instB = null
  let instB2 = null
  try {
    instA = await launchPickDone({ name: 'sync-a', userDataDir: dirA })
    instB = await launchPickDone({ name: 'sync-b', userDataDir: dirB })

    // 1. Enable sync on both isolated instances on ephemeral ports (never 58471)
    await dbCall(instA.page, 'syncSetEnabled', { enabled: true })
    await dbCall(instB.page, 'syncSetEnabled', { enabled: true })

    let stA = null
    let stB = null
    await expect.poll(async () => {
      stA = await syncStatus(instA.page)
      stB = await syncStatus(instB.page)
      return Boolean(stA?.listening && stB?.listening)
    }, { timeout: 20_000 }).toBe(true)

    expect(stA.port).toBe(instA.syncPort)
    expect(stB.port).toBe(instB.syncPort)
    expect(stA.port).not.toBe(58471)
    expect(stB.port).not.toBe(58471)

    // 2. Two-way confirmed pairing: B requests A, A accepts pendingPair
    const pairReqPromise = dbCall(instB.page, 'syncPairRequest', { host: '127.0.0.1', port: stA.port })
    await expect.poll(async () => {
      const s = await syncStatus(instA.page)
      return Boolean(s?.pendingPair?.deviceId)
    }, { timeout: 20_000 }).toBe(true)

    const accepted = await dbCall(instA.page, 'syncPairRespond', { accept: true })
    expect(accepted?.ok).toBe(true)
    const reqRes = await pairReqPromise
    expect(Boolean(reqRes && (reqRes.peer || reqRes.deviceId))).toBe(true)

    // Both peers reach state 'ok'
    let lastKick = 0
    await expect.poll(async () => {
      const [sa, sb] = await Promise.all([syncStatus(instA.page), syncStatus(instB.page)])
      const pa = (sa.peers || []).find(p => p.deviceId === sb.self.deviceId)
      const pb = (sb.peers || []).find(p => p.deviceId === sa.self.deviceId)
      if (pa?.peerState === 'ok' && pb?.peerState === 'ok') return true
      if (Date.now() - lastKick > 6000) {
        lastKick = Date.now()
        await dbCall(instA.page, 'syncSetName', { name: 'Pair-A' }).catch(() => {})
        await dbCall(instB.page, 'syncSetName', { name: 'Pair-B' }).catch(() => {})
      }
      return false
    }, { timeout: 45_000 }).toBe(true)

    // 3. First sync: A creates 3 todos (todoTime, reminderTime, plain) -> B converges
    const t0 = Date.now()
    await commitCommand(instA.page, 'todo', 'put', { taskId: 'sync-time-1', taskContent: 'has todoTime', todoTime: t0 })
    await commitCommand(instA.page, 'todo', 'put', { taskId: 'sync-rem-1', taskContent: 'has reminder', reminderTime: t0 + 3600_000 })
    await commitCommand(instA.page, 'todo', 'put', { taskId: 'sync-plain-1', taskContent: 'plain todo' })

    await expect.poll(async () => {
      const [ta, tb] = await Promise.all([liveTodos(instA.page), liveTodos(instB.page)])
      const byB = new Map(tb.map(r => [r.taskId, r]))
      return ta.length === 3 && tb.length === 3 &&
        Number(byB.get('sync-time-1')?.todoTime) === t0 &&
        Number(byB.get('sync-rem-1')?.reminderTime) === t0 + 3600_000 &&
        byB.get('sync-plain-1')?.taskContent === 'plain todo'
    }, { timeout: 35_000 }).toBe(true)

    // 4. Bidirectional CRUD: B completes plain, edits todoTime title, soft-deletes reminderTime -> A converges + recycle bin holds tombstone
    const bRows = await liveTodos(instB.page)
    await commitCommand(instB.page, 'todo', 'put', freshRow(bRows.find(r => r.taskId === 'sync-plain-1'), { complete: true }))
    await commitCommand(instB.page, 'todo', 'put', freshRow(bRows.find(r => r.taskId === 'sync-time-1'), { taskContent: 'edited by B' }))
    await commitCommand(instB.page, 'todo', 'put', freshRow(bRows.find(r => r.taskId === 'sync-rem-1'), { delete: true, deletedAt: Date.now() }))

    await expect.poll(async () => {
      const [ta, binA] = await Promise.all([liveTodos(instA.page), binTodos(instA.page)])
      const byA = new Map(ta.map(r => [r.taskId, r]))
      const tomb = binA.find(r => r.taskId === 'sync-rem-1')
      return byA.get('sync-plain-1')?.complete === true &&
        byA.get('sync-time-1')?.taskContent === 'edited by B' &&
        !byA.has('sync-rem-1') &&
        Boolean(tomb && tomb.delete === true && Number(tomb.deletedAt) > 0)
    }, { timeout: 35_000 }).toBe(true)

    // 5. Work episodes + portable source converge; machine-local file:// source NEVER egresses; bidirectional append + delete tombstone
    const epTaskId = 'sync-ep-task'
    await commitCommand(instA.page, 'todo', 'put', { taskId: epTaskId, taskContent: 'Cross-device handoff task' })
    const ep1Id = await commitCommand(instA.page, 'episode', 'put', {
      taskId: epTaskId,
      startedAt: Date.now() - 5000,
      endedAt: Date.now(),
      note: 'goal: investigate handoff sync\noutcome: synced cleanly\nnextAction: verify on peer'
    })
    expect(ep1Id).toBeTruthy()
    const ghSrcId = await commitCommand(instA.page, 'source', 'put', {
      providerId: 'github',
      externalId: 'https://github.com/ardss/pickdone/issues/195',
      title: 'issue 195'
    })
    await commitCommand(instA.page, 'tasksource', 'put', { taskId: epTaskId, sourceRefId: ghSrcId })

    // Machine-local file-provider source must stay strictly local to A
    const fileSrcId = await commitCommand(instA.page, 'source', 'put', {
      providerId: 'file',
      externalId: 'C:/tmp/pd20-e2e/spec-notes.md',
      title: 'local spec'
    })
    await commitCommand(instA.page, 'tasksource', 'put', { taskId: epTaskId, sourceRefId: fileSrcId })

    await expect.poll(async () => {
      const [ea, eb, sa, sb] = await Promise.all([
        episodesOf(instA.page, epTaskId),
        episodesOf(instB.page, epTaskId),
        sourcesOf(instA.page, epTaskId),
        sourcesOf(instB.page, epTaskId)
      ])
      return ea.length === 1 && eb.length === 1 &&
        eb[0].episodeId === ea[0].episodeId &&
        sa.length === 2 && sb.length === 1 &&
        sb[0].canonicalUri === 'github://https://github.com/ardss/pickdone/issues/195'
    }, { timeout: 45_000 }).toBe(true)

    // B appends its own takeover episode -> converges back to A, confirming another full round ran without leaking file://
    await commitCommand(instB.page, 'episode', 'put', {
      taskId: epTaskId,
      startedAt: Date.now(),
      note: 'goal: continue takeover\noutcome: peer verified\nnextAction: ship'
    })
    await expect.poll(async () => {
      const ea = await episodesOf(instA.page, epTaskId)
      return ea.length === 2 && ea.some(e => String(e.summary || '').includes('continue takeover'))
    }, { timeout: 45_000 }).toBe(true)

    // Verify local file path STILL never leaked to B after another full round
    const sbFinal = await sourcesOf(instB.page, epTaskId)
    expect(sbFinal).toHaveLength(1)
    expect(JSON.stringify(sbFinal)).not.toContain('pd20-e2e/spec-notes.md')

    // A deletes first episode -> delete tombstone propagates to B
    await commitCommand(instA.page, 'episode', 'removeIds', [ep1Id])
    await expect.poll(async () => {
      const eb = await episodesOf(instB.page, epTaskId)
      return eb.length === 1 && !String(eb[0].summary || '').includes('investigate handoff sync')
    }, { timeout: 45_000 }).toBe(true)

    // 6. Hard-kill B, wait for SQLite file locks to clear, restart B2 on same dir + sync port -> pairing survives & bidirectional writes converge
    const aDeviceId = (await syncStatus(instA.page)).self.deviceId
    const bSyncPort = instB.syncPort
    await instB.close({ keepDir: true, forceKill: true })
    instB = null

    await expect.poll(() => {
      return ['todos.db', 'todos.db-wal', 'todos.db-shm']
        .map(f => path.join(dirB, f))
        .filter(f => fs.existsSync(f))
        .every(f => {
          try { const fd = fs.openSync(f, 'r+'); fs.closeSync(fd); return true } catch { return false }
        })
    }, { timeout: 25_000 }).toBe(true)

    instB2 = await launchPickDone({
      name: 'sync-b2',
      userDataDir: dirB,
      env: { TODO_SYNC_PORT: String(bSyncPort) }
    })

    await expect.poll(async () => {
      const s = await syncStatus(instB2.page)
      return Boolean(s?.enabled && s?.listening && (s.peers || []).some(p => p.deviceId === aDeviceId))
    }, { timeout: 45_000 }).toBe(true)

    const aEditRow = (await liveTodos(instA.page)).find(r => r.taskId === 'sync-time-1')
    await commitCommand(instA.page, 'todo', 'put', freshRow(aEditRow, { taskContent: 'post-restart edit from A' }))
    await commitCommand(instB2.page, 'todo', 'put', { taskId: 'sync-post-restart', taskContent: 'written on restarted B' })

    await expect.poll(async () => {
      const [ta, tb] = await Promise.all([liveTodos(instA.page), liveTodos(instB2.page)])
      const byA = new Map(ta.map(r => [r.taskId, r]))
      const byB = new Map(tb.map(r => [r.taskId, r]))
      return byA.get('sync-post-restart')?.taskContent === 'written on restarted B' &&
        byB.get('sync-time-1')?.taskContent === 'post-restart edit from A' &&
        byA.get('sync-plain-1')?.taskContent === 'plain todo'
    }, { timeout: 45_000 }).toBe(true)
  } finally {
    if (instA) await instA.close({ keepDir: true }).catch(() => {})
    if (instB) await instB.close({ keepDir: true }).catch(() => {})
    if (instB2) await instB2.close({ keepDir: true }).catch(() => {})
    await removeDirWithRetry(dirA)
    await removeDirWithRetry(dirB)
  }
})
