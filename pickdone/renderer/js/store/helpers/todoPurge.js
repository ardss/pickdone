/** Recycle-bin purge action cores (extracted verbatim from store/todo.js, structure-size
 *  ratchet): purgeIds / purgeAllRecycle / purgeExpiredRecycle + the stripPurgedPredecessors
 *  helper. Vuex actions stay thin delegates in the store module; behavior identical. */
import { dayjs, reportError, parsePredecessors } from '../../utils/core.js'
import { wouldCycle } from '../../utils/deps.js'
import { clearSnapshot } from '../../utils/dayPlans.js'
import { scrubMilestonesForPurged } from '../../utils/milestones.js'
import { pruneEstimatesForPurged } from '../../utils/tomatoEstimate.js'
import { commit as commitCommand } from "../../utils/commandBus.js"
import { TASK_PROJECT_V2_PREFIX } from '../../../../shared/project-v2.mjs'

/** [W80-F4] Drop the purged tasks' `pd.taskProject.v2:<taskId>` membership meta keys through the
 *  same meta-delete command door as the other per-task families. Without this a purged task leaks
 *  an orphan membership key forever, and projectV2Keys enumerates it into every future backup.
 *  Best-effort like the adjacent snapshot/estimate cleanup — a missed key is orphaned garbage,
 *  never data loss. Plain prefix concatenation (not taskProjectKey) so legacy numeric ids skip
 *  cleanly instead of throwing on the tid_ shape guard. */
async function dropTaskProjectKeys (ids) {
  for (const id of ids) {
    try { await commitCommand('meta', 'delete', TASK_PROJECT_V2_PREFIX + id) } catch { /* absent is fine */ }
  }
}

/** [W80-F4 stale project-membership guard, W80 size-split out of todo.js bin-restore] a
 *  `pd.taskProject.v2:<taskId>` key pointing at a since-deleted (tombstoned) or missing project
 *  record would restore a ghost membership: projectV2.refresh maps membership keys regardless of
 *  the project record's deleted flag, so the restored task silently reappears in a project the
 *  user already deleted. Same resolution idiom as the dangling-repeatId guard: drop the stale
 *  membership key instead of restoring it verbatim; the task itself is NOT rolled back. A failed
 *  project-record read keeps the key (mirrors the repeatRule read-failure discipline — only a
 *  real absence / explicit tombstone strips the link). */
export async function dropStaleProjectMembership (taskId, getMeta) {
  try {
    const mKey = TASK_PROJECT_V2_PREFIX + taskId
    const projectId = await getMeta(mKey)
    if (projectId) {
      let rec = null
      try { rec = JSON.parse(await getMeta('pd.project.v2:' + projectId) || 'null') } catch (e) { rec = undefined } // undefined = read failed, keep the link
      if (rec === null || (rec && rec.deleted === true)) {
        await commitCommand('meta', 'delete', mKey)
        console.warn('[todo] restored task', taskId, 'linked to a deleted project (' + projectId + ') — stale membership key dropped')
      }
    }
  } catch (e) { console.warn('[todo] project-membership re-validation failed after restore:', e) }
}

/** [F2 2026-10-17 post-restore dependency-cycle re-validation, W80 size-split out of todo.js] the
 *  write-time guard in updateTodoFields (wouldCycle) only sees LIVE rows — while this task sat in
 *  the recycle bin a peer could close a cycle through it (x → t1 → x), and restoring then produced
 *  a live cycle the guard would have rejected at write time. Re-validate the restored row once and
 *  strip its predecessors when they now close a loop; the restore itself is NOT rolled back
 *  (stripping a dep edge is the least destructive resolution and the row content is intact).
 *  Returns whether an edge was stripped (surfaces as `_depCycleStripped` on the restore result). */
export async function stripRestoreDependencyCycle ({ dispatch, state }, taskId, row) {
  try {
    const preds = parsePredecessors(row.predecessors)
    if (preds.length && wouldCycle(state.todo.todoList, taskId, preds)) {
      await dispatch('updateTodoFields', { taskId, patch: { predecessors: null, status: 'update' } })
      console.warn('[todo] restored task', taskId, 'closed a dependency cycle — predecessors stripped (the recycled row was invisible to the write-time guard)')
      return true
    }
  } catch (e) { console.warn('[todo] dependency re-validation failed after restore:', e) }
  return false
}

