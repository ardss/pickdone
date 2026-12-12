import { computed, ref } from 'vue'
import { mergePull, planPush, summarizePushResults } from '../sync/sync-cycle.js'
import { parsePairingInput, describeSyncError } from '../sync/pair-client.js'
import { resolveConflict, conflictSides } from '../conflict-resolve.js'

/**
 * Composable owning the mobile companion sync flow (pair, pull, push, unified sync,
 * refresh, unpair, and G10 conflict resolution) extracted from App.vue to keep
 * App.vue under the structural size limit.
 */
export function useSyncFlow (ctx) {
  const {
    repo,
    bridgeClient,
    copy,
    locale,
    error,
    projects,
    syncEndpoint,
    syncPayload,
    syncCreds,
    syncBusy,
    syncNotice,
    syncConflicts,
    lastSyncAt,
    lastSyncError,
    refresh,
    action,
    scheduleAutoSync,
    getPendingAutoSync,
    setPendingAutoSync
  } = ctx

  function trimSyncUrl () { return syncEndpoint.value.trim().replace(/\/+$/, '') }

  async function syncAction (work, { silent = false } = {}) {
    if (!silent) {
      error.value = ''
      syncNotice.value = ''
    }
    syncBusy.value = true
    try {
      const conflicts = await work()
      await refresh()
      if (conflicts) syncConflicts.value = conflicts
      lastSyncError.value = ''
      lastSyncAt.value = Date.now()
      localStorage.setItem('pickdone.lastSyncAt', String(lastSyncAt.value))
      if (!silent && !syncNotice.value) {
        syncNotice.value = syncConflicts.value.length
          ? (syncConflicts.value.length + ' ' + copy.value.syncConflicts)
          : copy.value.syncDone
      }
    } catch (cause) {
      const rawCode = cause.code || cause.message || String(cause)
      const friendly = describeSyncError(rawCode, locale.value)
      lastSyncError.value = friendly
      if (!silent || rawCode === 'token_revoked' || rawCode === 'app_locked' || rawCode === 'token_bad_scope') {
        error.value = friendly
      }
    } finally {
      syncBusy.value = false
      if (getPendingAutoSync()) {
        setPendingAutoSync(false)
        scheduleAutoSync(400)
      }
    }
  }

  async function pullFromDesktop () {
    const res = await bridgeClient.pull()
    syncCreds.value = bridgeClient.getSession()
    if (!res.ok) {
      const err = new Error(res.error || ('HTTP ' + (res.status || 0)))
      err.code = res.error
      throw err
    }
    const result = res.result || {}
    const raw = {
      todos: await repo.value.rawAll('todos'),
      categories: await repo.value.rawAll('categories'),
      work_episodes: await repo.value.rawAll('work_episodes'),
      habits: await repo.value.rawAll('habits')
    }
    const { changes, conflicts } = mergePull(raw, result.entities)
    for (const change of changes) await repo.value.applyPulled(change.entity, change.row)
    if (Array.isArray(result.projectsV2)) {
      await repo.value.saveProjectsV2(result.projectsV2)
    }
    return conflicts.map(c => ({ ...c, title: c.incoming?.content || c.incoming?.name || c.incoming?.note || c.id }))
  }

  async function pushToDesktop () {
    const raw = {
      todos: await repo.value.rawAll('todos'),
      categories: await repo.value.rawAll('categories'),
      work_episodes: await repo.value.rawAll('work_episodes'),
      habits: await repo.value.rawAll('habits')
    }
    const { ops } = planPush(raw)
    if (!ops.length) return []
    const res = await bridgeClient.push(ops)
    syncCreds.value = bridgeClient.getSession()
    if (!res.ok) {
      const err = new Error(res.error || ('HTTP ' + (res.status || 0)))
      err.code = res.error
      throw err
    }
    return summarizePushResults(res.result?.results).conflicts
  }

  async function doSyncPair () {
    const parsed = parsePairingInput(syncPayload.value)
    if (!parsed.ok) {
      error.value = describeSyncError('invalid_payload', locale.value)
      return
    }
    const targetEndpoint = parsed.endpoint || trimSyncUrl()
    if (!targetEndpoint) {
      error.value = describeSyncError('endpoint_required', locale.value)
      return
    }
    await syncAction(async () => {
      const res = await bridgeClient.pair({
        endpoint: targetEndpoint,
        challengeId: parsed.challengeId,
        code: parsed.code,
        deviceId: parsed.deviceId
      })
      if (!res.ok) {
        const err = new Error(res.error || ('HTTP ' + (res.status || 0)))
        err.code = res.error
        throw err
      }
      syncCreds.value = res.session
      syncEndpoint.value = res.session.endpoint || targetEndpoint
      syncPayload.value = ''
      let pulled = []
      try {
        pulled = await pullFromDesktop()
      } catch { /* initial pull best-effort; user is still paired */ }
      syncNotice.value = copy.value.syncPairedState + ' (' + (res.session.scope === 'WRITE' ? copy.value.syncScopeWrite : copy.value.syncScopeRead) + ')'
      return pulled
    })
  }

  async function doSyncNow ({ silent = false } = {}) {
    if (!syncCreds.value) return
    if (syncBusy.value) {
      if (silent) setPendingAutoSync(true)
      return
    }
    await syncAction(async () => {
      let pushConflicts = []
      let downgradedToRead = false
      if (syncCreds.value && syncCreds.value.scope === 'WRITE') {
        try {
          pushConflicts = await pushToDesktop()
        } catch (err) {
          if (err && err.code === 'token_bad_scope') {
            downgradedToRead = true
          } else {
            throw err
          }
        }
      }
      const pullConflicts = await pullFromDesktop()
      if (downgradedToRead) {
        syncNotice.value = copy.value.syncReadOnlyPulled
        if (!silent) error.value = describeSyncError('token_bad_scope', locale.value)
      }
      return [...pushConflicts, ...pullConflicts]
    }, { silent })
  }

  async function doSyncPull () { await syncAction(() => pullFromDesktop()) }
  async function doSyncPush () { await syncAction(() => pushToDesktop()) }

  async function doSyncRefresh () {
    await syncAction(async () => {
      const res = await bridgeClient.refresh()
      syncCreds.value = bridgeClient.getSession()
      if (!res.ok) {
        const err = new Error(res.error || ('HTTP ' + (res.status || 0)))
        err.code = res.error
        throw err
      }
      syncNotice.value = copy.value.syncRefreshedNotice
      return null
    })
  }

  async function doSyncUnpair () {
    error.value = ''
    await bridgeClient.clearSession()
    syncCreds.value = null
    syncNotice.value = copy.value.syncUnpairedNotice
  }

  async function retryLastSync () {
    if (!syncCreds.value) { syncNotice.value = copy.value.syncNotPaired; return }
    await doSyncNow()
  }

  const conflictSheet = ref(null)
  const conflictSidePanel = computed(() => (conflictSheet.value ? conflictSides(conflictSheet.value) : null))
  function openConflict (row) {
    conflictSheet.value = syncConflicts.value.find(c => c.entity === row.entity && String(c.id) === String(row.refId)) || null
  }

  function buildConflictPushOps (plan) {
    const raw = { todos: [], categories: [], work_episodes: [], habits: [] }
    for (const item of plan.push) raw[item.entity] = (raw[item.entity] || []).concat(item.row)
    return planPush(raw).ops
  }

  async function resolveConflictChoice (choice) {
    const conflict = conflictSheet.value
    if (!conflict) return
    await action(async () => {
      const plan = resolveConflict(conflict, choice, { existingCategories: projects.value })
      for (const change of plan.apply) await repo.value.applyPulled(change.entity, change.row)
      if (plan.push.length && syncCreds.value) {
        const res = await bridgeClient.push(buildConflictPushOps(plan))
        syncCreds.value = bridgeClient.getSession()
        if (!res.ok) {
          const err = new Error(describeSyncError(res.error || 'conflict_push_failed', locale.value))
          err.code = res.error
          throw err
        }
      }
      syncConflicts.value = syncConflicts.value.filter(c => c !== conflict)
      const noticeKey = 'conflict_' + plan.resolution.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())
      syncNotice.value = copy.value.conflictResolvedPrefix + ' ' + (copy.value[noticeKey] || plan.resolution)
    })
    if (!error.value) conflictSheet.value = null
  }

  return {
    doSyncPair,
    doSyncNow,
    doSyncPull,
    doSyncPush,
    doSyncRefresh,
    doSyncUnpair,
    retryLastSync,
    conflictSheet,
    conflictSidePanel,
    openConflict,
    resolveConflictChoice
  }
}
