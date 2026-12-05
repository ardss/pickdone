/** System/misc domain: notifications, external links, logs, export, diagnostics (pure relocation from index.js registerIpc). */
const fs = require('fs')
const path = require('path')
const log = require('electron-log')
require('../log-isolation') // test isolation: redirect electron-log file transport into TODO_DB_DIR/TODO_USER_DATA_DIR
const fixUtil = require('../fix-util')
const updater = require('../updater')
const { createExporter } = require('../export-xlsx')

module.exports = function systemHandlers (ctx) {
  // P3 (dw wave5 2026-09-24): isSafeExternal now comes from the injected ctx (index.js:788) —
  // this module used to carry a private verbatim copy, so any drift would have split the
  // external-link safety criterion between the two files. Same pattern as isLocked above.
  const { isLocked, allowWithinRate, i18n, app, getMainWindow, isSafeExternal } = ctx
  const { Notification, shell } = require('electron')
  // D6 P2 (2026-09-21): updater channels are main-window-only — the check/download/quit-and-install
  // triple used to be callable from ANY renderer window even while locked.
  const { makeAssertMainWindow } = require('./shared')
  const assertMainWindow = makeAssertMainWindow(getMainWindow)
  const { exportTodosToXlsx } = createExporter({ getMainWindow: ctx.getMainWindow, i18n, log })
  // W36 F2 (P2, data:relocate failure paths): the pre-close settle (stopSyncForQuit + relay
  // stopForQuit) permanently halted the LAN sync node/poller and the relay poller; both failure
  // branches used to re-arm ONLY the external-db-watch, so LAN sync and relay stayed dead for
  // the whole session even though the db handle came back on the old dir. Re-arm both, fire and
  // forget like the settle stops: LAN sync restartSync is the ONE fail-closed restart surface
  // (stop -> start, enable rollback on failure); relay resumeAfterRelocate restarts the poller
  // only when its flag was left on (boot-resume semantics). Both lazy-require: sync may never
  // have been initialized, in which case there is nothing to restart.
  function restartSyncSurfaces (label) {
    try {
      const lanSync = require('../lan-sync-bootstrap')
      if (typeof lanSync.restartSync === 'function') {
        const p = lanSync.restartSync({ preserveEnabled: true })
        if (p && typeof p.catch === 'function') p.catch(e => { try { log.warn('[IPC] data:relocate LAN sync restart failed (' + label + '):', e && e.message) } catch { /* best-effort */ } })
      }
    } catch (e) { try { log.warn('[IPC] data:relocate LAN sync restart unavailable (' + label + '):', e && e.message) } catch { /* best-effort */ } }
    try {
      const relay = require('../relay-sync-bootstrap')
      if (typeof relay.resumeAfterRelocate === 'function') relay.resumeAfterRelocate()
    } catch (e) { try { log.warn('[IPC] data:relocate relay resume unavailable (' + label + '):', e && e.message) } catch { /* best-effort */ } }
  }
  // C6 (P3 2026-10-02): the notification rate limiter used to be ONE process-global sliding window —
  // a chatty auxiliary window consumed the whole 10/10s budget and starved the main window's real
  // reminders. Budgets are now PER SENDER (webContents id): every window gets its own 10/10s budget,
  // so one noisy window can only silence itself. Sender maps are bounded: entries are dropped as soon
  // as their window drains, with a size-based sweep for dead senders that never call again.
  // C7 (P3 2026-10-02): log:write gets the same per-sender gating class, sized generously
  // (120 calls / 10s ≈ 12 batches/s sustained) so legitimate renderer logging never trips it —
  // only an unbounded spam loop does. The gate sits BEFORE any mkdir/stat/append work.
  const senderRateBuckets = new Map() // '<channel>:<sender id>' -> timestamps[] (oldest first)
  function allowWithinRatePerSender (e, opts, channel) {
    // W50 F2 (2026-11-13): the bucket key used to be the bare sender id — notification and
    // log:write shared ONE budget per sender, so 120 legitimate log:write batches inside the
    // 10s window silently swallowed every subsequent system notification from the same window.
    // Channel-scoped keys ('notify:<id>' / 'log:<id>') give each channel its own budget again.
    const id = (e && e.sender && e.sender.id != null) ? String(e.sender.id) : 'unknown'
    const key = channel + ':' + id
    let stamps = senderRateBuckets.get(key)
    if (!stamps) { stamps = []; senderRateBuckets.set(key, stamps) }
    const ok = allowWithinRate(stamps, Date.now(), opts)
    // W32 (P3): the old "drained window: drop the map entry" branch here was dead code —
    // allowWithinRate always pushes on the allow path and a refusal leaves the window non-empty,
    // so stamps.length was never 0 at this point. Bounded-map cleanup is owned exclusively by
    // the size>64 sweep below.
    if (senderRateBuckets.size > 64) {
      // Sweep dead senders whose newest stamp is older than the largest window we use here (10s)
      const now = Date.now()
      for (const [k, v] of senderRateBuckets) {
        if (!v.length || now - v[v.length - 1] > 10000) senderRateBuckets.delete(k)
      }
    }
    return ok
  }
  const NOTIFICATION_RATE = { limit: 10, windowMs: 10000 }
  const LOG_WRITE_RATE = { limit: 120, windowMs: 10000 }

  return {
    // --- Reminders ---
    'notification': (e, opt) => {
      // Locked-state gate, symmetric with upload-attachment/export/delete-file (2026-09-11 P1: this was
      // the only remaining data-bearing channel without it) + rate limit against notification spam
      if (isLocked()) throw new Error('locked')
      // F2 2026-09-15 shape guard: with opt undefined/non-object, `opt.title` used to throw a bare TypeError (IPC invoke reject);
      // missing title falls back to an i18n-safe default, non-string fields are sanitized to empty strings — the notification channel never crashes on bad input.
      const o = (opt && typeof opt === 'object') ? opt : {}
      if (!allowWithinRatePerSender(e, NOTIFICATION_RATE, 'notify')) {
        // W22 (2026-10-30): same sender guard as allowWithinRatePerSender above (:31) — a bare
        // e.sender.id dereference threw on a sender-less event instead of degrading to the warn log.
        log.warn('[IPC] notification rate-capped, sender:', e && e.sender && e.sender.id)
        return false
      }
      // Same sanitization as scheduler.fire: renderer-supplied title/body goes straight to system notifications; control characters/RTL override characters must be stripped
      // eslint-disable-next-line no-control-regex -- control characters are exactly the target of this sanitization; the rule does not apply here
      const clean = v => require('../sanitize').sanitizeText(v, 200)
      const n = new Notification({ title: clean(typeof o.title === 'string' ? o.title : '') || i18n.mt('notifyDefault'), body: clean(typeof o.body === 'string' ? o.body : ''), silent: !!o.silent, ...require('../scheduler').notifyTimeoutOptsForApp() }) // B4: honor notificationTimeoutInterval on every notification channel
      // D22 (P3): an OS-level delivery failure (missing AppUserModelID registration, toast
      // server refusal, ...) used to surface as an UNHANDLED 'failed' event on the Notification
      // object — under Electron's unhandled-event policy that can crash the main process.
      // Attach the listener BEFORE show(); the failure is logged, never thrown.
      if (typeof n.on === 'function') n.on('failed', (err) => { try { log.error('[IPC] notification delivery failed:', err && (err.message || err)) } catch { /* logging is best-effort */ } })
      // W33 (P3, 2026-11-03): the renderer 'notification' channel had NO click route — clicking the
      // toast did nothing, unlike scheduler.fire's reminder notifications. Route the click through
      // the scheduler's lock-aware focusMainFromNotification (same lock-safe gate: a locked app is
      // never revealed); a payload carrying taskId additionally locates the task in the renderer.
      // Delayed require: scheduler.js pulls handlers/shared.js etc. — keeping it out of the module
      // top-level avoids require-cycle risk at load time (same inline-require pattern as sanitize
      // above). Attached BEFORE show() like the 'failed' listener.
      if (typeof n.on === 'function') {
        n.on('click', () => {
          try {
            const taskId = (o && o.taskId != null && o.taskId !== '') ? String(o.taskId) : undefined
            require('../scheduler').focusMainFromNotification(taskId)
          } catch (err) { try { log.warn('[IPC] notification click route failed:', err && (err.message || err)) } catch { /* best-effort */ } }
        })
      }
      n.show(); return true
    },

    // --- External links ---
    'open-external-url': async (e, url) => {
      // D7 (2026-09-22, main-ipc-5): locked-state gate — this was the last data-plane channel in the
      // family without it (notification/open-file/download/save-upload all gate). While locked, any
      // surviving renderer window could still launch the browser at an arbitrary https URL (fishing
      // redirect / external-protocol handler trigger). Symmetric throw, not a silent return.
      if (isLocked()) throw new Error('locked')
      // D10 (2026-09-27): honest result. The handler returned undefined on EVERY path — for an
      // unsafe scheme it silently did nothing with a success-shaped undefined return, so the
      // renderer could not distinguish "opened" from "rejected by the scheme guard". Symmetric
      // throw (like the isLocked guard above) + explicit true on the open path.
      if (!isSafeExternal(url)) throw new Error('unsafe external url')
      // M2 P3 (2026-10-09, D11 precedent — handlers/attachments.js openExternalSafely): the open
      // used to be fire-and-forget — a rejected shell.openExternal became an UNHANDLED REJECTION
      // in the main process while the channel still reported success. Await and surface the
      // failure honestly ({ok:false,error}); ipcRenderer.invoke is promise-based, so the async
      // handler shape is transparent to the renderer.
      try { await shell.openExternal(url); return true }
      catch (err) { return { ok: false, error: String((err && err.message) || err) } }
    },
    // [IPC dead channels cleaned] download-file/open-file-in-viewer/goto-main-window-and-select-todo/
    // show-todo-list/focus-main-window/open-settings-modal/user-logout/get-memory-metrics/
    // downloadUpdate/critical-state:*/app-initialization-completed/get-window-bounds etc. had no renderer callers and were deleted
    // The old checkForUpdates/quitAndInstall stubs were also removed: preload actually uses updater:check / updater:quit-and-install

    // --- Export ---
    // D6 P2 (2026-09-22): main-window gate added — the channel pops a native save dialog and
    // writes a file, so an auxiliary window (compromised float/quick-add) could pop save dialogs
    // and drop arbitrary xlsx files. Symmetric with the updater/critical-state siblings above.
    'export-todos-to-xlsx': (e, payload) => { assertMainWindow(e); if (isLocked()) throw new Error('locked'); return exportTodosToXlsx(payload) },

    // r3 dead-channel removal (2026-09-28): 'sync-todos-to-server' (offline no-op) deleted —
    // todoAPI.syncNow had zero renderer callers (SideNav sync goes through vuex, not IPC).
    // --- Diagnostic logs (renderer logs to a separate file; export diagnostics bundle) ---
    'log:write': (e, entries) => {
      try {
        if (!Array.isArray(entries)) return false
        // C7 (2026-10-02): per-sender rate gate BEFORE any disk work — the old handler ran
        // mkdirSync + statSync + appendFileSync on EVERY call with no gate at all, so a runaway
        // renderer could hammer the disk at IPC frequency (up to 200×4000 chars per call).
        // Sized generously (see LOG_WRITE_RATE above) so legitimate logging never trips it.
        if (!allowWithinRatePerSender(e, LOG_WRITE_RATE, 'log')) {
          log.warn('[IPC] log:write rate-capped, sender:', e && e.sender && e.sender.id)
          return false
        }
        // D13 C14 (2026-10-01): a dead `electron-log` require + `rlog.scope('renderer')` call used
        // to sit here — the scope object was created and discarded, the actual write below goes to
        // renderer.log via fs directly. Removed (no behavior change).
        // Write to a separate renderer.log (reuses electron-log's transports.file mechanism, scope isolated to a subdirectory)
        const fsx = require('fs')
        const dir = path.join(app.getPath('userData'), 'logs')
        fsx.mkdirSync(dir, { recursive: true })
        const file = path.join(dir, 'renderer.log')
        // Cap guard: a compromised renderer could write to disk without bound and fill the disk (dual limits on entry count/entry length; truncate when exceeded)
        const capped = entries.slice(0, 200)
        // Rotation: over 2MB archives to renderer.old.log (single copy). Without rotation a compromised renderer could keep flushing to disk (2026-09-05 final-review P2).
        try {
          const st = fsx.statSync(file)
          if (st.size > 2 * 1024 * 1024) {
            const old = path.join(dir, 'renderer.old.log')
            try { fsx.rmSync(old, { force: true }) } catch {}
            // P2 2026-09-12: renameSync can fail on Windows (renderer.old.log held open by an editor/
            // AV scanner). The old code let that throw into the outer catch → append was skipped →
            // the file grew past 2MB forever (cap semantics lost). Degrade to truncating the current
            // file instead: we lose the archived copy once but keep the hard 2MB bound.
            try {
              fsx.renameSync(file, old)
            } catch (rerr) {
              try { log.warn('[log:write] renderer.log rotation rename failed, degrading to truncate', rerr) } catch {}
              try { fsx.writeFileSync(file, '', 'utf8') } catch {}
            }
          }
        } catch { /* first write: file does not exist yet */ }
        // 2026-09-10 P2: lines is an array; the old `lines + NL` went through array+string join(',')
        // — comma-containing entries got split and squeezed onto one line. Now joined with explicit newlines (pure logic extracted to fixUtil.formatLogLines for testability).
        fsx.appendFileSync(file, fixUtil.formatLogLines(capped) + String.fromCharCode(10), 'utf8')
        return true
      } catch (err) { console.error('[log:write]', err); return false }
    },
    'log:open-dir': (e) => {
      // W67 F2 (2026-11-19): this surface used to be gateless while every sibling channel here
      // (export/updater/quit-and-install) gates isLocked + assertMainWindow — a hidden/second
      // renderer window could pop the logs folder over the lock screen at will. Same gate as
      // the siblings: main-window-only, refused while the security lock is armed.
      assertMainWindow(e); if (isLocked()) throw new Error('locked')
      try {
        const dir = path.join(app.getPath('userData'), 'logs')
        fs.mkdirSync(dir, { recursive: true })
        shell.openPath(dir)
        return true
      } catch (err) { console.error('[log:open-dir]', err); return false }
    },

    // --- Auto-update ---
    // D6 P2 (2026-09-21): main-window + locked-state gates on all three mutating updater channels
    // (status stays readable — it leaks nothing and the settings page polls it from the main window only anyway).
    'updater:check': (e) => { assertMainWindow(e); if (isLocked()) throw new Error('locked'); return updater.check() },
    'updater:download': (e) => { assertMainWindow(e); if (isLocked()) throw new Error('locked'); return updater.downloadUpdate() },
    // F4 (2026-10-21): the install-quit path used to bypass the tray-quit confirmation — a running
    // pomodoro died silently when the user clicked "restart to update" (quitAndInstall skips the
    // whole quit chain's confirm gates). Reuse the tray confirm (index.js quitFromTrayInner):
    // ask via the SAME durable-session gate + i18n copy; cancel returns false so the settings UI
    // sees "not installed" instead of a silent success.
    'updater:quit-and-install': async (e) => {
      assertMainWindow(e); if (isLocked()) throw new Error('locked')
      try {
        const sessionLive = ctx.tomatoSession ? ctx.tomatoSession.hasRunningSession() : false
        if (sessionLive) {
          const { response } = await require('electron').dialog.showMessageBox({
            type: 'question',
            title: i18n.mt('quitFocusActiveTitle'),
            message: i18n.mt('quitFocusActiveTitle'),
            detail: i18n.mt('quitFocusActiveMsg'),
            buttons: [i18n.mt('quitFocusQuit'), i18n.mt('quitFocusCancel')],
            cancelId: 1, defaultId: 1, noLink: true,
          })
          if (response !== 0) return false // user kept the pomodoro: no install
        }
      } catch (err) {
        // Symmetric with index.js quitFromTrayInner: a failed confirm dialog must carry cancel
        // semantics — never tear down a live pomodoro because the dialog could not open.
        log.warn('[IPC] quit-and-install confirm dialog failed, aborting install-quit', err)
        return false
      }
      return updater.quitAndInstall()
    },
    'updater:status': () => updater.getStatus(),

    // --- Data storage location (F-RELOC: configurable userData + safe migration) ---
    // Read-only info for the settings page: current dir, boot-redirect state, free bytes.
    'data:location-info': (e) => {
      assertMainWindow(e)
      const dl = require('../data-location.cjs')
      const ud = app.getPath('userData')
      return { currentDir: ud, bootRedirect: dl.readBootRedirect(), freeBytes: dl.volumeFreeBytes(ud) }
    },
    // Migration: {targetDir} optional — when absent the main process pops the native directory
    // picker (same pattern as pick-backup-dir). Pipeline: validate → i18n confirm dialog →
    // close the DB (better-sqlite3 close checkpoints TRUNCATEs the WAL, so the source files are
    // static for the copy) → data-location.migrateData → relaunch. On ANY failure the DB is
    // re-inited against the UNTOUCHED source dir so the app keeps running on the old location.
    'data:relocate': async (e, payload) => {
      assertMainWindow(e); if (isLocked()) throw new Error('locked')
      const dl = require('../data-location.cjs')
      // D1 #1 (P1) test-isolation guard: under TODO_USER_DATA_DIR/TODO_DB_DIR the "current dir"
      // is the isolated env dir, but migrateData writes the boot file into the REAL home dir —
      // a migrated test instance would redirect the user's PRODUCTION install on its next boot.
      // Refuse structurally before anything else (no dialogs, no db close).
      if (process.env.TODO_USER_DATA_DIR || process.env.TODO_DB_DIR) {
        return { ok: false, error: 'relocation is disabled in isolated/test instances' }
      }
      const { dialog } = require('electron')
      const ud = app.getPath('userData')
      const o = (payload && typeof payload === 'object') ? payload : {}
      let targetDir = typeof o.targetDir === 'string' ? o.targetDir : ''
      if (!targetDir) {
        const r = await dialog.showOpenDialog(getMainWindow() || undefined, { title: i18n.mt('dataLocPickTitle'), properties: ['openDirectory', 'createDirectory'] })
        if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true }
        targetDir = r.filePaths[0]
      }
      const v = dl.validateTarget(targetDir, ud)
      if (!v.ok) return { ok: false, error: v.reason }
      // D1 #8b: a running pomodoro must not die inside the migration's close→relaunch window.
      // Reuses the exact updater:quit-and-install confirm pattern (same durable-session gate +
      // i18n copy); cancel aborts BEFORE the DB handle is touched.
      try {
        const sessionLive = ctx.tomatoSession ? ctx.tomatoSession.hasRunningSession() : false
        if (sessionLive) {
          const { response } = await dialog.showMessageBox({
            type: 'question',
            title: i18n.mt('quitFocusActiveTitle'),
            message: i18n.mt('quitFocusActiveTitle'),
            detail: i18n.mt('quitFocusActiveMsg'),
            buttons: [i18n.mt('quitFocusQuit'), i18n.mt('quitFocusCancel')],
            cancelId: 1, defaultId: 1, noLink: true,
          })
          if (response !== 0) return { ok: false, canceled: true }
        }
      } catch (err) {
        // Same cancel semantics as the updater sibling: a failed dialog never tears down state.
        log.warn('[IPC] data:relocate pomodoro confirm dialog failed, aborting migration', err)
        return { ok: false, canceled: true }
      }
      // Confirm AFTER validation so the dialog only ever describes a feasible migration; the
      // copy discloses the moved surfaces + the source-is-preserved rollback guarantee.
      try {
        const { response } = await dialog.showMessageBox({
          type: 'question',
          title: i18n.mt('dataLocConfirmTitle'),
          message: i18n.mt('dataLocConfirmTitle'),
          detail: i18n.mt('dataLocConfirmMsg', { d: targetDir }),
          buttons: [i18n.mt('dataLocConfirmBtn'), i18n.mt('quitFocusCancel')],
          cancelId: 1, defaultId: 0, noLink: true,
        })
        if (response !== 0) return { ok: false, canceled: true }
      } catch (err) {
        // A failed confirm dialog must carry cancel semantics (same rule as updater:quit-and-install):
        // never tear down a live DB handle because the dialog could not open.
        log.warn('[IPC] data:relocate confirm dialog failed, aborting migration', err)
        return { ok: false, canceled: true }
      }
      // Close the DB before the copy. Best-effort scheduler flush first (reminder dedupe ledger),
      // then close; a close failure aborts BEFORE any file was touched — nothing to roll back.
      try {
        // D1 #8a: stop the external-write fs.watchFile poll FIRST — a tick firing between close()
        // and the copy would read/write through the moved tree (and a pending debounce kick would
        // fire against the closed handle). Re-exported by external-db-watch.js (index.js untouched).
        try { require('../external-db-watch').stopLatestDbWatch() } catch (werr) { log.warn('[IPC] data:relocate stop external db watch failed', werr) }
        // W32 (P2, mirrors updater.js preInstallSyncSettle's W16 ordering): after dbm.close() the
        // migration runs for minutes and the exit timer adds a further 400ms window — the LAN sync
        // server / in-flight rounds / relay poller stayed alive through it and would write
        // watermarks or cursors against the CLOSED handle. Fire the quit-path stops HERE, while
        // the DB handle is still open (same trigger set index.js's quit flush uses):
        //   1. stopSyncForQuit: closes in-flight LAN round sockets and persists pull/push
        //      watermarks + the security ring before the handle closes.
        //   2. relay stopForQuit: halts the poller and lets an in-flight round's persist land
        //      (same await-the-stop contract as the quit chain).
        // Fire-and-forget: the stops' internal await chains settle by design margin, the same
        // trade-off updater.js documents for the install window.
        try {
          const cap = require('../capture-endpoint')
          if (typeof cap.stop === 'function') {
            const p = cap.stop()
            if (p && typeof p.catch === 'function') p.catch(() => { /* best-effort */ })
          }
        } catch (e) { try { log.warn('[IPC] data:relocate capture endpoint stop failed:', e && e.message) } catch { /* best-effort */ } }
        try {
          const cpBoot = require('../cross-platform/bridge-bootstrap')
          if (typeof cpBoot.stopCrossPlatformBridge === 'function') {
            const p = cpBoot.stopCrossPlatformBridge()
            if (p && typeof p.catch === 'function') p.catch(() => { /* best-effort */ })
          }
        } catch (e) { try { log.warn('[IPC] data:relocate cross-platform bridge stop failed:', e && e.message) } catch { /* best-effort */ } }
        try {
          const lanSync = require('../lan-sync-bootstrap')
          if (typeof lanSync.stopSyncForQuit === 'function') {
            const p = lanSync.stopSyncForQuit()
            if (p && typeof p.catch === 'function') p.catch(() => { /* best-effort */ })
          }
        } catch (e) { try { log.warn('[IPC] data:relocate LAN sync settle failed:', e && e.message) } catch { /* best-effort */ } }
        try {
          const relay = require('../relay-sync-bootstrap')
          if (typeof relay.stopForQuit === 'function') {
            const p = relay.stopForQuit()
            if (p && typeof p.catch === 'function') p.catch(() => { /* best-effort */ })
          }
        } catch (e) { try { log.warn('[IPC] data:relocate relay settle failed:', e && e.message) } catch { /* best-effort */ } }
        try { if (ctx.scheduler && ctx.scheduler.flushFiredNow) ctx.scheduler.flushFiredNow() } catch { /* best-effort */ }
        if (ctx.dbm && ctx.dbm.close) ctx.dbm.close()
      } catch (err) {
        const msg = String((err && err.message) || err)
        try { if (ctx.dbm && ctx.dbm.init) ctx.dbm.init(ud) } catch { /* re-init is best-effort; close() already swallowed real errors */ }
        // W29 (P2): the watch was stopped BEFORE close() (same as the migration path below) —
        // when the best-effort re-init here actually produced a live handle, the poll must be
        // re-armed too, or external (CLI) write detection stays blind for the whole session.
        // Probe with a getMeta round-trip first: restarting the poll over a dead handle would
        // just warn-loop on every tick (same rule as the migration-failed branch below).
        let closeFailWatchRestarted = false
        try {
          let probeOk = false
          try { probeOk = !!ctx.dbm && ctx.dbm.call('getMeta', 'schemaVersion') != null } catch { /* dead handle: no restart */ }
          if (probeOk) {
            require('../external-db-watch').restartLatestDbWatch()
            closeFailWatchRestarted = true
            // W36 F2: same live-handle gate as the watch — re-arm LAN sync + relay poller too,
            // or they stay dead for the whole session after a failed relocation.
            restartSyncSurfaces('close-failed')
          }
        } catch (e3) { log.warn('[IPC] data:relocate restart external db watch after close failure failed', e3) }
        log.warn('[IPC] data:relocate close failed:', msg, closeFailWatchRestarted ? '(external db watch + sync surfaces re-armed)' : '(external db watch + sync surfaces NOT re-armed — re-init failed)')
        return { ok: false, error: i18n.mt('dataLocCloseFailed', { msg }) }
      }
      const r = await dl.migrateData(ud, targetDir, {
        // Progress fan-out to the asking renderer (the migration modal subscribes via
        // onMigrateProgress; copy yields the event loop every few files so these actually fire).
        onProgress: p => {
          try {
            // W27 (P2): `e.sender` IS a webContents — it has `.send` but NO `.webContents`
            // property, so the old unconditional `win.webContents.send` threw
            // TypeError (undefined.send) on the primary branch and the outer catch swallowed
            // it; the migration modal never received a single progress event. Send through
            // whichever surface the fallback actually produced.
            const win = e.sender && !e.sender.isDestroyed() ? e.sender : getMainWindow()
            if (win && !win.isDestroyed()) {
              if (win.webContents) win.webContents.send('data-migrate-progress', p)
              else win.send('data-migrate-progress', p)
            }
          } catch (err) { /* progress is best-effort */ }
        },
      })
      if (!r.ok) {
        // Source untouched by contract (data-location.cjs never deletes/modifies the source) —
        // re-init on the old dir restores the running state and the user gets an honest error.
        try { if (ctx.dbm && ctx.dbm.init) ctx.dbm.init(ud) } catch (e2) { log.error('[IPC] data:relocate re-init after failed migration also failed', e2) }
        // M8B fix 1 (P1): the watch was stopped before close(); after a successful re-init the
        // poll must be re-armed, or CLI direct-write detection stays blind for the whole session.
        // Only when re-init succeeded (probe the handle with a getMeta) — restarting the poll
        // over a dead handle would just warn-loop on every tick.
        // W9 fix 2 (2026-10-26): `ctx.dbm && ctx.dbm.init` is always true — the probe replaces
        // that vacuous gate. The re-init above is best-effort and may have been swallowed by its
        // own try/catch; only a live getMeta round-trip proves the handle actually works.
        let watchRestarted = false
        try {
          let probeOk = false
          try { probeOk = !!ctx.dbm && ctx.dbm.call('getMeta', 'schemaVersion') != null } catch { /* dead handle: no restart */ }
          if (probeOk) {
            require('../external-db-watch').restartLatestDbWatch()
            watchRestarted = true
            // W36 F2: same live-handle gate as the watch — re-arm LAN sync + relay poller too,
            // or they stay dead for the whole session after a failed relocation.
            restartSyncSurfaces('migration-failed')
          }
        } catch (e3) { log.warn('[IPC] data:relocate restart external db watch after failed migration failed', e3) }
        log.error('[IPC] data:relocate migration failed:', r.error, watchRestarted ? '(external db watch + sync surfaces re-armed)' : '(external db watch + sync surfaces NOT re-armed — re-init failed)')
        return { ok: false, error: r.error }
      }
      log.info('[IPC] data:relocate migrated to', r.target, '— relaunching')
      // Success: inform the user synchronously (showMessageBoxSync BLOCKS until OK, so the
      // "migration done, old location preserved" notice is actually seen — the async
      // showMessageBox promise resolved into a modal that the relaunch timer destroyed after
      // 400ms, i.e. effectively never read), THEN relaunch into the new location via the boot
      // file written by migrateData. exit() skips the quit-flush chain, which is correct here:
      // the DB handle is already closed and the source dir is intact.
      try { dialog.showMessageBoxSync({ type: 'info', title: i18n.mt('dataLocDoneTitle'), message: i18n.mt('dataLocDoneMsg', { old: ud }) }) } catch { /* best-effort */ }
      setTimeout(() => { try { app.relaunch(); app.exit(0) } catch { /* dying anyway */ } }, 400)
      return { ok: true, target: r.target }
    },

    // --- Build fingerprint (W31 P1) — the diagnostic payload for the About section ---
    // Same shared builder as the About UI (shared/build-fingerprint.mjs): version + git SHA
    // (build-time injection or live git description) + channel, so a user report and the
    // diagnostic bundle always carry the identical build string.
    'app:build-info': () => require('../build-info.cjs').getBuildInfo()
  }
}