/** Collect all live milestone owner ids across legacy categories and Project V2 records so purge
 *  never leaves phantom taskIds in `projectMilestones:<id>` (both numeric category ids and native
 *  `prj_<uuid>` ids). */
function milestoneOwnerIds (rootState) {
  const ids = new Set()
  for (const c of (((rootState && rootState.category) || {}).list || [])) {
    if (c && !c.delete && c.categoryId != null) ids.add(c.categoryId)
  }
  for (const p of (((rootState && rootState.projectV2) || {}).projects || [])) {
    if (!p || p.deleted === true) continue
    if (p.projectId) ids.add(p.projectId)
    if (p.legacyCategoryId != null) ids.add(p.legacyCategoryId)
  }
  return [...ids]
}

export async function purgeIdsCore ({ commit, dispatch, rootState, state }, ids) {
    // Discrete op: break the 400ms undo merge so following edits don't fuse into the purge step
    commit('historyBreakMerge')
    // F3 (dw wave6 2026-09-24): a failed pre-purge snapshot is logged + stamped into runtimeState
    // instead of vanishing; the purge itself still proceeds (never block a destructive command on backup IO).
    if (ids.length && !(await dispatch('writeEventBackup', 'purge'))) console.error('[todo] purge proceeded WITHOUT its pre-delete event snapshot (see eventBackupLastError)') // snapshot before permanent deletion
    // Permanently deleted tasks still bound by focus: detach (same as deleteTodo)
    const at = rootState.tomato && rootState.tomato.attachTodo
    if (at && ids.includes(at.taskId)) dispatch('tomato/attach', null, { root: true })
    // Delete per id and remove locally only the successful ones (failed ids used to "revive" after restart).
    // Perf (purge batch): one hardDeleteMany commit — bulk op returns only the PHYSICALLY deleted ids;
    // on a wholesale rejection fall back to the per-id loop to keep the failure isolation.
    let done = []
    try {
      const deleted = await commitCommand("todo", "hardDeleteMany", ids)
      if (!Array.isArray(deleted)) throw new Error('hardDeleteMany returned no per-id result — falling back to per-id hardDelete')
      done = deleted.map(String)
      for (const id of done) clearSnapshot(id)
    } catch (err) {
      reportError('hardDeleteMany', err)
      for (const id of ids) {
        try { await commitCommand("todo", "hardDelete", id); done.push(id); clearSnapshot(id) } catch (e) { reportError('hardDelete', e) }
      }
    }
    // [C15 fix] attachment-cleanup failures are logged like the adjacent hardDelete failures (rows are gone either way).
    // Perf (purge batch): ONE delete-todo-files-many IPC for the whole batch instead of a per-id readdir+unlink IPC each.
    try { if (done.length && window.todoAPI.deleteTodoFilesMany) await window.todoAPI.deleteTodoFilesMany(done) } catch (err) { reportError('deleteTodoFilesMany', err) }
    // Drop the purged tasks' pomodoro-estimate meta keys from the renderer mirror: hardDeleteMany owns the DB keys
    // server-side; the id-based prune drops the local mirror so a recycled numeric id cannot resurrect a stale estimate (review M-C5).
    try { if (done.length) pruneEstimatesForPurged(done) } catch {}
    // W80-F4: the purged rows' project-v2 membership keys die here too (see dropTaskProjectKeys)
    if (done.length) await dropTaskProjectKeys(done)
    if (done.length) {
      // D17 + Project V2: scrub across ALL live categories AND native Project V2 projects —
      // a milestone of another category or V2 project may link the purged id.
      const purgedOwnerIds = milestoneOwnerIds(rootState)
      commit('hardRemove', done)
      // D5 (2026-09-20): scrub the purged ids from `projectMilestones:<ownerId>` taskIds (shared with purgeAllRecycle).
      await scrubMilestonesForPurged(purgedOwnerIds, done)
      // F2 2026-10-19: purge must not leave dangling predecessors — surviving rows (incl. bin rows,
      // which restore verbatim) referencing a purged id get that entry stripped via updateTodoFields.
      await stripPurgedPredecessors({ dispatch, state }, done)
      // Rows are physically gone (hardDelete + attachment files + chip snapshot meta): undo must not
      // resurrect them. [TL-6] historyBarrier instead of historyClear: the barrier bumps the reload
      // epoch and re-baselines the post-purge table, which invalidates exactly the stale pre-purge
      // baselines — the whole user history stays reachable, and the purged-generation guard in
      // persistSnapshotDiffCore (durable-existence read) makes replaying even a stale baseline safe.
      commit('historyBarrier')
    }
    dispatch('writeCriticalBackup')
    // QC r1: return what actually succeeded so views can converge their toasts on reality
    // (purgeIds swallows per-id failures by design — the return value is the only failure signal)
    return { done, failed: ids.filter(id => !done.includes(id)) }
}

