/**
 * External-write watcher — moved verbatim from src/main/index.js (size-ratchet split, no behavior change).
 * When the CLI writes the DB directly, the running App refreshes automatically: fs.watchFile poll on
 * todos.db / todos.db-wal + the CLI tomato/sync/settings command channels that ride the same poll.
 * Factory form because the watcher carries per-instance closure state (mtime baseline, command
 * watermarks, resync/stop hooks) that index.js previously held as module lets.
 */
const path = require('path')
const fs = require('fs')

// 2026-09-28 r2: the abandon/seed policy (TTL constant + fresh-vs-stale decision) lives in
// cli-slot-policy.js as a shared pure function — it was previously hand-copied here AND in
// cli-sync-channel.js (TTL constant defined twice, kept in sync only by a comment). The
// compare-and-delete of the slot stays a caller-side callback (see seedSlotWatermark).
const { CLI_SLOT_ABANDON_TTL_MS, seedSlotWatermark } = require('./cli-slot-policy')

// D1 #8a (F-RELOC migration window): module-level registry of the LATEST live watcher's stop
// hook. index.js holds the instance, but the data:relocate handler must stop the fs.watchFile
// poll BEFORE closing the DB (a tick firing mid-migration would read a half-moved tree);
// index.js is not touched, so handlers reach the hook through this module export instead.
let latestStopDbWatch = null
// M8B fix 1 (P1): the data:relocate failure branch stops the watch, closes the DB and re-inits
// on the old dir — but the watch was never restarted, so CLI direct-write detection stayed blind
// for the rest of the session. Keep a restart hook alongside the stop hook (set at factory time;
// watchDbForExternalWrites is idempotent-to-recreate: it rebuilds baseline/seed/channel closures
// from scratch) so the failure branch can re-arm the poll after a successful re-init.
let latestRestartDbWatch = null

/** Stop the most recently created watcher's poll (no-op when none ever started). */
function stopLatestDbWatch () {
  try { if (latestStopDbWatch) latestStopDbWatch() } catch { /* best-effort, same as stopForQuit */ }
}

/** Restart (re-create) the most recently created watcher's poll after a stop + re-init cycle
 *  (no-op when none ever started). Fresh baseline is built inside watchDbForExternalWrites. */
function restartLatestDbWatch () {
  try { if (latestRestartDbWatch) latestRestartDbWatch() } catch { /* best-effort */ }
}

/** Seed the tomato command watermark at startup. Returns the initial lastTomatoSeq.
 *  Pure/injected so the seed policy (including the abandonment TTL) is unit-testable without
 *  Electron. getMeta/deleteMeta talk to the machine-local meta table; deleteMeta is optional
 *  (tests without a meta writer just get the watermark back, slot left in place). */
function seedTomatoWatermark ({ getMeta, deleteMeta }) {
  return seedSlotWatermark({
    counter: (() => { try { return Number(getMeta('cliTomatoSeq')) || 0 } catch { return 0 } })(),
    slotRaw: (() => { try { return getMeta('cliTomatoCmd') } catch { return null } })(),
    now: Date.now(),
    onAbandon: (queued) => {
      try {
        if (typeof deleteMeta === 'function') {
          const cur = JSON.parse(getMeta('cliTomatoCmd') || 'null')
          // Compare-and-delete: never eat a NEWER command that landed while we seeded.
          if (cur && Number(cur.seq) === Number(queued.seq)) deleteMeta('cliTomatoCmd')
        }
      } catch { /* best-effort cleanup */ }
    },
  })
}

/** W96 F2: pure decision for one poll tick of the CLI settings hot-sync (unit-tested without
 *  Electron). The watermark `at` is max(blob._savedAt, settings_rows max(updatedAt)) — the row
 *  watermark folded in by the C14 fix (2026-09-24). The old gate `doc && at > lastSettingsSavedAt`
 *  was blind to a ROWS-ONLY advance: while the db.settingsState blob is absent (deleted / blob
 *  write not yet landed / poisoned-and-removed), settings changes landing as settings_rows
 *  advanced the row watermark but nothing recognized the change as a resync trigger. The decision
 *  now TRIGGERS on any watermark advance; the blob is re-read if present, and:
 *  - 'push'             — blob present, normal path: diff + hot-apply (existing semantics kept).
 *  - 'absorb_baseline'  — blob present, first parse after a poisoned boot seed: absorb, no push.
 *  - 'await_blob'       — watermark advanced while the blob is ABSENT: no doc exists to diff, so
 *    nothing is pushed and the baseline is deliberately NOT advanced — the next tick re-reads,
 *    and the moment a blob appears (rawS != lastSettingsRaw) the still-advanced watermark
 *    re-detects the change and hot-applies it. The blob-present comparison semantics
 *    (at > lastSettingsSavedAt) are unchanged.
 *  - 'idle'             — no advance, nothing to do. */
