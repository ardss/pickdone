/**
 * EditPanel save pipeline -- dirty-flag debounce queue (extracted from EditPanel.vue, 2026-09-12 S4 split).
 *
 * The save pipeline is the panel's global lifeline: child components only emit change events;
 * EditPanel.vue owns the state (subList/imgList/fileList/e) and funnels every mutation through
 * this queue. Semantics are ported verbatim from the original inline implementation:
 *
 * - queueSave(patch): debounce 350ms; on fire, merge the immediate patch with all dirty-flag
 *   fields (read at callback time), drain the flags, then dispatch todo/updateTodoFields once.
 *   The taskId is snapshotted at ENQUEUE time so switching tasks within the debounce window can
 *   never write A's edits onto B. Dispatch failure restores the drained keys into the dirty map
 *   (same retry semantics as flushSave) and surfaces the failure banner.
 * - flushSave(): immediate drain + dispatch of dirty fields MERGED with the still-pending debounce
 *   patch (H1 2026-09-16: clearTimeout used to discard the queued patch — edits made <350ms before
 *   a flush were silently lost); on failure the
 *   drained keys are restored into the dirty map so a later queueSave/flush retries them.
 * - markDirty(k): flag a list-style field (subtasks/imgs/files/preds) whose value is collected
 *   lazily via opts.dirtyPatchFor at drain time.
 * - takeDirty(keysFilter): drain ONLY the listed keys' flags and return their patch fragments
 *   (used by restoreFromBin, which persists subtasks/imgs/files). Unlisted dirty flags survive so
 *   a later queueSave/flushSave still persists them — draining all flags while returning only a
 *   subset silently dropped edits (2026-09-12 S5 fix).
 * - boot(): dirty state becomes live. The panel's immediate watchers fire before created(), so
 *   flush calls before boot are silent no-ops (same guard as the original `_dirtyFlags` check).
 */