export async function purgeAllRecycleCore ({ commit, dispatch, rootState, state }) {
    const ids = state.recycleList.map(t => t.taskId)
    if (!ids.length) return true // QC r3: empty bin = nothing to purge = success (a falsy return read as "purge failed" in SettingsDataTab when the bin drained during the confirm dialogs)
    // Discrete op: break the 400ms undo merge so following edits don't fuse into the purge step
    commit('historyBreakMerge')
    // F3 (dw wave6): same honest-failure handling as purgeIds — a failed pre-purge snapshot is logged + stamped, not swallowed
    if (!(await dispatch('writeEventBackup', 'purge-all'))) console.error('[todo] purge-all proceeded WITHOUT its pre-delete event snapshot (see eventBackupLastError)')
    // Round-3 P1 (parity with purgeIds): permanently deleted tasks still bound by focus detach first
    const at = rootState && rootState.tomato && rootState.tomato.attachTodo
    if (at && ids.includes(at.taskId)) dispatch('tomato/attach', null, { root: true })
    // DB rows first, then files; converge only on success — a failed purge IPC keeps the local rows (they would revive on restart)
    let purged = false
    try {
      const res = await window.todoAPI.purgeRecycleBin()
      // [J15 2026-10-22] main returns the PURGED IDS ARRAY (live j14b/j14c), never `true` — any array (incl. empty) is an ACK; only a rejection is failure
      purged = res === true || Array.isArray(res)
    } catch (err) { reportError('purgeRecycleBin', err) }
    if (!purged) return false
    // Attachment cleanup aligned with per-item permanent deletion (main's purgeRecycleBin deletes rows only, not files);
    // [C15, same class as purgeIds] cleanup failures are logged, not swallowed
    // Perf (purge batch): ONE delete-todo-files-many IPC for the whole bin instead of a per-id readdir+unlink IPC each.
    try { if (window.todoAPI.deleteTodoFilesMany) await window.todoAPI.deleteTodoFilesMany(ids) } catch (err) { reportError('deleteTodoFilesMany', err) }
    // Drop the pre-delete chip snapshot meta too (rows are gone, the snapshot can never be restored)
    for (const id of ids) clearSnapshot(id)
    // maint-d7: parity with purgeIds/review M-C5/CLI purge — drop the purged rows' estimate meta keys (local mirror; DB keys are purged server-side per row).
    try { pruneEstimatesForPurged(ids) } catch {}
    // W80-F4: parity with purgeIds — the whole bin's membership keys die with the rows
    await dropTaskProjectKeys(ids)
    // Round-3 P1/D17 + Project V2: scrub ALL live categories AND native Project V2 projects (CLI parity).
    const purgedOwnerIds = milestoneOwnerIds(rootState)
    commit('hardRemove', ids)
    await scrubMilestonesForPurged(purgedOwnerIds, ids)
    // F2 2026-10-19: same dangling-predecessor strip as purgeIds (survivors = live rows only here).
    await stripPurgedPredecessors({ dispatch, state }, ids)
    // Same resurrect guard as purgeIds: rows + files + snapshots are gone, undo must not cross this
    // generation. [TL-6] historyBarrier (see purgeIds): targeted re-baseline instead of a whole-stack wipe.
    commit('historyBarrier')
    dispatch('writeCriticalBackup')
    return true // QC r1: boolean success flag — RecycleBinView.clearAll toasts error instead of false success
}