function settingsResyncDecision ({ hasDoc, poisonedSeed, at, lastSettingsSavedAt }) {
  if (!((Number(at) || 0) > (Number(lastSettingsSavedAt) || 0))) return 'idle'
  if (!hasDoc) return 'await_blob'
  return poisonedSeed ? 'absorb_baseline' : 'push'
}

function createExternalDbWatch (deps) {
  const {
    app, log, dbm, fixUtil, extWatchGate, nextWatchBaseline, scheduler,
    getMainWindow, isLocked, dbApi,
    broadcastTodosChanged, broadcastTomatoRecordsChanged, BrowserWindow
  } = deps
  let resyncDbWatch = null // set by watchDbForExternalWrites: re-baselines lastMtime after OUR OWN db writes (P1 2026-09-11)
  let stopDbWatch = null // set by watchDbForExternalWrites: unwatchFile both files on the quit chain (P2 2026-09-11)
  let pollTickHook = null // set by watchDbForExternalWrites: manual poll-tick drive for unit tests (settings seed contract)
  let changeHook = null // M2a: manual onChange drive for unit tests (debounce-failure baseline-rollback contract)
  function watchDbForExternalWrites () {
    const ud = app.getPath('userData')
    const dbFile = path.join(ud, 'todos.db')
    const walFile = dbFile + '-wal'
    // In WAL mode CLI writes only land in -wal and the main DB's mtime stays unchanged (once broke the 2s broadcast, leaving stale UI data); watch both files
    // P2 2026-09-12 torn read: two independent statSync calls raced a concurrent CLI wal write — the
    // baseline absorbed half a write (missed event) or saw a transient value (false external-write
    // reload). Take the value only when two consecutive reads agree (fix-util.stableRead); persistent
    // disagreement (extremely rare) yields null and this poll is skipped, the next one re-reads.
    const readWatchMtime = () => {
      // D18 (2026-10-02): while todos.db is ABSENT (recovery just unlinked it, or the watcher
      // starts before init recreates it) statSync throws — stableRead turns that into null, and
      // a null baseline is the existing 'disarmed, arm on first non-null read' state, so the
      // poller now keeps running in waiting-for-file mode instead of the whole setup throwing
      // (watchDbForExternalWrites used to die at the startup baseline read = external-write
      // reloads permanently disarmed for the session). The WAL stat is equally guarded (the wal
      // can vanish between existsSync and statSync); a missing wal just contributes 0.
      const statOne = () => {
        let dbM
        try { dbM = fs.statSync(dbFile).mtimeMs } catch { return null } // waiting-for-file
        try { return Math.max(dbM, fs.existsSync(walFile) ? fs.statSync(walFile).mtimeMs : 0) } catch { return dbM }
      }
      return fixUtil.stableRead(statOne)
    }
    let waitingForFile = false
    let lastMtime = readWatchMtime()
    if (lastMtime == null) { waitingForFile = true; log.warn('[TodoDB] todos.db 不可读(缺失/被占用),外部写监视进入等待文件状态,文件恢复后自动重新武装') }
    let lastTomatoCmdRaw = null
    // Round-1 P0 (2026-09-21): seed the tomato command watermark from the persisted cliTomatoSeq
    // counter (same restart-replay fix as the cliSyncCmd channel) — a stale slot command must not
    // re-execute on every app restart.
    let lastTomatoSeq = seedTomatoWatermark({
      getMeta: k => dbm.call('getMeta', k),
      deleteMeta: k => require('./command-bus').commit('meta', 'delete', k, { preserveStamp: true })
    })
    // CLI settings hot-sync baseline: the first poll only builds the baseline and does not push (otherwise startup would push a full diff by mistake)
    let lastSettingsSavedAt = 0
    let lastSettingsDoc = null
    // W62 F2 (2026-11-17): identity cache of the LAST SUCCESSFULLY PARSED raw blob. The idle poll
    // (~4 ticks/sec for the app's lifetime) re-read the full settings blob and JSON.parse'd it
    // every tick even when nothing had changed. When the raw string is byte-identical to the last
    // parsed one, the parse is skipped and the cached doc reused — identical input, identical
    // output, strictly less work. Invalidated by any raw change (including the poisoned path,
    // which never populates the cache so every distinct corrupt payload still re-parses/re-warns
    // per the r6 contract below).
    let lastSettingsRaw = null
    // r6 2026-09-28: one-shot degrade for a corrupted db.settingsState blob — the parse used to
    // throw into the outer catch EVERY poll tick (warn spam) while lastSettingsSavedAt never
    // advanced. Now the warn fires once per distinct poisoned payload and the tick is skipped;
    // when the CLI rewrites the blob (raw changes), parsing resumes normally.
    let lastSettingsPoisonRaw = null
    // Corrupt boot-seed marker (fix 2026-10-06): an unparseable db.settingsState blob at boot
    // used to leave the baseline at 0/null. See the catch below for the pre-boot baseline contract.
    let settingsSeedPoisoned = false
    try {
      const rawS = dbm.call('getMeta', 'db.settingsState')
      if (rawS) {
        try {
          const d = JSON.parse(rawS); lastSettingsSavedAt = (d && d._savedAt) || 0; lastSettingsDoc = d; lastSettingsRaw = rawS
        } catch {
          // Pre-boot baseline contract: a corrupt blob must NOT yield a zero baseline (the first
          // valid read would treat every pre-boot row as new). Seed the watermark from the
          // field-write truth (settings_rows max updatedAt) and mark poisoned — the first
          // successful parse absorbs a baseline instead of pushing a full-settings hot-apply.
          settingsSeedPoisoned = true
          try { lastSettingsSavedAt = Number(dbm.call('settingsRowsMaxUpdated')) || 0 } catch { /* legacy lib: watermark stays 0 */ }
        }
      }
    } catch {
      // Same zero-baseline hazard as the corrupt-blob branch above (2026-10-10 R7 sweep): a thrown
      // getMeta at boot (DB busy/closed init race) silently yielded baseline 0 — the first valid
      // read then classified every pre-boot settings row as new and hot-applied a full-settings
      // broadcast over not-yet-persisted local edits. Mirror the corrupt-blob contract: seed from
      // the field-write truth and mark poisoned.
      settingsSeedPoisoned = true
      try { lastSettingsSavedAt = Number(dbm.call('settingsRowsMaxUpdated')) || 0 } catch { /* legacy lib: watermark stays 0 */ }
    }
    let debounce = null
    // W54 F2 (P3): baseline BEFORE the earliest still-unconsumed change among the kicks merged
    // into the pending debounce (null = no kick armed). Consumed when the debounce fires.
    let pendingRollback = null
    // W15 (2026-10-25): one-shot absorb of our OWN wal write after a kick whose baseline re-read
    // failed (see kick) — the next distinct mtime is re-baselined without a reload so a persistent
    // stable-read failure cannot turn our own echo into an external-write replay loop.
    let echoAbsorbArmed = false
    // CLI sync command channel (feat/cli-sync-pair): same polling surface as cliTomatoCmd — the CLI
    // writes meta cliSyncCmd, we dispatch into db-sync-ops (the Device Center's own registry) and
    // write the receipt to cliSyncState. Handled in the MAIN process directly: LAN sync state lives
    // here, not in the renderer, so no window forwarding is involved. Lock posture (W72-F2,
    // 2026-11-21): read-only status stays open while locked — the security lock only gates
    // todo-db:call IPC and must not wedge headless monitoring of an idle machine — but the
    // secret-minting / pairing-mutating commands (pairing-code, pair, pair-respond, relay-enable,
    // unpair) are now gated on isLocked inside cli-sync-channel (explicit 'app-locked' error
    // receipt; retry after unlock).
    // W46 fix 4 (P3): a failed channel INIT used to pin forwardSyncCmd as a permanent no-op —
    // the CLI then saw APP_NOT_RUNNING for the whole session. The wire is now lazy and retried:
    // every forward call attempts it again when no channel is wired, rate-limited to one attempt
    // per SYNC_CMD_REWIRE_MS (forwardSyncCmd runs on every poll tick; without the window a
    // persistently-failing wire would warn-spam ~4x/sec). Test seam: deps.syncCmdRewireMs.
    let syncChannel = null
    let syncCmdWireLastAttempt = 0
    const SYNC_CMD_REWIRE_MS = Number(deps.syncCmdRewireMs) > 0 ? Number(deps.syncCmdRewireMs) : 30_000
    const tryWireSyncCmd = () => {
      if (syncChannel) return true
      const now = Date.now()
      if (now - syncCmdWireLastAttempt < SYNC_CMD_REWIRE_MS) return false
      syncCmdWireLastAttempt = now
      try {
        const syncChannelMod = require('./cli-sync-channel')
        const syncOps = require('./db-sync-ops')
        syncChannel = syncChannelMod.createSyncCmdHandler({
          dispatch: (op, p) => syncOps.dispatch(op, p),
          setMeta: (k, v) => require('./command-bus').commit('meta', 'put', [k, v], { preserveStamp: true }), // Phase-2: receipt write via the bus (cliSync* keys are machine-local — no sync kick)
          // Round-1 P0 (2026-09-21): seed the seq watermark from the persisted counter + clear the
          // handled slot — an old `unpair` left in cliSyncCmd must never replay on every app restart
          // (it rotated the pairing secret and silently dropped the peer).
          getMeta: k => dbm.call('getMeta', k),
          deleteMeta: k => require('./command-bus').commit('meta', 'delete', k, { preserveStamp: true }),
          // W72-F2: pairing/relay secret-minting commands are refused while the security lock is
          // engaged (gate lives in cli-sync-channel.handle; read-only status stays open — see the
          // channel-posture comment above).
          isLocked: () => { try { return typeof isLocked === 'function' && !!isLocked() } catch { return false } },
          log
        })
        log.info('[CLI] sync 命令通道已建立')
        return true
      } catch (e) { log.warn('[CLI] sync 命令通道初始化失败(将自动重试)', e); return false }
    }
    const forwardSyncCmd = () => {
      if (!tryWireSyncCmd()) return
      try { syncChannel.forward(dbm.call('getMeta', 'cliSyncCmd')) } catch (e) { log.warn('[CLI] sync 命令转发失败', e) }
    }
    /* Tomato command forwarding: independent of mtime — fs.watchFile polling occasionally drops events, which
       once let a stop command be silently skipped (meta is a single slot; once an old command is overwritten by a
       new one it is lost forever), so every poll reads meta directly once (pure read). */
    const forwardTomatoCmd = () => {
      try {
        const raw = dbm.call('getMeta', 'cliTomatoCmd')
        // 守卫只包转发段,不得 return 整函数——函数后半段还承担 CLI 设置热同步(2026-09-04 二轮深审 P0:提前 return 曾短路设置推送)。
        // 锁屏态不转发也不标记已消费:锁定时 todo-db:call 全拒,转发了会'半执行'(计时启动但回执被拒),解锁后 onChange 自然补发。
        // F2 2026-09-15 竞态根修:此前 lastTomatoSeq 在 send 之前推进且 send 前无 isDestroyed 复查——窗口销毁/
        // 重建间隙 send 抛错被外层 catch 成 warn,但 seq 已消费 → 命令永久丢失。现抽为纯逻辑
        // fixUtil.tryForwardTomatoCmd:send 成功才推进 seq,失败/窗口未就绪均不消费(下轮轮询重投)。
        const st = fixUtil.tryForwardTomatoCmd({
          raw, lastTomatoCmdRaw, lastTomatoSeq, getMainWindow, isLocked,
          // Round-1 P0 (2026-09-21): after a successful forward, clear the slot so the command
          // cannot replay on the next app restart (compare-and-delete: never eat a newer command).
          // r6 2026-09-28: clearCmd(null, raw) is the POISONED-slot branch — an unparseable
          // payload carries no usable seq to compare against, so the cleanup compares the exact
          // raw value instead (same contract as cli-sync-channel's D6 P2 self-heal): a slot that
          // no longer holds the poisoned payload (a newer valid command landed) is never eaten.
          clearCmd: (cmd, raw) => {
            try {
              const curRaw = dbm.call('getMeta', 'cliTomatoCmd')
              if (cmd == null) {
                if (curRaw === raw) require('./command-bus').commit('meta', 'delete', 'cliTomatoCmd', { preserveStamp: true })
                return
              }
              const cur = JSON.parse(curRaw || 'null')
              if (cur && Number(cur.seq) === Number(cmd.seq)) require('./command-bus').commit('meta', 'delete', 'cliTomatoCmd', { preserveStamp: true })
            } catch { /* best-effort cleanup */ }
          }
        })
        lastTomatoCmdRaw = st.lastTomatoCmdRaw
        lastTomatoSeq = st.lastTomatoSeq
        // 账本类命令已退役为 CLI 直写行表(渲染端经 tomato-records-changed 回灌),本通道只剩状态类 start/stop/attach,只发主窗
        if (st.sent) log.info('[CLI] 番茄命令已转发渲染端:', st.cmd.action, 'seq=' + st.cmd.seq)
        // r2 2026-09-28: 运行期弃置——CLI 已超时放弃(APP_NOT_RUNNING)的命令在窗口/解锁恢复后不得补执行
        else if (st.abandoned) log.warn('[CLI] 番茄命令已过期弃置(超过 slot TTL,CLI 早已超时):', st.cmd.action, 'seq=' + st.cmd.seq)
        // r6 2026-09-28: 毒槽告警(清除本身在 tryForwardTomatoCmd 内经 clearCmd(null, raw) 完成;
        // 清除失败时下轮轮询重试并再次告警,与 cli-sync-channel 同策略)
        else if (st.poisoned) log.warn('[CLI] cliTomatoCmd 槽存在不可解析 payload,已按原值比对清除:', String(raw).slice(0, 120))
      } catch (e) { log.warn('[CLI] 番茄命令转发失败', e) }
      // CLI settings set: mirror changes to db.settingsState's _savedAt → diff and push to the renderer for hot application
      // (renderer dispatches settings/update → IPC notify-settings-updated → main-process config.json/shortcuts/login item sync accordingly)
      // C14 (P2 2026-09-24): the change watermark used to be the blob's _savedAt alone — a whole-blob
      // snapshot stamp written from the doc's READ time. Two CLI writes within one poll interval (or two
      // concurrent CLI processes) could land the same _savedAt millisecond while settings_rows (the
      // field-granular write truth, see cli/lib.js settingsSet row-path-first) already recorded both
      // field updates — the intermediate state evaporated and the renderer never saw it. The watermark
      // is now max(blob._savedAt, settings_rows max(updatedAt)): row updatedAt is stamped per real field
      // change, so a same-millisecond blob stamp can no longer mask a change. Deleted rows count too (a
      // tombstone is a state change the renderer must see).
      try {
        const rawS = dbm.call('getMeta', 'db.settingsState')
        let doc = null
        let at = 0
        // W62 F2: byte-identical raw → the doc is the cached parse (skip JSON.parse); any change
        // (or a poison state, where the cache is never populated) takes the full-parse path.
        if (rawS && rawS === lastSettingsRaw) {
          doc = lastSettingsDoc
          at = (doc && doc._savedAt) || 0
        } else if (rawS) {
          // NOTE (W62 F2): lastSettingsRaw is NOT set here — it is cached only when the watermark
          // actually ADVANCES below (success/no-baseline/poisoned-absorption paths). A parse whose
          // downstream push fails must leave the raw cache at the PREVIOUS blob, so the rollback
          // contract (W49 F2/W26) re-detects the change on the next tick instead of the
          // short-circuit masking it with a stale cached doc.
          try { doc = JSON.parse(rawS); at = (doc && doc._savedAt) || 0 } catch {
            // r6 2026-09-28: 与另两个 CLI 通道(sync 的 D6 P2 毒槽自愈、tomato 的 r6 毒槽清除)策略对齐:
            // 每个 distinct 毒 payload 只告警一次并降级跳过本轮,不做 seq 比对删除(settingsState 是
            // 整包快照而非单命令槽,且 settings_rows 才是字段写入真值——删除整包超出本域决策)。
            if (rawS !== lastSettingsPoisonRaw) {
              lastSettingsPoisonRaw = rawS
              log.warn('[CLI] db.settingsState blob 不可解析,降级跳过本轮热同步(等待 CLI 重写):', String(rawS).slice(0, 120))
            }
          }
        }
        try {
          // Round-3 perf (2026-09-26): identical watermark via one MAX aggregate (tick runs ~4x/sec).
          const maxRow = Number(dbm.call('settingsRowsMaxUpdated')) || 0
          if (maxRow > at) at = maxRow
        } catch { /* rows unavailable (legacy lib) → fall back to the _savedAt-only watermark */ }
        // W96 F2: the resync TRIGGER is the watermark advance alone (rows advance even while the
        // blob is absent is a recognized trigger — see settingsResyncDecision); doc presence only
        // selects WHAT the tick does with the trigger (push/absorb vs await_blob).
        const decision = settingsResyncDecision({ hasDoc: !!doc, poisonedSeed: settingsSeedPoisoned, at, lastSettingsSavedAt })
        if (decision === 'push' || decision === 'absorb_baseline') {
          // Poisoned-boot absorption (fix 2026-10-06): the FIRST successful parse after a corrupt
          // boot seed is a baseline, not a change — absorb doc + watermark without pushing
          // (pre-boot rows must not fire a full-settings hot-apply broadcast).
          if (settingsSeedPoisoned) {
            settingsSeedPoisoned = false
            lastSettingsSavedAt = at
            lastSettingsDoc = doc
            lastSettingsRaw = rawS // W62 F2: baseline absorbed → the raw cache advances with it
          } else {
            const prev = lastSettingsDoc
            const prevAt = lastSettingsSavedAt
            const win = getMainWindow()
            // W26 fix (2026-11-01): the watermark used to advance unconditionally — with the main
            // window absent (quit-mode tray keeps the app alive after the window is destroyed),
            // the CLI settings change was consumed but never pushed, and the window rebuilt later
            // kept the pre-CLI settings forever. When no window can receive the push, roll the
            // watermark AND the baseline doc back: the next poll tick after the window recovers
            // re-detects the change (at > prevAt) and hot-applies it then.
            if (!win) {
              lastSettingsSavedAt = prevAt
              lastSettingsDoc = prev
            } else {
              // W49 F2 (2026-11-13): the watermark/doc used to advance BEFORE the patch
              // computation and the window fan-out — a throwing computeSettingsPatch (or a
              // failing send) only warned while the change stayed permanently consumed (no
              // window ever saw it, same loss class as the W26 no-window case). Rollback
              // contract: compute the patch and complete ALL window sends FIRST; only then
              // advance lastSettingsSavedAt/lastSettingsDoc. Any failure rolls both back to
              // prevAt/prev so the next poll tick re-detects (at > prevAt) and re-pushes.
            if (prev) {
            // Diff moved to settings-hot-sync.js (testable): machine-local stamps (_lsAt included —
            // echo-loop root fix, see module comment) and secret fields never travel in the patch.
            const patch = require('./settings-hot-sync').computeSettingsPatch(doc, prev)
            if (Object.keys(patch).length) {
              // P2 2026-09-11: hot-sync used to push only the main window — the float/quick-add windows
              // kept pre-CLI-change settings until restart (same all-windows pattern as the quit flush)
              // [J-audit P2 fix 2026-10-22] the BLOB's own _savedAt rides as a 2nd arg (NOT `at`):
              // `at` folds in settingsRowsMaxUpdated, and rows get re-stamped when our own mirror blob
              // lands (~2s after its snapshot), so `at` always exceeds the renderer's mirror watermark
              // and every own-echo looked foreign — the J6 bounce survived fix v2 through exactly this.
              // The renderer compares the blob stamp against its own mirror watermark
              // (dbMirror.isOwnMirrorStamp) and skips its own echoes; genuine CLI/peer blobs carry
              // newer stamps and still apply.
              const originSavedAt = (doc && doc._savedAt) || 0
              let sendFailures = 0
              for (const w of BrowserWindow.getAllWindows()) {
                try { if (w && !w.isDestroyed()) w.webContents.send('external-settings-changed', patch, originSavedAt); else sendFailures++ } catch { sendFailures++ }
              }
              if (sendFailures) throw new Error(`external-settings-changed send failed on ${sendFailures} window(s)`)
              log.info('[CLI] 设置变更热同步:', Object.keys(patch).join(','))
            }
              lastSettingsSavedAt = at
              lastSettingsDoc = doc
              lastSettingsRaw = rawS // W62 F2: the watermark advanced → cache the parse identity
            } else {
              // No prior baseline doc: absorb as the new baseline (nothing to diff against,
              // nothing to push) — same consumption semantics as before, a first snapshot.
              lastSettingsSavedAt = at
              lastSettingsDoc = doc
              lastSettingsRaw = rawS // W62 F2: the watermark advanced → cache the parse identity
            }
            }
          }
        }
      } catch (e) { log.warn('[CLI] 设置热同步失败', e) }
    }
    // M2a (P2): rollbackMtime = the baseline value BEFORE the change that scheduled this kick.
    // The sync段 of onChange already rolls back on a synchronous throw, but kick only ARMS a
    // debounce — the reloadAll/broadcast work actually runs inside the timer, where a failure
    // used to be swallowed with lastMtime already advanced: the external write was consumed
    // forever (next poll saw m === lastMtime). On failure the baseline is rolled back so the
    // next poll re-processes the same change (kick's success path re-baselines as before).
    const kick = (rollbackMtime, observedMtime) => {
      // W54 F2 (P3): a second onChange inside the debounce window REPLACES the pending kick —
      // the merged kick's rollback baseline used to be only the LAST tick's prevMtime, so the
      // FIRST write's baseline (whose change was never consumed) was silently replaced. If the
      // merged processing then threw, the baseline rolled back to an mtime claimed consumed
      // but never processed: any later write landing on that exact mtime (coarse-FS
      // granularity, WAL checkpoint restore) became indistinguishable from the baseline and
      // was dropped forever. Track the EARLIEST unconsumed change's baseline across merges and
      // roll back to that.
      if (pendingRollback == null || (rollbackMtime != null && rollbackMtime < pendingRollback)) pendingRollback = rollbackMtime
      clearTimeout(debounce)
      debounce = setTimeout(() => {
        const mergedRollback = pendingRollback
        pendingRollback = null
        try {
          // Round-3 stability (2026-09-26): a kick scheduled within the 150ms debounce just before
          // ext-watch-gate arms fires INSIDE the flush window — the un-gated forwardTomatoCmd could
          // consume a CLI command slot whose write lands after dbm.close() (same C11 loss class).
          if (!extWatchGate.canPoll()) {
            // Same loss class as the catch below: onChange already advanced lastMtime to the
            // observed change before arming this debounce — a bare return here silently CONSUMES
            // an external write that landed inside the flush window (next poll sees m ===
            // lastMtime). Roll the baseline back so a post-quit-window poll re-processes it.
            lastMtime = mergedRollback
            return
          }
          scheduler.reloadAll(dbApi())
          broadcastTodosChanged('external-db-write')
          // CLI 直写账本行(独立进程,db 层钩子在 CLI 进程内不挂)——外部写轮询是唯一跨进程通知点,
          // 必须同时广播账本重载,否则 CLI backfill/record rm 后界面账本保持旧副本(2026-09-04 实锤)
          broadcastTomatoRecordsChanged('external-db-write')
          // CLI pomodoro command channel: the CLI writes meta cliTomatoCmd → forwarded to the main window's renderer, which dispatches the existing
          // store/tomato actions (idempotency token/cross-window claim/ledger/project estimate all reused; the CLI never writes state in parallel)
          forwardTomatoCmd()
          log.info('[TodoDB] 检测到外部写入（CLI），已刷新调度器并通知渲染端')
          try { require('./lan-sync-bootstrap').kickSyncRound('external-db-write') } catch { /* sync lazy-not-init */ }
          // Resync the mtime baseline: reloadAll itself writes reminderLastSeenAt (touching -wal); without this
          // the next poll sees our own write as "another external write" → reload → write again = a self-sustaining loop.
          // W15 (2026-10-25): a failed re-read (stable-read null) must not leave a STALE baseline —
          // lastMtime then sits before reloadAll's own wal write, and under persistent read failure
          // EVERY later poll re-kicks on our own echo: the same external write replays a full
          // reload+broadcast each 500ms tick. Keep the baseline at the OBSERVED (consumed) change
          // mtime and arm a one-shot echo absorb: the next distinct mtime (our own wal write) is
          // re-baselined WITHOUT a reload; a further distinct mtime is a genuine new change again.
          const nowM = readWatchMtime()
          if (nowM != null) { lastMtime = nowM; echoAbsorbArmed = false } else {
            lastMtime = observedMtime ?? lastMtime
            echoAbsorbArmed = observedMtime != null
          }
        } catch (e) {
          lastMtime = mergedRollback
          log.warn('[TodoDB] 外部写入刷新失败,基线已回滚待下轮重处理:', e && e.message)
        }
      }, 150)
    }
    const onChange = () => {
      try {
        // C11 (2026-09-26): once the quit chain has started, a tick landing inside the 500ms-2s
        // flush window must do NOTHING — no dbm.call reads, no wc.send, no slot-delete commit.
        // stopDbWatch only runs at flushNow (after the flush window), so the poll is still live
        // here; without this gate a late tick could forward a CLI command to an already-flushed
        // renderer and consume the slot whose resulting write would land after dbm.close().
        if (!extWatchGate.canPoll()) return
        const m = readWatchMtime()
        if (m == null) return
        // Disarmed baseline (startup torn read / D18 waiting-for-file): the first non-null read only
        // ARMS the watcher — it is a baseline, not a change, so it must not kick a spurious
        // external-write reload. (P2 2026-09-19: null never maps to 0 — that made the first poll a
        // guaranteed false external-write. A null baseline means "disarmed", not "everything changed".)
        if (lastMtime == null) { lastMtime = m
          // D18: coming out of waiting-for-file mode, announce the re-arm (same arm-not-kick rule).
          if (waitingForFile) { waitingForFile = false; log.info('[TodoDB] todos.db 重新可读,外部写监视已重新武装(本轮仅建立基线)') }
          forwardTomatoCmd(); forwardSyncCmd(); return
        }
        if (m === lastMtime) { forwardTomatoCmd(); forwardSyncCmd(); return } // check commands even when mtime is unchanged (guards against watchFile dropping events)
        // W15 echo absorb (see kick): after a failed baseline re-read the first distinct mtime is
        // almost always our OWN reloadAll wal write — re-baseline it silently instead of replaying
        // a full reload+broadcast for our own echo (one-shot: the flag is consumed here).
        if (echoAbsorbArmed) {
          echoAbsorbArmed = false
          lastMtime = m
          forwardTomatoCmd(); forwardSyncCmd(); return
        }
        // R7 sweep (2026-10-10): the baseline must NOT advance past a change whose forwarding
        // failed — the old `lastMtime = m` before kick/forwards let any throw here CONSUME the
        // external write (next poll sees m === lastMtime and returns: silent missed change, no
        // log). Roll the baseline back on failure so the next tick re-processes; kick()'s own
        // internal re-baseline still absorbs the self-write echo on the success path.
        const prevMtime = lastMtime
        try {
          lastMtime = m
          kick(prevMtime, m)
          forwardTomatoCmd()
          forwardSyncCmd()
        } catch (e) {
          lastMtime = prevMtime
          try { log.warn('[TodoDB] 外部写轮询处理失败,基线已回滚待下轮重处理:', e && e.message) } catch { /* logging must never throw */ }
        }
      } catch {}
    }
    fs.watchFile(dbFile, { interval: 500 }, onChange)
    fs.watchFile(walFile, { interval: 500 }, onChange)
    // P1 2026-09-11: App's own todo-db:call writes touch the -wal too, but the 500ms-debounced kick above
    // only re-baselines for the EXTERNAL-write path. Our own IPC writes left the baseline stale → the next
    // poll read them as "external" → full reload + undo-stack wipe ~3s after every local write (the
    // renderer's 1.5s suppression window cannot cover the 2-3s watcher latency). Re-baseline immediately
    // after every write-type todo-db:call so the next poll sees mtime === baseline.
    // W37 (2026-11-06): the resync must also DISARM the W15 one-shot echoAbsorbArmed flag.
    // The flag arms only when kick's post-reload baseline re-read fails; a successful resync
    // (P1: every own write-type todo-db:call re-baselines here) IS the confirmation that the
    // pending distinct mtime was our own write — same semantics as W15's kick success path
    // (line above: `echoAbsorbArmed = false` on a successful re-read). Leaving it armed made
    // the NEXT genuine external write get silently absorbed (no reload, no broadcast).
    resyncDbWatch = () => { lastMtime = nextWatchBaseline(lastMtime, readWatchMtime); echoAbsorbArmed = false }
    pollTickHook = () => forwardTomatoCmd() // test seam: one manual poll tick without fs.watchFile
    changeHook = () => onChange() // M2a test seam: one poll tick that goes through the change path
  // P2 2026-09-11: fs.watchFile never unwatched — poll timers kept the quit chain alive/lint-y; release them on quit
  stopDbWatch = () => {
    // Round-3 stability (2026-09-26): a pending debounce kick survived the unwatch and fired against the closed DB handle. Clear it first.
    try { clearTimeout(debounce) } catch {}
    pendingRollback = null
    try { fs.unwatchFile(dbFile, onChange) } catch {}
    try { fs.unwatchFile(walFile, onChange) } catch {}
    // W30 (P3): the test-seam hooks were left stale after a stop — a __pollTickForTests /
    // __pollChangeForTests call between stop and the next start ticked the DEAD closure (stale
    // baseline / closed-handle reads) instead of being a no-op. Null them with everything else.
    pollTickHook = null
    changeHook = null
    resyncDbWatch = null
  }
  }
  const api = {
    watchDbForExternalWrites,
    // hctx shape parity: handlers previously got `() => resyncDbWatch` (null before the watcher starts)
    currentResyncDbWatch: () => resyncDbWatch,
    // lan-sync init hook (was: try { if (resyncDbWatch) resyncDbWatch() } catch {})
    resyncExternalWatch: () => { try { if (resyncDbWatch) resyncDbWatch() } catch { /* best-effort */ } },
    // quit chain hook (was: try { if (stopDbWatch) stopDbWatch() } catch {})
    stopForQuit: () => { try { if (stopDbWatch) stopDbWatch() } catch {} },
    // unit-test seam: drive one poll tick (settings hot-sync branch) without fs.watchFile
    __pollTickForTests: () => { try { if (pollTickHook) pollTickHook() } catch { /* guarded like onChange */ } },
    // M2a unit-test seam: drive one poll tick through the change path (kick scheduling) without fs.watchFile
    __pollChangeForTests: () => { try { if (changeHook) changeHook() } catch { /* onChange swallows its own */ } }
  }
  latestStopDbWatch = () => { try { if (stopDbWatch) stopDbWatch() } catch {} }
  // W30 (P3 2026-11-01): restart is now IDEMPOTENT — it stops the previous watch first. The old
  // `watchDbForExternalWrites()` alone stacked a SECOND fs.watchFile pair (both closures alive,
  // every external write processed twice: double reload+broadcast, double tomato/sync forwarding)
  // whenever restart ran without an intervening stop — and it did: system.js's relocate-failure
  // and re-init branches call restartLatestDbWatch on paths where the stop may already have been
  // consumed by an earlier stop+start cycle. stopDbWatch also clears the poll/change test hooks,
  // so the restarted watch re-arms every closure from scratch (already the rebuild contract).
  latestRestartDbWatch = () => {
    try { if (latestStopDbWatch) latestStopDbWatch() } catch {}
    try { watchDbForExternalWrites() } catch {}
  }
  return api
}

module.exports = { createExternalDbWatch, seedTomatoWatermark, settingsResyncDecision, CLI_SLOT_ABANDON_TTL_MS, stopLatestDbWatch, restartLatestDbWatch }
