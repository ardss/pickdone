/** Todo/DB domain IPC handlers (pure relocation from index.js registerIpc). Each module exports (ctx) => ({ channel: fn }). */
const log = require('electron-log')
require('../log-isolation') // test isolation: redirect electron-log file transport into TODO_DB_DIR/TODO_USER_DATA_DIR
const fs = require('fs')
const path = require('path')
const tomatoFloat = require('../tomato-float')
const scheduler = require('../scheduler')
const appAudit = require('../audit')
const { makeAssertMainWindow, purgeAttachmentFiles, filterSharedAttachmentFiles, commitKeysOf, makeSyncKick } = require('./shared')
const { evalFloatLedger } = require('../float-ledger')
const { collectOwnedAttachmentFiles } = require('../attachment-ownership')
const bus = require('../command-bus')

// C6 (2026-10-02): see 'commands:commit' — one constant, one door.
const COMMANDS_COMMIT_MAX = 1000

module.exports = function todoHandlers (ctx) {
  const {
    isLocked, isLockWindow, getMainWindow,
    resyncDbWatch, broadcastTomatoRecordsChanged, broadcastTodosChanged, dbApi, attachDir,
    notifySyncChange,
  } = ctx
  // D3 (2026-09-24) dbCall dependency injection: the db handle comes from ctx (index.js injects
  // it; tests can pass a fake). Fallback keeps direct requires of this module working.
  const dbm = ctx.dbm || require('../db')

  const assertMainWindow = makeAssertMainWindow(getMainWindow)

  // ---- Command-bus post-commit fanout (subscribers, never second writers) ----
  // Registration is idempotent (same-name hooks replace, command-bus.onCommit) — this module
  // function runs once per registerIpc, but re-registering must not duplicate hooks.
  // - 'ls-mirror': meta/settings commits kick the sync pipeline (peers + CLI settings watcher
  //   mirror notice). Previously the handler's trailing notifySyncChange on every write path;
  //   semantics unchanged (fire-and-forget best-effort kick).
  // - 'undo-barrier': our own write just touched the DB/-wal — re-baseline the external-write
  //   watcher immediately, otherwise the next poll mistakes our write for an external one
  //   (full reload + undo-stack wipe). Previously inline after db.call; semantics unchanged.
  // Arch review 2026-09-22 rec #5: a THROWING notifySyncChange no longer loses the kick
  // silently — makeSyncKick counts it, defers it, and retries one-shot (next commit + timer).
  const kickSync = makeSyncKick(op => notifySyncChange(op))
  bus.onCommit('ls-mirror', ({ row, op, payload }) => {
    if (!notifySyncChange) return
    // Phase 2: machine-local-key commits kick nothing — peers can never consume them
    // (firedReminders watermark, cliSync/cliTomato command slots, sync.* bookkeeping...).
    // The manifest's localKeys classifier is the single source for "local" here.
    // D6 P2 (2026-09-21): key extraction moved to shared.classifyCommitKey — the old inline
    // ternary misclassified row-list payloads (setting.putMany: payload[0] is a row OBJECT, taken
    // wholesale as "the key" → never local) and saw undefined for bare string payloads
    // (meta.delete 'k') → machine-local writes kicked pointless sync rounds.
    // W71 F2 (P3): row-list payloads used to be classified by payload[0].key ONLY — a MIXED
    // batch (some machine-local keys, some global) whose first element happened to be local
    // skipped the sync kick entirely while its global elements still needed to reach peers.
    // Classify per element instead: skip the kick only when EVERY element's key passes
    // row.localKeys (any global key in the batch must kick).
    const keys = commitKeysOf(payload)
    if (keys.length && typeof row.localKeys === 'function' && keys.every(k => row.localKeys(k))) return
    kickSync.kick(op)
  })
  bus.onCommit('undo-barrier', () => { try { const rw = resyncDbWatch(); if (rw) rw() } catch { /* best-effort */ } })

  // Whitelist of DB ops callable by the renderer: only reads + safe writes pass.
  // Unlike dbm.isWriteOp: this whitelist governs "callable from any renderer window", while isWriteOp governs "whether reloadAll/broadcast is triggered".
  // ⚠️ The whitelist must cover the renderer's real call surface: the cli/check-ipc-op-coverage.cjs gate statically cross-checks
  // (the full set of dbCall/dbCall?.( ops in the renderer ⊆ this list); two missed checks once silently broke features entirely (filterList/bumpSnow).
  // hardDelete is a dangerous write, but the renderer's recycle-bin "delete permanently" uses it for single items, so it stays on the whitelist;
  // purgeRecycleBin/purgeSeedTodos go through dedicated main-process channels below, not through this whitelist.
  const ALLOWED_RENDERER_OPS = new Set([
    'getById', 'getAll', 'queryTodos', 'getMeta', 'deleteMeta',
    // CONTRACT (2026-09-20, F-UI): batch meta read (read-only, ANY window — replaces per-key getMeta loops)
    'getMetaMany',
    // Project-v2 only: filtered read-only enumeration for backup, not arbitrary meta key listing.
    'projectV2Keys',
    'upsert', 'upsertMany', 'commitSyncBatch', 'hardDelete', 'hardDeleteMany', 'setMeta',
    'getAllCategories', 'upsertCategory',
    // Filter CRUD (filterUpsert/filterDelete are user-level safe writes, same as upsertCategory) + count reads
    'filterList', 'filterUpsert', 'filterDelete', 'countAll', 'countSeedTodos',
    // Atomic accumulation of pomodoro focus minutes (a safe write preventing concurrent overwrites; missing it once silently lost pomodoro credit)
    'bumpSnow',
    // Plan-chip row storage (2026-09-03 root fix): read/write at atomic-operation granularity, single-field validation at the db layer, no whole-package overwrite surface
    'planAll', 'planAddMany', 'planUpdateChip', 'planRemoveIds',
    'planMoveTask', 'planDeleteTask', 'planDeleteTaskDay', 'planPrune',
    // 番茄账本行存储(2026-09-04 根修):主窗/浮窗/CLI 同表同 op,账本无整包覆盖面
    'tomatoAll', 'tomatoAppendMany', 'tomatoUpdateById', 'tomatoRemoveByIds', 'tomatoMigrateFromMeta',
    // tomatoGetById (D6 P2 2026-09-22): read-only indexed by-id ledger read (lock-gate narrowing +
    // available to renderers without scanning the whole table). Read-only → no manifest row needed.
    'tomatoGetById',
    // Settings/habits row table (P2 2026-09-16, docs/sync §4.2 blob split): per-key rows + tombstones;
    // whitelisted ahead of the Wave-2 renderer switch so the coverage gate's renderer⊆whitelist direction holds
    'settingsRowsAll', 'settingsRowPut', 'settingsRowPutMany', 'settingsRowDelete',
    // P3a LAN sync settings/status (2026-09-16): implemented in lan-sync-bootstrap.js, dispatched via
    // db-sync-ops.js; identity writes are main-window-only (same capability class as setMeta)
    'syncGetSettings', 'syncSetEnabled', 'syncGetStatus', 'syncGetPairingCode', 'syncSetName', 'syncPairWithCode',
    // Device Center (2026-09-17): two-way confirmed pairing — answer the inbound pair-request
    // dialog, or dial a peer and ask. Implemented in lan-sync-bootstrap.js via db-sync-ops.
    // syncUnpairPeer (2026-09-19 UX review): Device Center unpair — rotates the shared pairing
    // secret (destructive, confirm-dialog gated in the UI), same capability class as syncSetEnabled.
    // X4 (2026-09-20): meta conflict backup recovery — list (read-only) + restore (writes the
    // original key back; main-window-only like the other data-mutating sync ops)
    'syncPairRespond', 'syncPairRequest', 'syncUnpairPeer', 'syncConflictBackupsList', 'syncConflictBackupRestore',
    // syncSetPeerAlias (round-2 P1 2026-09-21): machine-local per-peer display alias for Device Center —
    // writes a sync.peerAlias.<deviceId> settings row, main-window-only like the other data-mutating sync ops
    'syncSetPeerAlias',
    // queryEpisodesByTask (pd20 S3): read-only episode read for the EditPanel 'continue work'
    // section (impl db-episode-ops.cjs; read-only → any window, no manifest row — tomatoGetById class)
    'queryEpisodesByTask',
    // querySourcesByTask (pd20 handoff copy): read-only source-ref read feeding the Copy-Handoff
    // button's buildHandoff(sources) input (impl db-episode-ops.cjs; same read-only class as above)
    'querySourcesByTask',
    // queryEpisodesByCategory (pd20 P1-01): read-only per-task episode rollup for the ProjectView
    // 'work handoff' section (impl db-episode-ops.cjs; same read-only class as queryEpisodesByTask
    // — any window, no manifest row)
    'queryEpisodesByCategory',
    // pd20 (2026-11-03): the EditPanelWork 'continue work' forms write episodes + source links
    // through the SAME bus door — the six domain writes are non-internal manifest rows now.
    'episodePut', 'episodeRemoveIds', 'sourcePut', 'sourceRemoveByIds', 'taskSourcePut', 'taskSourceRemove',
    // pd20 S1 closure (migration v14): the EditPanelWork finding/decision forms write through
    // the SAME bus door — the four domain writes are non-internal manifest rows (episode-family class).
    'findingPut', 'findingRemoveIds', 'decisionPut', 'decisionRemoveIds',
    // queryFindingsByTask / queryDecisionsByTask (pd20 S1 closure): read-only finding/decision
    // view models for the EditPanelWork blocks + handoff (impl db-episode-ops.cjs; same
    // read-only class as queryEpisodesByTask — any window, no manifest row)
    'queryFindingsByTask', 'queryDecisionsByTask'
  ])

  // Dangerous DB ops: batch write/batch delete/arbitrary meta write. Capability-wise aligned with "dangerous channels main-window only" —
  // a compromised float/lock-screen window could previously wipe the whole database in bulk or change any meta via todo-db:call (audit 2026-09-01).
  // The renderer's real call surface has been verified: all three only occur in the main window (store/utils/main.js); auxiliary windows have no legitimate callers.
  // Review-P1 (2026-09-22): the four pairing-establishment ops are a STRICTLY higher capability
  // than unpair/rename (pairing routes the whole DB to a new peer) — they join the main-window set.
  // C4 (2026-09-26): hardDelete joins its batch sibling — it permanently deletes the row AND
  // the task's owned attachment files on disk, so an aux window (float / quick-add / lock
  // screen) must not be able to invoke it either. The legit caller is the recycle-bin single
  // purge, which only ever mounts in the main window (RecycleBinView route).
  const MAIN_WINDOW_ONLY_OPS = new Set(['upsertMany', 'commitSyncBatch', 'hardDeleteMany', 'hardDelete', 'setMeta', 'deleteMeta', 'syncSetEnabled', 'syncSetName', 'syncUnpairPeer', 'syncConflictBackupRestore', 'syncSetPeerAlias', 'syncPairWithCode', 'syncPairRespond', 'syncPairRequest',
    // P2-3 (R4 2026-09-21): the pairing code routes the whole DB to whoever holds it — same
    // capability class as the pairing-establishment ops. Verified: the only renderer caller is
    // SettingsSyncTab.vue (main-window settings page, via utils/lanSync.getPairingCode).
    'syncGetPairingCode',
    // Domain-1 F-A3 (2026-09-23): settings-row writes join the main-window set. They were
    // whitelisted for ANY window — a trapped float window could write arbitrary settings_rows
    // (habits/settings rows) and LWW-fan the row out to every peer. The legitimate surface is
    // the main-window settings page (same class as syncSetPeerAlias; grep confirmed the only
    // renderer route is utils/commandBus.js 'setting.put*' from main-window stores).
    'settingsRowPut', 'settingsRowPutMany', 'settingsRowDelete'])

  // Shared execution core for BOTH routes into the bus era:
  //   'todo-db:call'   — legacy op-keyed channel (reads pass through untouched; writes are
  //                      routed through the command bus by the manifest reverse index)
  //   'commands:commit' — the Phase-1 write door (entity/verb, batch-capable)
  const execDbCall = (e, op, params, opts) => {
      // While the security lock is active: only the lock-screen window may write (prevents the pomodoro float/injected windows from reading or writing data around the lock)
      if (isLocked() && !isLockWindow(e.sender)) {
        // 浮窗到点落番茄账是合法后台行为:锁屏期间放行浮窗自身的番茄追加类写(只挡读/危险写,威胁模型针对绕锁读写)。
        // D3 (2026-09-24): the floatLedger date-boundary/row-existence decision (incl. its
        // dbm.call queries) moved verbatim to src/main/float-ledger.js — same inputs, same verdict.
        const floatLedger = evalFloatLedger({ op, params, isSelfSender: tomatoFloat.isSelfSender(e.sender), call: (o, p) => dbm.call(o, p) })
        if (!floatLedger) throw new Error('app is locked')
      }
      // Write-op whitelist: callable by the renderer; other ops must go through main-process methods (prevents XSS injecting arbitrary ops)
      if (!ALLOWED_RENDERER_OPS.has(op)) {
        log.warn('[IPC] 拒绝渲染端 op:', op, 'from sender:', e.sender.id)
        throw new Error('DB op not allowed: ' + String(op))
      }
      if (MAIN_WINDOW_ONLY_OPS.has(op)) assertMainWindow(e)
      // Pre-write snapshot for upsert only (single indexed read): the audit trail needs the previous row to
      // tell done/undo/delete/restore/subtask apart. Must run BEFORE dbm.call overwrites the row; best-effort.
      let auditBefore = null
      if (op === 'upsert' && params && params.taskId != null) {
        try { auditBefore = dbm.call('getById', String(params.taskId)) } catch { /* null → coarse action */ }
      }
      // C11 (daily 2026-09-24): the audit snapshot above and the bus write below are NOT atomic —
      // a CLI/sync write can interleave, so the derived action label (create/delete/done/...)
      // inferred from `before` can describe a base row the write never landed on. Detect the
      // stale-base case via the row's version stamp: if the caller's payload carries a version
      // that differs from the pre-write DB row's version, the write was made from a DIFFERENT
      // base than the snapshot — the specific action label is untrustworthy, so the audit entry
      // is downgraded to a coarse 'edit' (recordCustom) instead of a mislabeled specific action.
      let auditStampMismatch = false
      if (auditBefore && params && typeof params === 'object' &&
          params.version != null && auditBefore.version != null) {
        auditStampMismatch = Number(params.version) !== Number(auditBefore.version)
      }
      // P3 (R4 2026-09-21): per-item hard delete used to orphan the task's attachment files on disk —
      // only the db:purge-recycle-bin channel did files-before-rows. Collect the owned files BEFORE
      // the row goes (collect failure must not block the delete: log and skip cleanup), then remove
      // them after the write landed.
      let hardDeleteFiles = null
      let hardDeleteId = null
      if (op === 'hardDelete' && params != null) {
        try {
          // D3 (2026-09-24): the owned-file collection moved to the electron-free domain module
          // src/main/attachment-ownership.js (collectOwnedAttachmentFiles) — same filter, same call.
          hardDeleteId = String(Array.isArray(params) ? params[0] : params)
          hardDeleteFiles = collectOwnedAttachmentFiles(attachDir, hardDeleteId)
        } catch (err) { log.warn('[IPC] hardDelete attachment collect failed (files may be orphaned):', err) }
        // Lifecycle (2026-10-02): files BEFORE the commit — the unlink used to run only AFTER the
        // bus commit landed, i.e. rows-before-files, the exact order main-ipc-8 rejected for the
        // db:purge-recycle-bin channel: a failed/interrupted unlink (or a crash between commit and
        // unlink) orphans the private file with its owning row already gone — nothing can ever
        // reach it again. The inverse residual (commit fails after files deleted) is the accepted
        // direction: recycle-bin/live rows survive pointing at missing files and the renderer's
        // missing-file guard shows "not yet synced" (benign). Per-file failures stay warn-only.
        // The alias prune rides the same sweep: entries whose target file just died must not keep
        // resolving the dead key forever.
        if (hardDeleteFiles && hardDeleteFiles.length) {
          // W30 (P2, F2 follow-up): shared-reference guard — the row being hard-deleted dies with
          // its references (excluded below), but a copy-pasted / repeat-template-shared key must
          // survive if ANY other row (live or tombstone) still points at it. Fail-open on the db
          // scan = old unconditional unlink, same tradeoff as delete-file.
          // W62 F2 (2026-11-17): the guard scan is narrowed to rowsWithLocalAttachmentRefs — only
          // rows whose image/files columns contain a local:// key can contribute references to
          // filterSharedAttachmentFiles (its keyOfUrl returns null for anything else), so skipping
          // the non-attachment rows is outcome-equivalent for the guard without materializing the
          // whole todos table for a single-row delete.
          let allRows = null
          try { allRows = dbm.call('rowsWithLocalAttachmentRefs') || [] } catch { allRows = null }
          hardDeleteFiles = filterSharedAttachmentFiles(hardDeleteFiles, { rows: allRows, excludeIds: hardDeleteId != null ? [hardDeleteId] : [] })
          const dir = attachDir()
          for (const f of hardDeleteFiles) {
            try { fs.unlinkSync(path.join(dir, f)) } catch (err) { if ((err && err.code) !== 'ENOENT') log.warn('[IPC] hardDelete attachment file removal failed (pre-commit):', f, err) }
          }
          try { require('../attachments').pruneMissingAliases() } catch { /* alias prune is best-effort */ }
        }
      }
      // W52 F2a: batch twin of the hardDelete sweep above. The renderer's recycle-bin BATCH purge
      // goes commands:commit -> todo.hardDeleteMany (store/todo.js), which used to land straight in
      // db-bulk-ops with NO attachment cascade — the files of every purged row were orphaned on disk
      // forever and the alias table never pruned. Same collect -> shared-ref-guard -> unlink sweep,
      // same files-BEFORE-the-commit order (see the Lifecycle comment above), per-id collect with a
      // warn-only failure so one unreadable id cannot block the whole batch.
      if (op === 'hardDeleteMany' && params != null) {
        try {
          const batchIds = (Array.isArray(params) ? params : [params]).map(String)
          const collected = []
          for (const id of batchIds) {
            try { collected.push(...collectOwnedAttachmentFiles(attachDir, id)) } catch (err) { log.warn('[IPC] hardDeleteMany attachment collect failed for', id, '(files may be orphaned):', err) }
          }
          if (collected.length) {
            let allRows = null
            // W95 FC (W62-F2 parity): the batch guard scan is narrowed to rowsWithLocalAttachmentRefs —
            // only rows whose image/file columns contain a local:// key can contribute references to
            // filterSharedAttachmentFiles (its keyOfUrl returns null for anything else), so skipping
            // the non-attachment rows is outcome-equivalent for the guard without materializing the
            // whole todos table for a batch purge. (db:purge-recycle-bin keeps its full read — its
            // row set is load-bearing for id derivation, not just the guard.)
            try { allRows = dbm.call('rowsWithLocalAttachmentRefs') || [] } catch { allRows = null }
            const doomed = filterSharedAttachmentFiles(collected, { rows: allRows, excludeIds: batchIds })
            const dir = attachDir()
            for (const f of doomed) {
              try { fs.unlinkSync(path.join(dir, f)) } catch (err) { if ((err && err.code) !== 'ENOENT') log.warn('[IPC] hardDeleteMany attachment file removal failed (pre-commit):', f, err) }
            }
            try { require('../attachments').pruneMissingAliases() } catch { /* alias prune is best-effort */ }
          }
        } catch (err) { log.warn('[IPC] hardDeleteMany attachment sweep failed (files may be orphaned):', err) }
      }
      // Phase-1 command bus: every manifest write op goes through bus.commitOp (validation +
      // updatedAt stamping + post-commit fanout). Reads and not-yet-manifested ops keep the
      // direct db.call path verbatim. Oplog capture stays inside db.call (kept, per spec).
      const viaBus = !!bus.commandForOp(op)
      const isLedgerOp = dbm.LEDGER_WRITE_OPS.has(op)
      const unsuppress = isLedgerOp ? dbm.suppressLedgerHook() : null
      // finally is mandatory: if db.call throws (DB busy / constraint), a leaked suppression count
      // would silently mute ALL ledger broadcasts (incl. CLI writes) until process restart
      let r
      try {
        if (viaBus) r = bus.commitOp(op, params, opts)
        else r = dbm.call(op, params)
      } finally {
        if (unsuppress) unsuppress()
      }
      // P2 2026-09-12: the broadcast must never throw past this point — a synchronous send failure
      // (half-destroyed peer window) would reject the IPC invoke even though the DB write succeeded,
      // making the renderer treat a landed write as failed (retry paths / wrong UI state). Aligns with
      // the db.js setLedgerChangedHook contract: broadcast failure must not block the write; log only.
      if (unsuppress) { try { broadcastTomatoRecordsChanged(op, e.sender) } catch (err) { log.warn('[IPC] tomato-records broadcast failed (write already landed):', op, err) } }
      // Watch re-baseline: the bus's 'undo-barrier' hook owns this for bus-routed writes; the
      // inline line stays as defense-in-depth for any future write path not yet on the manifest
      // (idempotent pure-core re-baseline, r4 guard test pins the wiring).
      if (dbm.isWriteOp(op)) { try { const rw = resyncDbWatch(); if (rw) rw() } catch { /* best-effort */ } }
      // Lifecycle (2026-10-02): the owned-file removal moved ABOVE the bus commit (files-before-
      // rows, see the comment at the collect site) — nothing left to do here.
      // App-side audit: renderer-initiated writes append to the same JSONL trail the CLI writes
      // (userData/cli-audit.jsonl). No double-logging: CLI write commands hit db.js directly inside the
      // CLI process and never pass through this IPC handler. The settings mirror blob (setMeta
      // db.settingsState, persisted debounced on every settings change) is skipped as noise.
      // Fire-and-forget: audit failures must never break the IPC path.
      try {
        if (auditStampMismatch) {
          // C11: stale-base write (concurrent CLI/sync write between the snapshot and the
          // bus commit) — record the coarse 'edit' action explicitly instead of the
          // snapshot-derived (potentially wrong) create/delete/done label.
          appAudit.recordCustom('edit', [op], null, [], 'stale-base write: pre-write snapshot version differs from payload version (concurrent writer)')
        } else {
          appAudit.recordAppOp(op, params, { before: auditBefore, result: r })
        }
      } catch { /* best-effort */ }
      // Write-op determination lives in db.js's explicit WRITE_OPS list (do not fall back to regex: hardDeleteMany and others were once missed, leaving cross-window data stale)
      // setMeta writes only the meta table, not todos: skip reloadAll (settings/tomato/dayPlan mirrors are high-frequency writes; the previous full-reload path caused a reload storm); still broadcast so peer windows sync
      // 2026-09-25 single-caliber cleanup: the old trailing `if (!viaBus && notifySyncChange)` here
      // and on the ledger early-return were dead for writes (every whitelisted write op has a
      // manifest row → viaBus is always true; verified WRITE_OPS ∩ bus.commandForOp = only
      // setMetaMany lacks a row, and it is not on the renderer whitelist) — sync kicks ride the
      // 'ls-mirror' commit hook above, nothing else.
      if (op === 'setMeta') { broadcastTodosChanged(op, e.sender); return r }
      if (dbm.isWriteOp(op)) {
        // Single-task writes (upsert/bumpSnow) reschedule only that task's timers via scheduleOne instead of a
        // full reloadAll (whole-table scan + all timers torn down and rebuilt on every write). Fall back to
        // reloadAll for bulk ops, when the row is gone, or when the task still owes a catch-up: a PAST
        // reminder instance NOT yet in firedReminders needs reloadAll's missed-reminder path (watermark +
        // re-fire). A past instance that already fired is fully deduped — needsCatchUp returns false, so a
        // task whose reminders already fired no longer forces a full reloadAll on every edit (P1 2026-09-19).
        const tid = (params || {}).taskId
        const t = (op === 'upsert' || op === 'bumpSnow') && tid != null ? dbm.call('getById', String(tid)) : null
        // M2 P2 (2026-10-09, same caliber as csv-import settleAfterImport): the write has ALREADY
        // landed above (bus.commit/dbm.call returned) — a transient scheduler error (a throwing
        // timer rebuild, a torn meta read inside reloadAll) must not punch through ipcMain.handle
        // and make the renderer misread a landed write as failed (optimistic rollback + replay).
        try {
          if (t && !scheduler.needsCatchUp(t)) scheduler.scheduleOne(t)
          else scheduler.reloadAll(dbApi())
        } catch (err) { log.warn('[IPC] scheduler reload failed (write already landed):', op, err) }
        // P2-2 (R4 2026-09-21): reloadAll itself writes reminderLastSeenAt (a meta write that
        // touches the -wal) AFTER the earlier re-baseline in this function, so the external-write
        // watcher misclassified our own scheduler write as another external CLI write → spurious
        // full reload + undo-stack wipe. Re-baseline again AFTER reloadAll completes (same pattern
        // as the external-write kick in index.js; idempotent, cheap).
        try { const rw = resyncDbWatch(); if (rw) rw() } catch { /* best-effort */ }
      }
      // 账本行写:调度器不依赖番茄记录;广播由 db 层 setLedgerChangedHook 统一发(CLI 直写同样触发),此处只跳过 todos 全量重载
      if (op === 'tomatoAppendMany' || op === 'tomatoUpdateById' || op === 'tomatoRemoveByIds' || op === 'tomatoMigrateFromMeta') return r // sync kick rides the 'ls-mirror' hook (GAP-B, 2026-09-19)
      if (dbm.isWriteOp(op)) broadcastTodosChanged(op, e.sender) // exclude the originating sender, so optimistic updates are not clobbered by the echo
      // Reads kick NOTHING: the old trailing `if (!viaBus && notifySyncChange) notifySyncChange(op)` was
      // only live for reads (every write routes through the bus) and mislabeled every read as a
      // 'local-write:<op>' sync kick. Single caliber (2026-09-25): writes kick via 'ls-mirror' only.
      return r
    } // end execDbCall

  return {
    // --- DB (legacy op-keyed channel: reads pass through; writes route through the bus) ---
    'todo-db:call': (e, op, params) => execDbCall(e, op, params),

    // (Phase-3: the 'commands:manifest' preload warm-up channel is gone — the preload no
    // longer mirrors the manifest; bus routing is enforced here, main-side, in execDbCall.)

    // --- Phase-1 command bus write door (batch array supported) ---
    // Each entry: { entity, verb, payload, opts? }. Validation of the WHOLE batch happens
    // before any execution (unknown command = USAGE throw, never a silent no-op), then each
    // command runs through the exact same pipeline as the legacy todo-db:call route.
    // D6 P1 (2026-09-21) partial-commit contract: execution is NOT atomic (a db transaction
    // across bus fanout is explicitly out of scope). Entry k throwing after 0..k-1 committed
    // used to reject the whole invoke — the renderer rolled back its optimistic state while the
    // DB kept the earlier entries (divergence). Now a per-item failure returns a structured
    // result instead of throwing:
    //   { results, failedIndex: -1, error: null }                                  — all committed
    //   { results, failedIndex: k, error }  (results.length === k, entries 0..k-1 COMMITTED)
    // Callers decide what to do with the partial commit; entries after failedIndex were
    // never attempted.
    'commands:commit': (e, batch) => {
      const list = Array.isArray(batch) ? batch : [batch]
      // C6 (2026-10-02): the batch length was unbounded — a compromised/buggy renderer could
      // hand the write door an arbitrarily large array and tie up the main process resolving
      // + executing every entry. The legit surface (store/utils command-bus flushes) commits
      // at most a handful of commands per round; 1000 is orders of magnitude above any real
      // batch. Rejected with a coded error BEFORE any entry resolves (never a partial commit).
      if (list.length > COMMANDS_COMMIT_MAX) {
        const err = new Error('commands:commit batch too large: ' + list.length + ' > ' + COMMANDS_COMMIT_MAX)
        err.code = 'TOO_LARGE'
        throw err
      }
      const rows = list.map(cmd => {
        const { entity, verb } = cmd || {}
        return bus.resolve(entity, verb) // throws USAGE on unknown commands (before ANY execution)
      })
      const results = []
      for (let i = 0; i < list.length; i++) {
        const cmd = list[i]
        // D6 P2 (2026-09-21): preserveStamp is a MAIN-PROCESS capability (sync-apply replays
        // peer-carried LWW ages). It used to be trusted verbatim from any renderer — a forged
        // stale stamp via the IPC door would lose LWW forever. Strip it before bus.commit;
        // main-process callers use bus.commit directly and are unaffected.
        const opts = (cmd || {}).opts
        let safeOpts = opts
        if (opts && typeof opts === 'object' && 'preserveStamp' in opts) {
          safeOpts = Object.assign({}, opts); delete safeOpts.preserveStamp
        }
        try {
          results.push(execDbCall(e, rows[i].op, (cmd || {}).payload, safeOpts))
        } catch (err) {
          // W71 F2 (P3): the coded error class used to be flattened into the message string —
          // the renderer could not distinguish a USAGE rejection from a transient BUSY/locked
          // failure and retried permanent rejections. Carry the code alongside, symmetric with
          // the coded TOO_LARGE throw above (which reaches the renderer as err.code on the
          // invoke rejection).
          return { results, failedIndex: i, error: String((err && err.message) || err), errorCode: (err && err.code) || null }
        }
      }
      return { results, failedIndex: -1, error: null }
    },

    // --- Dangerous purge: dedicated channels (bypassing the todo-db:call whitelist); only the main window may call (UI already double-confirms),
    //     float/quick-add/lock-screen and all other renderer windows are rejected ---
    'db:purge-recycle-bin': (e) => {
      assertMainWindow(e)
      if (isLocked()) throw new Error('locked')
      // Files before rows, for real (main-ipc-8, 2026-09-22): the old comment claimed this order
      // while the code did the opposite — bus.commit first (rows physically gone) THEN
      // purgeAttachmentFiles, whose per-file failures are warn-only (handlers/shared.js). A failed/
      // interrupted file delete after the commit permanently orphaned private attachment files with
      // their owning rows gone. Now the files are removed BEFORE the commit: if the commit then
      // fails, recycle-bin rows survive pointing at already-deleted files — the renderer's
      // missing-file guard shows "not yet synced" instead, a benign outcome vs. an orphaned
      // private file that nothing can ever reach again.
      // D18-DOM2 (#10, 2026-10-02, documented divergence — do NOT "align" blindly): the CLI purge
      // (cli/lib.js purgeRecycleBin, cli-4 invariant) does the OPPOSITE order — rows commit FIRST,
      // files/meta die after — because its failure model is the command bus, where a failed commit
      // must never leave rows pointing at already-deleted files. Each channel's order is load-bearing
      // for its own failure surface (main = IPC with a renderer missing-file guard; CLI = bus commit);
      // re-derive BOTH failure models before changing either side.
      // D6 P1 (2026-09-21): a collect failure aborts the purge BEFORE any deletion (see below).
      // W62 F2 (2026-11-17): the ids collection (queryTodos{deleted:1}) and the W30 guard snapshot
      // (getAll{deleted:null}) read the same todos table twice; ONE getAll read now derives both —
      // recycle-bin ids are the rows with `delete` truthy (rowToTodo's !!r.deleted, the same
      // predicate queryTodos' WHERE deleted = 1 applies), and the full row list rides along for
      // purgeAttachmentFiles' shared-reference guard. Same id set (order is irrelevant: ids feed
      // ownership Set-lookup filters and the post-commit diff, both order-insensitive), same
      // guard input, one scan instead of two. A read failure still aborts before any deletion.
      let ids
      let purgeRows = null
      try {
        purgeRows = dbm.call('getAll', { deleted: null }) || []
        ids = purgeRows.filter(t => t && t.delete).map(t => t.taskId)
      } catch (err) {
        log.warn('[Purge] 回收站行收集失败，purge 已中止（未删行未删文件）:', err)
        throw new Error('purge aborted: failed to collect recycle-bin rows, no rows or files were deleted: ' + String((err && err.message) || err))
      }
      // Files BEFORE the commit (main-ipc-8): see the comment above the ids collection.
      // W30 (P2): rows snapshot rides along so purgeAttachmentFiles' shared-reference guard can
      // keep a file whose local:// key a SURVIVING row (live or tombstone not in this purge,
      // e.g. a copy-pasted entry on a live task) still references.
      purgeAttachmentFiles(attachDir, ids, { rows: purgeRows })
      // Phase-2: the purge commits go through the command bus (todo.purgeBin manifest row) —
      // the 'ls-mirror' hook fires the sync kick, 'undo-barrier' re-baselines the external-write
      // watcher (our own WAL write must not surface as an external CLI write).
      const r = bus.commit('todo', 'purgeBin')
      // M2 P3 (2026-10-09): collect→commit race sweep — a task soft-deleted between the ids
      // collection above and the purgeBin commit WAS purged by the commit but its attachment
      // files were never in `ids`. bus.commit returns the ACTUALLY purged ids (db.purgeRecycleBin's
      // row-granular result); sweep the difference post-commit. A failed unlink here stays
      // warn-only (the files-before-rows doctrine already ran for the pre-collected set).
      try {
        const purged = Array.isArray(r) ? r.map(String) : []
        const seen = new Set(ids.map(String))
        const missed = purged.filter(id => !seen.has(id))
        if (missed.length) purgeAttachmentFiles(attachDir, missed, { rows: purgeRows })
      } catch (err) { log.warn('[Purge] commit-race attachment sweep failed (files may be orphaned):', err) }
      // M-4 (2026-09-20): mirror the GAP-B pattern — purge is a write; without the kick peers only
      // saw emptied recycle bins at the next 5-min periodic round.
      // M2 P2 (2026-10-09, same caliber as csv-import settleAfterImport): the purge has already
      // committed — a transient scheduler error must not reject the invoke and make the renderer
      // believe the purge failed.
      try { scheduler.reloadAll(dbApi()) } catch (err) { log.warn('[Purge] reloadAll failed (purge already committed):', err) }
      // W71 F2 (P1, same root fix as the P2-2 caliber at execDbCall): reloadAll itself writes
      // reminderLastSeenAt (a meta write that touches the -wal) AFTER the bus's 'undo-barrier'
      // re-baseline above, so the external-write watcher misclassified the purge's OWN scheduler
      // write as another external CLI write → spurious full reload + renderer undo-stack wipe +
      // a pointless sync kick. Re-baseline again AFTER reloadAll completes (idempotent, cheap).
      try { const rw = resyncDbWatch(); if (rw) rw() } catch { /* best-effort */ }
      broadcastTodosChanged('purgeRecycleBin', e.sender)
      return r
    },
    'db:purge-seed-todos': (e) => {
      assertMainWindow(e)
      if (isLocked()) throw new Error('locked')
      // C10 (daily 2026-09-24): purge the seed tasks' OWNED attachment FILES too — the seed
      // purge used to drop only the rows, orphaning any local:// attachment files on disk
      // (asymmetric with db:purge-recycle-bin / hardDelete). Files BEFORE the commit
      // (main-ipc-8 order, same as purge-recycle-bin): a failed commit then leaves rows
      // pointing at already-deleted files — the renderer's missing-file guard shows
      // "not yet synced", a benign outcome vs. an orphaned private file nothing can reach.
      // A collect failure must not block the purge: log and skip cleanup.
      let seedIds = []
      try {
        const allRows = dbm.call('getAll', { deleted: null }) || []
        seedIds = allRows
          .map(t => t && t.taskId != null ? String(t.taskId) : '')
          .filter(id => id.startsWith('seed_'))
        // W30 (P2): rows ride along for the shared-reference guard (same as purge-recycle-bin).
        if (seedIds.length) purgeAttachmentFiles(attachDir, seedIds, { rows: allRows })
      } catch (err) { log.warn('[Purge] 种子任务附件收集失败（跳过文件清理，仅删行）:', err) }
      const r = bus.commit('todo', 'purgeSeed')
      // Symmetric with purge-recycle-bin: purging demo data also refreshes the scheduler + broadcasts (once missing → other windows kept stale seed records and scheduled reminders still fired)
      // M-4: same sync kick parity as purge-recycle-bin (GAP-B pattern, via the 'ls-mirror' hook).
      // M2 P2 (2026-10-09): same landed-write guard as purge-recycle-bin above.
      try { scheduler.reloadAll(dbApi()) } catch (err) { log.warn('[Purge] reloadAll failed (purge already committed):', err) }
      // W71 F2 (P1): trailing watch re-baseline after reloadAll, same as purge-recycle-bin above
      // (the scheduler's reminderLastSeenAt meta write must not surface as an external CLI write).
      try { const rw = resyncDbWatch(); if (rw) rw() } catch { /* best-effort */ }
      broadcastTodosChanged('purgeSeedTodos', e.sender)
      return r
    }
  }
}