/** Recycle bin auto-expiry purge: deleted rows past N days by their deletedAt are permanently deleted (N=0 never).
      Clock sanity check: when the system clock jumps back/forward more than 48h (BIOS battery loss, manual change), skip this round of auto purge,
      preventing the accident of "clock set to the future → startup hard-deletes the whole recycle bin" (finalized in the 2026-08-29 release review). */
export async function purgeExpiredRecycleCore ({ state, rootState, dispatch }, { force = false } = {}) {
    const days = rootState.settings.recycleBinAutoDeleteDays
    if (!days) return
    const now = Date.now()
    let lastPurgeAt = 0
    try { lastPurgeAt = parseInt(localStorage.getItem('recycleLastPurgeAt') || '0', 10) || 0 } catch { /* no record */ }
    // Only guards against "the clock being set into the past" (rolling back shrinks cutoff which is tolerable, but the real risk is a forward jump mass-hard-deleting:
    // now < lastPurgeAt means the clock was rolled back, skip this round); long forward gaps (days away without opening the app) are normal, not blocked
    if (lastPurgeAt && now < lastPurgeAt - 60000) {
      console.warn('[todo] system clock rollback detected, skipping trash auto-purge this round')
      return
    }
    // U-8 (2026-09-20) same-day dedupe: computeViews dispatches this on every rebuild, so one day used
    // to run the cutoff scan (and the pre-attempt stamp) many times. Once per LOCAL CALENDAR DAY is the
    // semantic (not a 24h interval); `force` bypasses it for tests/manual triggers.
    if (!force && lastPurgeAt && dayjs(lastPurgeAt).isSame(dayjs(), 'day')) return
    // Calendar-day basis: roll back N days from today at midnight, avoiding boundary drift from "deleted at an arbitrary moment"
    // [F2 2026-10-19] cutoff trusts ONLY deletedAt: legacy rows without it (fallback updateTime)
    // were indefinitely renewed by bin auto-save bumps — such rows now opt OUT of auto-purge.
    const cutoff = +dayjs().startOf('day').subtract(days, 'day')
    const ids = state.recycleList.filter(t => (Number(t.deletedAt) || 0) > 0 && t.deletedAt < cutoff).map(t => t.taskId)
    try {
      if (ids.length) await dispatch('purgeIds', ids)
    } finally {
      // U-8: the stamp moved AFTER the purge attempt — stamping up front meant a failed attempt (hardDelete
      // errors) was recorded as done for the rest of the day and never retried. The attempt has now
      // completed (success or its logged per-id failures), so the day is consumed either way.
      try { localStorage.setItem('recycleLastPurgeAt', String(now)) } catch { /* ignore */ }
    }
  }

/** [F2 2026-10-19 purge-preds fix] strip purged ids from survivors' predecessors via the normal update
 *  channel (updateTodoFields — durable write + views/reminders follow). Removing edges can never close a
 *  cycle (the write-time wouldCycle guard stays silent); bin rows are covered too — a restore hands their
 *  predecessors back to the live table verbatim. */
async function stripPurgedPredecessors (ctx, done) {
  const dead = new Set(done)
  const st = ctx.state || {}
  for (const t of [...(st.todoList || []), ...(st.recycleList || [])]) {
    let preds
    try { preds = parsePredecessors(t.predecessors) } catch { continue }
    if (!preds.some(p => dead.has(p))) continue
    try { await ctx.dispatch('updateTodoFields', { taskId: t.taskId, patch: { predecessors: preds.filter(p => !dead.has(p)), status: 'update' } }) } catch (e) { reportError('purge:stripPredecessors', e) }
  }
}