export function createSaveQueue (store, opts) {
  const getTaskId = opts.getTaskId || (() => null)
  const dirtyPatchFor = opts.dirtyPatchFor || (() => ({}))
  const debounceMs = opts.debounceMs == null ? 350 : opts.debounceMs
  let timer = null
  let dirty = {}
  let booted = false
  // [w46 F1 P2] Ownership of the dirty flags: the taskId the flags were marked for. The map is
  // global to the queue, so after a failed flush on task A followed by a switch to task B, the
  // flags used to survive the switch and the next flush serialized them via dirtyPatchFor —
  // which reads the CURRENT panel lists — dispatching A's intent onto B's row (A's edit lost +
  // B clobbered + a spurious failure banner). Draining now verifies the owner matches the
  // current task and drops stale flags otherwise.
  let dirtyOwner = null

  const markDirty = (k) => {
    const cur = getTaskId()
    if (dirtyOwner != null && cur != null && String(dirtyOwner) !== String(cur) && Object.keys(dirty).length) {
      console.warn('[editSave] dropping dirty flags owned by task ' + dirtyOwner + ' — current task is ' + cur)
      dirty = {}
    }
    if (cur != null) dirtyOwner = cur
    dirty[k] = 1
  }

  const snapshot = (keys) => {
    const patch = {}
    for (const k of keys) Object.assign(patch, dirtyPatchFor(k) || {})
    return patch
  }

  /** Drain flags; with keysFilter only the listed keys are drained and returned (others stay dirty). */
  const drain = (keysFilter) => {
    const keys = Object.keys(dirty)
    if (!keys.length) return { keys: [], patch: {} }
    // [w46 F1] stale-owner guard: never serialize flags belonging to a previous task with the
    // current task's list data. The flags are dropped (their owning task's panel is gone) —
    // serializing them would misattribute another task's edits onto this row.
    const cur = getTaskId()
    if (dirtyOwner != null && cur != null && String(dirtyOwner) !== String(cur)) {
      console.warn('[editSave] dropping dirty flags owned by task ' + dirtyOwner + ' — current task is ' + cur)
      dirty = {}
      dirtyOwner = null
      return { keys: [], patch: {} }
    }
    if (!keysFilter) {
      dirty = {}
      return { keys, patch: snapshot(keys) }
    }
    const taken = keys.filter(k => keysFilter.includes(k))
    for (const k of taken) delete dirty[k]
    return { keys: taken, patch: snapshot(taken) }
  }

  /** Re-mark drained keys after a failed flush, merged with anything marked since (same merge
   *  order as the original). [w46 F1] the flags keep the FAILED dispatch's target as their owner
   *  so a later task switch cannot serialize them onto another row. */
  const restore = (keys, ownerTaskId) => {
    const restored = {}
    for (const k of keys) restored[k] = 1
    dirty = Object.assign(restored, dirty)
    if (keys.length && ownerTaskId != null) dirtyOwner = ownerTaskId
  }

  /** [w16 P2 fix 2026-10-28] `pending` is now a MAP keyed by String(taskId) (entry: {taskId,
   *  patch}) — it used to be a single slot that queueSave's task-switch branch replaced wholesale,
   *  so a requeued failed dispatch for task A was silently overwritten by a later queueSave on
   *  task B (and vice versa) inside the debounce window. Same-task patches still merge. */
  let pending = {}

  /** Read back the pending entries in insertion order (values only). */
  const pendingEntries = () => Object.values(pending)

  /** Merge a patch into the pending slot of `taskId` (same-task patches merge; a different task
   *  gets its own slot — see the pending map comment above). */
  const setPending = (taskId, patch) => {
    const key = String(taskId)
    const cur = pending[key]
    pending[key] = { taskId, patch: cur ? Object.assign({}, cur.patch, patch) : Object.assign({}, patch) }
  }

  /** P2-5 (maint/dw 2026-09-23): re-queue a failed dispatch's immediate patch so retrySave / the
   *  next queueSave can actually replay it. Immediate fields (title, date, reminders) go through
   *  queueSave WITHOUT markDirty — they leave no trace in the dirty map, so the old catch blocks
   *  (which only restored dirty FLAGS) permanently dropped them. Each entry returns to its own
   *  per-taskId slot (same merge rule as queueSave: same-task patches merge). */
  const requeue = (entries) => {
    for (const queued of entries || []) {
      if (!queued || !Object.keys(queued.patch || {}).length) continue
      const cur = pending[String(queued.taskId)]
      // Newer pending edits must win over an older failed dispatch (mirror restore() above);
      // non-conflicting fields from the failed dispatch still survive for retry.
      setPending(queued.taskId, cur ? Object.assign({}, queued.patch, cur.patch) : queued.patch)
    }
  }

  const queueSave = (patch) => {
    clearTimeout(timer)
    // Race protection: snapshot the task id at enqueue time; the callback commits to the task "at enqueue time"
    setPending(getTaskId(), patch || {})
    timer = setTimeout(async () => {
      const entries = pendingEntries()
      pending = {}
      if (!entries.length) return
      const taskId = getTaskId()
      if (opts.onSaving) opts.onSaving(true)
      let drainedKeys = []
      const failedEntries = []
      // [w27 P2 fix 2026-11-01] success bookkeeping for the multi-task branch: the outer catch used
      // to restore(drainedKeys)+requeue(entries) wholesale, so entries that HAD landed were replayed
      // later as a stale-value LWW write over another window's newer edit. Track which entries
      // actually persisted and whether the drained dirty batch itself landed; only the unsuccessful
      // remainder is restored/requeued on failure.
      const succeededEntries = new Set()
      let drainedPersisted = false
      try {
        // [w30 P3] drain only when the dirty fields have a CURRENT task to land on: taskId null
        // (panel closed / row deleted mid-debounce) used to drain the flags unconditionally while
        // the `taskId && ...` guards below silently skipped the dispatch — the drained batch was
        // gone for good. Keeping the flags dirty preserves them for the next queueSave/flush.
        const { keys: drained, patch: dirtyPatch } = taskId ? drain() : { keys: [], patch: {} }
        drainedKeys = drained
        const sameTask = taskId && entries.length === 1 && entries[0].taskId === taskId ? entries[0] : null
        if (sameTask) {
          const all = Object.assign({}, sameTask.patch, dirtyPatch)
          if (Object.keys(all).length) {
            await store.dispatch('todo/updateTodoFields', { taskId, patch: all })
          }
        } else {
          // Aligned with flushSave (H1 follow-up): each queued entry commits to its ENQUEUE-time
          // task — patches must never be silently dropped just because the current taskId went
          // null; dirty fields drained meanwhile go to the CURRENT task, never merged onto an old
          // one (same split as flushSave's task-switched branch). Per-entry failure isolation: a
          // failed dispatch requeues only ITS OWN patch (w16 fix).
          for (const ent of entries) {
            if (!ent.taskId || !Object.keys(ent.patch).length) continue
            try {
              await store.dispatch('todo/updateTodoFields', { taskId: ent.taskId, patch: ent.patch })
              succeededEntries.add(ent)
            } catch (e) { failedEntries.push(ent) }
          }
          if (taskId && Object.keys(dirtyPatch).length) {
            await store.dispatch('todo/updateTodoFields', { taskId, patch: dirtyPatch })
            drainedPersisted = true
          }
          if (failedEntries.length) {
            // [w36 F1] same drainedPersisted guard as the outer catch below: when the dirty-field
            // dispatch already landed, re-flagging the drained keys would replay a PERSISTED batch
            // (stale-patch LWW overwrite risk) — only restore when the write never landed.
            if (!drainedPersisted) restore(drainedKeys, taskId)
            requeue(failedEntries)
            if (opts.onFail) opts.onFail()
          }
        }
        // [w20 P2 fix 2026-10-30] onDone must not fire when the multi-task branch just failed:
        // it used to run unconditionally, so a per-entry failure lit the onFail banner and then
        // extinguished it in the same tick ("已保存" while the writes were only requeued). The
        // sameTask success path still lands here (failedEntries stays empty; a sameTask dispatch
        // failure throws into the outer catch, which also skips onDone).
        if (!failedEntries.length && opts.onDone) opts.onDone()
      } catch (e) {
        // The dispatch failed: re-mark the drained keys (merged with anything marked since, same order
        // as flushSave) so a later queueSave/flushSave retries them. Without this the drained batch was
        // gone for good -- onFail surfaced the banner but the edits were silently never persisted.
        // P2-5: the queued IMMEDIATE patches are re-queued too — they never had dirty flags, so
        // restoring flags alone discarded them forever (retrySave spun on an empty pending).
        // [w27 P2 fix 2026-11-01] but ONLY the unsuccessful remainder: already-persisted entries
        // must never be replayed (their stale patch would LWW-overwrite newer edits made in
        // another window since), and the drained keys are only re-flagged when the dirty-field
        // dispatch itself never landed.
        if (!drainedPersisted) restore(drainedKeys, taskId)
        requeue(entries.filter(ent => !succeededEntries.has(ent)))
        if (opts.onFail) opts.onFail()
      } finally {
        if (opts.onSaving) opts.onSaving(false)
      }
    }, debounceMs)
  }

  const flushSave = () => {
    if (!booted) return Promise.resolve() // the immediate watcher fires before created; the dirty state is not yet initialized
    clearTimeout(timer)
    const outs = []
    const entries = pendingEntries()
    pending = {}
    const taskId = getTaskId()
    // [w30 P3] same no-current-task guard as queueSave: a null taskId must not drain the dirty
    // flags it cannot dispatch (`taskId && keys.length` below would skip the write and the batch
    // was silently lost). Undrained flags survive for the next flush/queueSave.
    const { keys, patch } = taskId ? drain() : { keys: [], patch: {} }
    const sameTask = taskId && entries.length === 1 && entries[0].taskId === taskId ? entries[0] : null
    if (sameTask) {
      // Same task: merge the pending debounce patch with the dirty fields into one dispatch (H1 fix —
      // previously clearTimeout here dropped `queued.patch` entirely).
      const all = Object.assign({}, sameTask.patch, patch)
      if (Object.keys(all).length) {
        // W22 P2: the failure must be OBSERVABLE to awaiting callers (ui/cleanupInlineCreated) — the
        // old .catch swallowed the rejection and resolved the flush, so the caller believed the save
        // landed and orphan-deleted the inline-created task. Each slot now settles to a boolean
        // (true = persisted, false = failed + already requeued/re-flagged); the return stays
        // Promise.all(outs) (the awaited contract anchored by wave-d-fixes).
        outs.push(store.dispatch('todo/updateTodoFields', { taskId, patch: all }).then(() => true, e => {
          restore(keys, taskId)
          requeue([sameTask]) // P2-5: the immediate half of the failed batch must survive too
          if (opts.onFail) opts.onFail()
          return false
        }))
      }
      return Promise.all(outs)
    }
    for (const ent of entries) {
      if (!ent.taskId || !Object.keys(ent.patch).length) continue
      // Task switched inside the debounce window: each queued entry still commits to its
      // enqueue-time task (same snapshot semantics as the debounce callback); dirty fields go to
      // the current task. [w16 fix] a failed entry requeues ONLY itself — never clobbers the
      // other tasks' pending slots.
      outs.push(store.dispatch('todo/updateTodoFields', { taskId: ent.taskId, patch: ent.patch }).then(() => true, e => {
        requeue([ent])
        if (opts.onFail) opts.onFail()
        return false
      }))
    }
    if (taskId && keys.length) {
      outs.push(store.dispatch('todo/updateTodoFields', { taskId, patch }).then(() => true, e => {
        // Restore the dirty flags for the keys that failed to persist and surface the failure banner
        restore(keys, taskId)
        if (opts.onFail) opts.onFail()
        return false
      }))
    }
    // Review P2 (2026-09-22): the flush promise is now RETURNED so callers (ui/closeEditCleanup's
    // orphan cleanup) can await the pending dispatch — previously fire-and-forget, forcing the
    // cleanup to guess with a fixed 60ms sleep while a fast typist's title was still in flight.
    return Promise.all(outs)
  }

  /** [W43-F1 fix1] "adopt remote" path: the user explicitly chose the peer copy (refreshFromStore),
   *  so any unsaved local patch inside the 350ms debounce window must be DISCARDED, not flushed —
   *  a flush would write the stale local patch over the remote row the user just asked to adopt
   *  (stale-patch LWW overwrite of the peer edit). Drops the pending debounce map, the debounce
   *  timer and the dirty flags wholesale. */
  const discardPending = () => {
    clearTimeout(timer)
    timer = null
    pending = {}
    dirty = {}
    dirtyOwner = null
  }

  return {
    queueSave,
    flushSave,
    discardPending,
    markDirty,
    /** Drain only `keysFilter` flags, returning their patch fragments (other flags stay dirty). */
    takeDirty: (keysFilter) => drain(keysFilter).patch,
    clearTimer: () => clearTimeout(timer),
    boot: () => { booted = true }
  }
}

/** [w30 P0] enqueue-vs-persisted probe factory. todo/updateTodoFields resolves when the write is
 *  ENQUEUED (safeUpsert retry queue in store/helpers/todoPendingUpserts.js), not when SQLite has
 *  the row — the consumer cannot tell from the dispatch result alone. This probe schedules a
 *  short deferred check of the pending-queue seam after a save settles: an entry with the same
 *  taskId still present means "queued, not persisted" and the caller lights its weak
 *  "保存未确认" hint (the authoritative persist-result signal lives in the territory-frozen
 *  store/todo.js — the complete fix needs that ban lifted; the w30 report documents the gap).
 *  `pendingEntries` is the seam getter (pendingUpserts); `delayMs` defaults to 2000 — one settle
 *  window for the in-flight command-bus commit that safeUpsert fired.
 *  [w31 P1] `flush` (optional) upgrades the probe from hint-only to auto-retry: a stillQueued
 *  verdict schedules a re-dispatch after a backoff interval (backoffBaseMs x2 per consecutive
 *  unconfirmed verdict, backoffMaxMs cap) and re-probes after each attempt — the unconfirmed save
 *  recovers without user action. Terminal failures (classifyReplayFailure) drop the queued entry,
 *  so the loop stops on its own; a transient failure stays queued and keeps the backoff growing. */
export function createPersistProbe (pendingEntries, { delayMs = 2000, backoffBaseMs = 2000, backoffMaxMs = 30000, flush = null } = {}) {
  let timer = null
  let unconfirmedStreak = 0
  let epoch = 0
  const reprobe = (taskId, onVerdict, gen) => {
    if (gen !== epoch) return
    if (timer) { clearTimeout(timer); timer = null }
    const queued = pendingEntries()
    const stillQueued = taskId != null && queued.some(en => en && en.params && en.params.taskId === taskId)
    if (!stillQueued) unconfirmedStreak = 0
    if (stillQueued) console.warn('[edit-panel] save unconfirmed: row still in safeUpsert pending queue, taskId=' + taskId)
    onVerdict(!!stillQueued, taskId)
    if (gen !== epoch) return
    if (stillQueued && flush) {
      const wait = Math.min(backoffBaseMs * Math.pow(2, unconfirmedStreak), backoffMaxMs)
      unconfirmedStreak += 1
      timer = setTimeout(() => {
        timer = null
        if (gen !== epoch) return
        let r = null
        try { r = flush() } catch (e) { console.error('[edit-panel] persist auto-retry flush threw:', e) }
        Promise.resolve(r).catch(() => {}).then(() => {
          if (gen !== epoch) return
          reprobe(taskId, onVerdict, gen)
        })
      }, wait)
    }
  }
  return {
    /** Cancel a pending probe / retry (panel unmount / a newer save supersedes it). */
    cancel () {
      epoch += 1
      if (timer) { clearTimeout(timer); timer = null }
      unconfirmedStreak = 0
    },
    /** Schedule the probe for `taskId`; `onVerdict(stillQueued, taskId)` fires per probe round. */
    schedule (taskId, onVerdict) {
      this.cancel()
      const gen = epoch
      timer = setTimeout(() => { timer = null; reprobe(taskId, onVerdict, gen) }, delayMs)
    }
  }
}
