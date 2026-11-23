/**
 * Main process entry — PickDone offline implementation * IPC channel names stay aligned with the project baseline, easing a later swap to a real cloud backend * Window lifecycle lives in windows.js; IPC handlers live in handlers/*.js — this file stays the assembly point (wiring + unified handler error-wrap loop + tray + quit chain). */
const { app, BrowserWindow, ipcMain, Tray, Menu, dialog } = require('electron')
// globalShortcut is required by quick-add/pomodoro-float and other modules (avoid duplicates)
const path = require('path')
// The renderer has no nodeIntegration; pass the real version to preload via env var (todoAPI.version)
process.env.APP_VERSION = app.getVersion()
const fs = require('fs')
const log = require('electron-log')
require('./log-isolation') // test isolation: redirect electron-log file transport into TODO_DB_DIR/TODO_USER_DATA_DIR

const dbm = require('./db')
const fixUtil = require('./fix-util')
// C11 (2026-09-26): quit gate for the external-write poll — see ext-watch-gate.js and onChange below.
const extWatchGate = require('./ext-watch-gate')
const { handleAppProtocol } = require('./protocol')
// The .cjs extension must be spelled out: require's resolution algorithm does not include .cjs (once threw Cannot find module at startup)
const dbRecovery = require('./dbRecovery.cjs')
const scheduler = require('./scheduler')
const i18nM = require('./i18n')
const closeBehavior = require('./close-behavior')
const tomatoFloat = require('./tomato-float')
const tomatoTaskbar = require('./tomato-taskbar')
const quickAdd = require('./quick-add')
const updater = require('./updater')
const appAudit = require('./audit')
// Extracted clusters (DI factories; constructed below once their injected deps exist)
const { createBroadcasts } = require('./broadcast')
const { createTrayCluster } = require('./tray-lease')
const { createCriticalBackupRestore } = require('./critical-backup-restore')

app.setName('pickdone') // standalone userData directory, does not affect the project baseline
// Windows toast notifications resolve the app name/icon via the AppUserModelID; without this they show "electron.app". // Must match package.json build.appId — the electron-builder Start Menu shortcut carries the same AUMID.
app.setAppUserModelId('com.pickdone.app')

// EPIPE tolerance: in dev, when the parent shell exits it takes the inherited stdout/stderr pipes with it; after that, any write from console.log / // electron-log's console transport raises an uncaught EPIPE exception → the main process pops an error dialog (verified P0 on 2026-08-30). Node's default behavior for failed pipe writes is to throw; swallow it here: failing to write logs must not drag down the whole app.
for (const stream of [process.stdout, process.stderr]) {
  if (stream && typeof stream.on === 'function') stream.on('error', () => {})
}
process.on('uncaughtException', (e) => {
  // Fully tolerate pipe/stream-destroyed errors (a broken log stream does not affect functionality); rethrow everything else through the default dialog without masking real bugs
  if (e && (e.code === 'EPIPE' || e.code === 'ERR_STREAM_DESTROYED' || e.code === 'ERR_STREAM_WRITE_AFTER_END')) return
  // P2 2026-09-17: leave a breadcrumb before the rethrow — the default dialog can be dismissed/skipped // and the crash then leaves no trace in the log file for post-mortem diagnosis
  try { log.error('[uncaughtException]', e && e.stack || e) } catch {}
  throw e
})
// Promise 侧兜底:只记日志不退出(与 uncaughtException 的 rethrow 不同——rejection 多为单点 IO 失败, // 静默吞掉比整窗崩溃更符合本地优先应用的可用性;但必须留痕,否则不可诊断)(2026-09-05 终审 P2)
process.on('unhandledRejection', (reason) => {
  try { log.warn('[unhandledRejection]', reason && (reason.stack || reason.message || reason)) } catch {}
})

// Disable HTTP disk cache for renderer ESM modules (app:// already sends no-cache but Chromium still caches, // which once made revised JS ineffective — the root cause of both blank-screen and stale-logic incidents); reading local resources directly has no performance cost
app.commandLine.appendSwitch('disable-http-cache')
// Test isolation: TODO_USER_DATA_DIR gives test instances a separate data directory coexisting with the dev instance (SQLite WAL multi-process safety is backstopped by external-write detection)
// Data-location priority: TODO_USER_DATA_DIR env (test isolation, unchanged) > boot redirect file (data-location.cjs) > electron default userData.
const bootRedirect = require('./data-location.cjs').readBootRedirect()
if (process.env.TODO_USER_DATA_DIR) app.setPath('userData', process.env.TODO_USER_DATA_DIR)
else if (bootRedirect) app.setPath('userData', bootRedirect)
// Boot-location honesty (boot-notice.cjs): snapshotted at module init — before whenReady.
const bootRedirectState = require('./data-location.cjs').readBootRedirectState()
// Hardware acceleration switch (aligned with the reference enableHardwareAcceleration; must be called before ready)
try {
  const c = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'config.json'), 'utf8'))
  if (c.enableHardwareAcceleration === false) app.disableHardwareAcceleration()
} catch (e) { /* no config on first launch */ }

// tray handle + display lease live in tray-lease.js; thin delegators below keep every call site and test anchor unchanged
const trayCluster = createTrayCluster({ Tray, Menu, log, i18n: i18nM, tomatoTaskbar, tomatoFloat, showMainOrLock, quitFromTray })
const state = { quitByUser: false } // shared with windows.js close handler (was a module var in the pre-split index.js)

const { readConfig, writeConfig } = require('./config-store')

// Submodules like scheduler/notify-sound get the main window via window-ref, avoiding a reverse require('./index') dependency
const windowRef = require('./window-ref')

function showMainOrLock () {
  // --no-focus: e2e/smoke instances never steal focus or cover the user's screen — // parked on the secondary display (or off-screen when none) via window-ref.parkForTest
  const inactive = process.argv.includes('--no-focus')
  if (isLocked()) { securityLock.focusLock(); return }
  const w = getMainWindow()
  if (w) {
    if (inactive) { windowRef.parkForTest(w, { screen: require('electron').screen }); return }
    w.show(); w.focus(); return
  }
  // Main window destroyed (clicking X when closeActionMinimize=false): recreate rather than lose it forever (tray/second-instance both go through here)
  createMainWindow()
}

const { createSecurityLock } = require('./security-lock')
const { createShortcuts } = require('./shortcuts')
const securityLock = createSecurityLock({ getMainWindow, showMainOrLock, readConfig, writeConfig, i18n: i18nM, log, isQuitting: () => quitting })
const { isLocked, lockAppNow, unlockAppNow, verifyLockPassword, isLockWindow } = securityLock
const { allowWithinRate } = require('./security-lock') // pure sliding-window limiter for the notification channel
const { nextWatchBaseline } = require('./watch-baseline') // pure baseline update for the external-write watcher resync
const { createExternalDbWatch } = require('./external-db-watch') // external-write poll (moved verbatim out of this file)
quickAdd.setLockProbe(isLocked) // the global quick-add shortcut does not summon while the screen is locked (summoning = input silently lost)
const shortcuts = createShortcuts({ getMainWindow, showMainOrLock, quickAdd, i18n: i18nM, log })
const { applyShortcuts } = shortcuts

/* ---------------- Main window (factory lives in windows.js; this file wires shared deps) ---------------- */
const { createWindowManager } = require('./windows')
const windowManager = createWindowManager({
  readConfig, writeConfig, i18n: i18nM, log, windowRef, closeBehavior,
  tomatoTaskbar, updater, applyShortcuts, shortcuts, scheduler,
  isLocked, lockAppNow, showMainOrLock,
  isQuitting: () => quitting, getState: () => state, getTray: trayCluster.getTray,
  // W73-F2 #1: expose the quit chain's in-flight state to the close handler — while the quit-confirm
  // dialog is open a second X click must not resolve to the 'close' intent and destroy the window
  // (a Cancel then left a windowless resident app). Arrow closure: quitFromTrayGuard is declared
  // below, but only dereferenced at close time (same deferred-reference pattern as quitFromTray).
  isQuitConfirmBusy: () => quitFromTrayGuard.busy,
  // F1 (2026-10-22): exit-mode X must reach the same guarded quit chain as the tray (quitFromTray is a hoisted declaration — safe to reference here)
  requestUserQuit: quitFromTray,
  // D10 (2026-09-27): renderer-death hooks — clear the stale tomato countdown lease and let the // crash counter health window live in windows.js (see crashRelaunchDecision in handlers/shared).
  onRendererGone: clearTomatoLiveText
})
const createMainWindow = windowManager.createMainWindow
function getMainWindow () { return windowManager.getMainWindow() }

/* ---------------- Broadcast DB changes to all windows (reference: todos-changed) — impl in broadcast.js ---------------- */
const { broadcastTomatoRecordsChanged, broadcastTodosChanged, broadcastWhiteNoiseUpdated } = createBroadcasts({ BrowserWindow })

/* ---------------- Tiered recovery from DB corruption (P0 data-loss prevention) — implementation extracted to dbRecovery.cjs (independently testable) ---------------- */
function attemptDbRecovery (ud, retryInit) { return dbRecovery.attemptDbRecovery(ud, retryInit) }
// Segment-replay wiring (busCommit doors + degraded-dump disclosure) moved verbatim to
// critical-backup-restore.js; the caller-side gates below (jsonRestoreAllowed, sentinel
// lifecycle, watermark invalidation) stay here — they are the recovery-dialog policy.
const { restoreFromCriticalBackup, describeRecoveryDegraded } = createCriticalBackupRestore({ dbRecovery, log })

/* ---------------- External-write listener: when the CLI writes the DB directly, the running App refreshes automatically ----------------
   Implementation moved verbatim to external-db-watch.js (factory carries the closure state the
   module lets used to hold). Pure dependency injection; the top-level construction below is
   side-effect-free — the watcher only arms when watchDbForExternalWrites() runs in whenReady. */
const extWatch = createExternalDbWatch({
  app, log, dbm, fixUtil, extWatchGate, nextWatchBaseline, scheduler,
  getMainWindow, isLocked, dbApi,
  broadcastTodosChanged, broadcastTomatoRecordsChanged, BrowserWindow
})


/* ---------------- External-link safety: only http/https allowed ---------------- */
function isSafeExternal (url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url)
}

const attachments = require('./attachments')
const { attachDir } = attachments


// TQ-1 (2026-10-03): durable running-session ownership — created in registerIpc (db handle is // module-initialized before whenReady). From here on the tray-text lease below is DISPLAY-ONLY: // quit guards and startup reconciliation consult the durable 'tomatoRunningSession' meta row.
let tomatoSession = null

/* ================= Tray: creation/menu/tooltip/lease live in tray-lease.js; the quit-confirm chain stays here (source-shape-pinned) ================= */
// Tray quit with focus-in-progress confirmation
async function quitFromTray () {
  // D10 (2026-09-27): re-entrancy guard — a second tray-quit click while the confirm dialog is // open used to enter again (two dialogs, two quit chains, quitByUser race). Rejected before the // first await.
  if (!quitFromTrayGuard.enter()) return
  try {
    return await quitFromTrayInner()
  } finally { quitFromTrayGuard.exit() }
}
async function quitFromTrayInner () {
  // W79 F2: a tray-quit click (or deferred exit-mode requestUserQuit) landing inside the 0.5-2.5s
  // flush window (quitting) or after it (flushDone) used to re-enter and pop the "focus is active,
  // quit?" confirm dialog MID-TEARDOWN over an unstoppable quit (the durable session row is only
  // cleared inside flushNow). Pure decision unit-tested in quit-guards tests.
  if (!shouldRunQuitConfirm({ quitting, flushDone })) return
  state.quitByUser = true
  // P2 2026-09-23: a running pomodoro used to die silently on tray-quit — the ledger only ever // records on completeFocus/giveUp, so the in-progress session vanished with no confirm and no record. Ask before tearing everything down (the tray stays alive until confirmed).
  // TQ-1 (2026-10-03): the confirm gate now consults the DURABLE 'tomatoRunningSession' meta row // (written by every renderer FSM transition, main or float window), not the tray-text lease. // The lease (tomatoLiveText) was a display artifact: a throttled/crashed renderer let a live
  // focus quit with no confirm, and a float-originated focus never refreshed the lease at all // (update-tomato-taskbar is main-window-gated). The lease remains for the tooltip detail text // only; isLiveTextFresh stays exported for its lease-semantics unit tests.
  const sessionLive = tomatoSession ? tomatoSession.hasRunningSession() : false
  if (sessionLive) {
    try {
      const { dialog } = require('electron')
      const { response } = await dialog.showMessageBox({
        type: 'question',
        title: i18nM.mt('quitFocusActiveTitle'),
        message: i18nM.mt('quitFocusActiveTitle'),
        detail: i18nM.mt('quitFocusActiveMsg') + '\n\n' + trayCluster.getTomatoLiveText(),
        buttons: [i18nM.mt('quitFocusQuit'), i18nM.mt('quitFocusCancel')],
        cancelId: 1,
        defaultId: 1,
        noLink: true,
      })
      if (response !== 0) { state.quitByUser = false; return } // cancelled: restore quit intent
    } catch (e) {
      // QC 2026-10-09: the confirm dialog failed to OPEN (native dialog error) — quitByUser was
      // already committed above the await, so the old catch fell through to app.quit() and killed
      // a live pomodoro with no confirmation (and later cleared its durable row). A dialog failure
      // must carry the same semantics as a cancel: abort the quit, restore quit intent.
      state.quitByUser = false
      log.warn('[Tray] quit confirm dialog failed, aborting quit', e)
      return
    }
  }
  // win can be a DESTROYED instance here (closeActionMinimize=false destroys the window on X but only // createMainWindow reassigns the module var) — getBounds on it throws "Object has been destroyed" and // kills the whole quit chain. Route through the live-window guard.
  const qw = getMainWindow()
  // P1 2026-09-12: writeConfig here used to run bare — a disk-full/locked config.json threw straight // out of the tray-menu click handler. The tray was already destroyed below, so the quit died // mid-chain leaving a zombie process (no window, no tray). Same try-wrap as windows.js close path.
  // F4 #5 (2026-10-21): windows.js persistBoundsState — getBounds() on a MAXIMIZED window returns the full-screen rect, which used to be stamped as the next launch's restore size (giant non-maximized window + lost maximized state). Same normalized shape as close.
  if (qw) { windowManager.persistBoundsState(qw) }
  // Destroy the tray icon first (why: see tray-lease.js destroyTray) — the icon only disappears on Windows when the process exits, while the quit path can take seconds
  trayCluster.destroyTray()
  // W78: release the W73 confirm guard BEFORE app.quit(). Electron emits before-quit AND the
  // window-close phase SYNCHRONOUSLY inside this app.quit() call, while this wrapper's finally
  // (guard.exit) only runs on a microtask — so the quit's own window-close re-entered the
  // windows.js close handler with the guard still busy and was swallowed by the W73-F2 check:
  // the committed quit prevented its own window close, will-quit never fired (flushNow never
  // ran, no hang fallback was armed) and the app hung resident with exit-mode X. The guard's
  // job is only the dialog-in-flight window; once the quit is committed (this line) the quit's
  // own close must pass. Idempotent with the wrapper's finally.
  quitFromTrayGuard.exit()
  app.quit()
}

// Thin delegators onto tray-lease.js — call sites (whenReady createTray, hctx, windowManager,
// second-instance flows) and the tq1/round6 source-shape test anchors keep working unchanged.
function createTray () { return trayCluster.createTray() }
function clearTomatoLiveText () { return trayCluster.clearTomatoLiveText() }
function updateTomatoTray (text) { return trayCluster.updateTomatoTray(text) }
function rebuildTrayMenu () { return trayCluster.rebuildTrayMenu() }

/* Custom protocol privileges: moved to ./protocol-privileges (required at module top, timing unchanged — must run before 'ready') */
require('./protocol-privileges')

/* ================= Single-instance lock & startup ================= */
// D10: true only for the singleton-lock WINNER after full startup. Declared before its first
// assignment below — the duplicate instance's app.quit() used to run the whole will-quit flush
// chain (preventDefault + quitAck + 500ms floor before a no-op flushNow) with a null db handle
// and no windows.
let ranFullInit = false
// Multi-instance opt-in (2026-10-01, src/main/multi-instance.js): PICKDONE_MULTI=1 scopes the
// singleton lock per data dir — the lock file lives in userData, and app.setPath('userData',
// TODO_USER_DATA_DIR) already ran at module top, so instances with different data dirs hold
// independent locks. Default (no env) passes NO arguments: byte-identical to the historical call.
const multiInstance = require('./multi-instance')
// Retry launches pause briefly before the lock request: the previous instance's dying
// process tree needs a moment to release the singleton mutex. Default launches: no delay.
if (multiInstance.preLockDelayMs(process.argv)) multiInstance.sleepSync(multiInstance.preLockDelayMs(process.argv))
// Multi mode only: wait out a stale singleton lockfile (the killed instance's crashpad
// handler holds <userData>/lockfile for ~10s after a hard kill; every launch inside that
// window fails the lock and used to quit silently). A live holder keeps the file held for
// its whole lifetime, so this times out into the normal (denying) lock request.
if (multiInstance.isMultiEnabled(process.env)) {
  const stale = multiInstance.clearStaleSingletonLockFileSync(app.getPath('userData'))
  if (!stale.cleared) {
    process.stderr.write('[MultiInstance] singleton lockfile still held after ' + stale.waitedMs + 'ms — requesting lock anyway\n')
  }
}
const __multiLockArgs = multiInstance.lockRequestArgs(process.env, app.getPath('userData'))
if (!app.requestSingleInstanceLock(...__multiLockArgs)) {
  // A lock denied right after a hard kill is usually a stale holder (dying child
  // processes), and Electron caches the failed request, so an in-process retry never
  // succeeds. Opt-in multi mode relaunches itself (bounded by --pickdone-lock-retry)
  // so a crash-restart wins the lock; a real same-dir duplicate still terminates.
  // Default (non-multi) mode keeps the historical instant quit.
  if (multiInstance.shouldRelaunchOnLockLoss(process.env, process.argv)) {
    // stderr, not electron-log: this runs pre-ready, before the file transport exists.
    process.stderr.write('[MultiInstance] singleton lock denied — relaunching (attempt ' +
      (multiInstance.lockRetryCount(process.argv) + 1) + '/' + multiInstance.LOCK_RETRY_MAX + ')\n')
    app.relaunch({ args: multiInstance.relaunchArgv(process.argv, multiInstance.lockRetryCount(process.argv) + 1, process.cwd()) })
  } else {
    process.stderr.write('[MultiInstance] singleton lock denied — giving up\n')
  }
  app.quit()
} else {
  // D10 (2026-09-27): singleton-lock winner — only this instance may run the will-quit flush chain
  // (the duplicate's app.quit() has no DB and no windows; see shouldRunQuitFlush in will-quit).
  ranFullInit = true
  // Round-3 stability (2026-09-26): show() deferred until whenReady during cold-start init — a
  // BrowserWindow before ready hard-throws (see second-instance-gate.js); d-wave 2026-10-14 adds the quitting guard.
  require('./second-instance-gate').wireSecondInstance(app, () => { showMainOrLock() }, () => quitting)

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null) // project baseline has no menu bar
    // 账本广播挂 db 层钩子(非 IPC handler):CLI 是独立进程直写 DB,不经过本进程 IPC,
    // 只有 db.call 统一出口能同时覆盖 App IPC 与外部写入后的通知(2026-09-04 实锤修复)
    dbm.setLedgerChangedHook(op => broadcastTomatoRecordsChanged(op))
    // P2 (dw wave5 2026-09-24): the plain-bak residue precheck and the pending-delete sweep are
    // pure fs over userData — sunk into dbRecovery.cjs (this module's declared home for startup
    // recovery, testable without electron); whenReady keeps one-line calls. Behavior unchanged:
    // 无 todos.db 但 .plain-bak 存在 = 加密迁移两步 rename 间崩溃的'两头都没有'窗口(2026-09-04 深审 P0),
    // 必须在此显式把 plain-bak 放回去;pending-delete-<ts>-* 是上次「重置数据」被占用改名挂起的文件。
    // W50 F2 (2026-11-13): the two promised calls had never actually been wired here — the comment
    // claimed the chain, but grep showed zero production callers. Crash-between-two-renames residue
    // (todos.db absent + plain-bak intact) let dbm.init take the create-new-file path and "succeed",
    // so attemptDbRecovery's init-failure catch never fired and the user silently ran on a fresh
    // empty db with the plain-bak stranded forever. Restore BOTH lines BEFORE dbm.init, as promised.
    {
      const ud0 = app.getPath('userData')
      require('./dbRecovery.cjs').preflightMigrateResidue(ud0, log)
      require('./dbRecovery.cjs').sweepPendingDeletes(ud0, log)
    }
    require('./boot-notice.cjs').surfaceMissingBootTarget({ getMainWindow, i18n: i18nM, log }, bootRedirectState)
    try {
      dbm.init(app.getPath('userData'))
    } catch (e0) {
      log.error('[Init] DB init failed:', e0)
      // D18 (2026-10-02): a transiently locked db.key (AV/indexer EPERM/EBUSY) fails init with
      // code DB_KEY_TRANSIENT_UNREADABLE while the DATABASE itself is healthy. Never enter the
      // recovery flow (rename/reset) for it: wait the lock out with a bounded sync backoff and
      // retry init once; only a lock persisting past that surfaces the dedicated dialog below
      // (no recovery rename, no reset-data button — resetting would destroy a healthy db).
      let e = e0
      if (e0 && e0.code === 'DB_KEY_TRANSIENT_UNREADABLE') {
        const keySleep = require('./db-key-read').sleepSync
        keySleep(500); keySleep(500)
        try { dbm.init(app.getPath('userData')); e = null } catch (e2) { e = e2 }
        if (!e) log.info('[Init] db.key lock cleared — init succeeded on retry (no recovery performed)')
      }
      if (e) {
      const { dialog, shell } = require('electron')
      const ud = app.getPath('userData')
      // D18: a db.key lock persisting past the retry is still NOT corruption — surface a
      // dedicated dialog WITHOUT the reset-data button instead of the recovery flow.
      if (e.code === 'DB_KEY_TRANSIENT_UNREADABLE') {
        dialog.showMessageBoxSync({
          type: 'error', title: i18nM.mt('appName'), message: i18nM.mt('dbFailMessage'),
          detail: e.message + ' — db.key is held by another process (antivirus/sync tool); the database itself is intact. Close the locking program and relaunch the app.',
          buttons: [i18nM.mt('btnOpenDataDirBackup'), i18nM.mt('btnQuit')], defaultId: 0, cancelId: 1
        })
        shell.openPath(ud)
        app.quit()
        return
      }
      // P2 2026-09-19: pass the retry hook — attemptDbRecovery now verifies the SQLite header magic
      // first and retries init once before renaming anything, so a healthy DB can no longer be
      // mislabeled .corrupt by a transient init failure (lock held / WAL race).
      const recoveredFrom = attemptDbRecovery(ud, () => dbm.init(ud))
      // P1 2026-09-20: source 'error' = the corrupt file could NOT be quarantined (rename failed,
      // e.g. AV/lock held) and NO backup was copied — treat it as NOT recovered so the dialog does
      // not loop on a false "recovered, relaunch" path; the label explains the actual failure.
      const recoveryFailed = !!(recoveredFrom && recoveredFrom.source === 'error')
      if (recoveryFailed) log.error('[Init] DB recovery aborted:', recoveredFrom.label)
      const recovered = recoveredFrom && !recoveryFailed
      if (recoveredFrom && (recoveredFrom.source === 'retry-ok' || recoveredFrom.source === 'transient')) {
        log.warn('[Init] DB init transient failure (header intact, no rename):', recoveredFrom.label)
      }
      let reinitErr = null
      try { dbm.init(ud) } catch (e2) { reinitErr = e2 }
      let restoredN = 0; let degradedNote = '' // F4 #9: degraded dump segments, disclosed in the dialog detail below
      // Sync-3 (D12): per-segment success report — the plain-bak cleanup gate needs to know EVERY snapshot segment was consumed.
      let restoreFullyConsumed = false
      // source is a structured branch flag; display copy must never drive logic (dbRecovery.cjs contract).
      // jsonRestoreAllowed gates on the re-init having succeeded: with a dead DB every busCommit in the
      // restore path throws and the "restore"
      // rebuilds nothing (2026-09-26 lubancat live catch; gate = dbRecovery.jsonRestoreAllowed).
      if (dbRecovery.jsonRestoreAllowed(recoveredFrom, reinitErr)) {
        const restored = restoreFromCriticalBackup(ud)
        restoredN = restored.tasks
        degradedNote = describeRecoveryDegraded(restored.degradedSegments) // F4 #9: surface what the dump was missing
        restoreFullyConsumed = !!restored.proved
        // GAP-D fix (2026-09-19): recovery writes go through dbm.call directly with no sync kick —
        // restored rows waited for the periodic round. Boot-time kick is safe: kickSyncRound no-ops
        // while the sync node is not initialized.
        try { require('./lan-sync-bootstrap').kickSyncRound('db-recovery') } catch { /* sync lazy-not-init */ }
      }
      // Sync-4/Sync-17 (D12): recovery-pending sentinel lifecycle. A parseable critical backup on
      // disk whose restore could NOT be consumed (re-init failed → jsonRestoreAllowed gate =
      // Sync-17; or segments failed/stayed unconsumed = Sync-4's crash twin) marks the sentinel so
      // the NEXT boot treats the healthy-header empty shell as re-coverable instead of answering
      // 'transient' forever; a proved restore clears it. This MUST sit outside the gate: the gate
      // is exactly what blocks the restore on reinitErr — one of the two states the sentinel is for.
      const jsonSnapshotUsable = !!(recoveredFrom && recoveredFrom.source === 'json' &&
        dbRecovery.backupJsonParseable(dbRecovery.criticalBackupPath(ud)))
      const snapshotConsumed = jsonSnapshotUsable && !reinitErr && restoreFullyConsumed
      if (jsonSnapshotUsable && !snapshotConsumed) {
        dbRecovery.markRecoveryPending(ud, { reason: reinitErr ? 'json-restore-blocked' : 'json-restore-unconsumed' })
        log.warn('[Init] recovery-pending sentinel written: parseable critical backup left unconsumed — next boot will replay the restore')
      } else {
        dbRecovery.clearRecoveryPending(ud)
      }
      // P1-6 (2026-09-19 data-safety round) / round-1 P0 (2026-09-21): ANY recovery that replaced
      // the DB file ('json' restore AND 'plain-bak' copy) rebuilt it in an OLDER oplog seq space —
      // stale persisted peer watermarks would sit above the restored rows and they would never be
      // re-pushed. Invalidate AFTER the recovery writes complete so the next round re-pushes the
      // full window to every peer (merge-apply is idempotent) and peers re-snapshot anything
      // already pruned from the rebuilt oplog. (Previously wired only on the 'json' branch — a
      // plain-bak restore kept stale watermarks and restored rows never reached peers.)
      if (recovered && (recoveredFrom.source === 'json' || recoveredFrom.source === 'plain-bak')) {
        try { require('./lan-sync-bootstrap').invalidateSyncWatermarks('db-recovery:' + recoveredFrom.source) } catch { /* sync lazy-not-init */ }
      }
      // [structure-ratchet 2026-10-25] detail assembly moved into dbRecovery.recoveryDetailText
      // (J4 transient copy + H4 sync-reset disclosure live there now).
      const detailMsg = dbRecovery.recoveryDetailText({
        errText: (e && e.message) || e, recoveryFailed, recoveredFrom, restoredN, reinitErr, degradedNote, mt: (k, p) => i18nM.mt(k, p),
      })
      const buttons = recovered
        ? [i18nM.mt('btnRecoverRelaunch'), i18nM.mt('btnOpenDataDir'), i18nM.mt('btnQuit')]
        : [i18nM.mt('btnOpenDataDirBackup'), i18nM.mt('btnResetRelaunch'), i18nM.mt('btnQuit')]
      const choice = dialog.showMessageBoxSync({
        type: 'error', title: i18nM.mt('appName'), message: i18nM.mt('dbFailMessage'),
        detail: detailMsg, buttons, defaultId: 0, cancelId: buttons.length - 1
      })
      // app.exit does not trigger will-quit: the relaunch path must explicitly unregister system hotkeys (otherwise the new instance misreports registration conflicts)
      const relaunchClean = () => { app.relaunch(); shortcuts.unregisterAll(); app.exit(0) }
      // P1 fix (2026-09-25): the branch chain is driven by the pure (recovered, choice) → action map
      // in dbRecovery.recoveryDialogAction. The recovered choice===1 button ("open data dir") used to
      // only app.quit() — shell.openPath was never called on that branch.
      const dialogAction = dbRecovery.recoveryDialogAction(recovered, choice)
      if (dialogAction === 'relaunch') {
        // P2 2026-09-12: the recovery-succeeded relaunch branch skipped the plain-bak cleanup that the
        // init-success path below does — after recovery the plaintext copy stayed in userData forever,
        // defeating at-rest encryption. Clear it before relaunching (same semantics, best-effort).
        // P1 (R4 2026-09-21): cleanup is now gated on an ACTUAL restore. The restore swallows
        // per-step errors — the old unconditional delete destroyed the last usable backup
        // (todos.db.plain-bak) whenever the JSON restore imported nothing. Only the 'json' branch
        // with restoredN > 0 AND a fully-consumed snapshot (Sync-3: every segment imported) proves
        // the DB was really rebuilt with current data, so only that branch may drop the bak.
        const jsonRestoreProved = recoveredFrom.source === 'json' && restoredN > 0 && restoreFullyConsumed
        const pb = path.join(ud, 'todos.db.plain-bak')
        if (jsonRestoreProved) {
          try {
            if (fs.existsSync(pb)) { fs.rmSync(pb, { force: true }); log.info('[Init] recovery OK: removed plaintext leftover todos.db.plain-bak before relaunch') }
          } catch (e0) { log.warn('[Init] plain-bak cleanup failed (pre-relaunch)', e0) }
        } else if (fs.existsSync(pb)) {
          log.warn('[Init] plain-bak 保留:恢复未证实导入任何数据行 (source=' + recoveredFrom.source + ', restoredN=' + restoredN + '),最后的备份不可删除')
        }
        relaunchClean()
      }
      else if (dialogAction === 'open-data-dir') { shell.openPath(ud); app.quit() }
      else if (dialogAction === 'reset-and-relaunch') {
        // Reset-data-and-relaunch. Root cause fixed (2026-09-09): unlink on an open SQLite file always
        // fails with EPERM on Windows and the blanket `catch {}` swallowed it — the user was told the
        // data was destroyed while todos.db survived intact. Close our handle first, then delete;
        // files that still cannot be unlinked are renamed aside (pending-delete-<ts>-*, swept at next
        // startup), and any residual failure is reported to the user instead of silently "succeeding".
        try { dbm.close() } catch {}
        const ts = Date.now()
        // F1 (2026-10-17): deletion moved to reset-data-fs.deleteResetTargets — the list now
        // covers the replay sentinels (recovery-pending.json + critical-state-backup.json, incl.
        // the ACTIVE default root via criticalBackupPath). The old list let cleanInitReplayDecision
        // resurrect just-destroyed data on the next boot. Failures are reported, not swallowed.
        const failures = require('./reset-data-fs').deleteResetTargets(ud, ts, (name, err) => log.warn('[Reset] 文件被占用无法直接删除,已改名挂起(下次启动清理):', name, err))
        if (failures.length) {
          // Never claim success when files survived: hand the list back to the dialog flow
          dialog.showErrorBox(i18nM.mt('appName'), i18nM.mt('dbFailMessage') + '\n\n' + failures.join('\n'))
        }
        relaunchClean()
      } else { app.quit() }
      return
      } // if (e) — D18: the transient db.key retry path above skips this whole recovery block
    }
    // mig-restore-sentinel-cleared-before-consumer (P2): the sentinel used to be cleared
    // unconditionally here while the replay it stands for only ran inside the init-failure catch —
    // a crash in that window stranded a parseable critical backup behind a cleared sentinel. Now
    // the success path re-evaluates the replay gate BEFORE clearing, runs the replay in the same
    // boot (before createMainWindow/scheduler reload), and mirrors the catch-path follow-ups (sync
    // kick + watermark invalidation). The plain-bak cleanup below is skipped while an unproved
    // replay leaves the snapshot unconsumed. Known unrecoverable window (stated): a hard crash
    // between the catch-block re-init and the markRecoveryPending write still strands the state.
    const __ud = app.getPath('userData')
    const replayDecision = dbRecovery.cleanInitReplayDecision(__ud)
    let replayProved = true
    if (replayDecision.replay) {
      log.warn('[Init] recovery-pending sentinel + parseable critical backup survived into a successful init — replaying the JSON restore before the window/scheduler come up')
      let restored = null
      try { restored = restoreFromCriticalBackup(__ud) } catch (e1) { log.error('[Init] recovery replay failed:', e1 && e1.message || e1) }
      replayProved = !!(restored && restored.proved)
      // Mirror the catch-path GAP-D kick: restored rows must not wait for the periodic sync round.
      try { require('./lan-sync-bootstrap').kickSyncRound('db-recovery-replay') } catch { /* sync lazy-not-init */ }
      // Post-recovery watermark invalidation (mirror of the catch path): the replay rebuilt rows in
      // an older oplog seq space — stale peer watermarks would sit above them forever otherwise.
      try { require('./lan-sync-bootstrap').invalidateSyncWatermarks('db-recovery-replay') } catch { /* sync lazy-not-init */ }
      if (replayProved) {
        dbRecovery.clearRecoveryPending(__ud)
        log.info('[Init] recovery replay consumed the snapshot provably — sentinel cleared')
      } else {
        log.error('[Init] recovery replay did NOT provably consume the snapshot — recovery-pending sentinel kept for the next boot')
      }
    }
    try {
      const pb = path.join(__ud, 'todos.db.plain-bak')
      const replayBlocking = replayDecision.replay && !replayProved
      if (fs.existsSync(pb) && replayBlocking) {
        log.warn('[Init] plain-bak kept: recovery replay did not prove snapshot consumption, last-resort backup is not removable')
      } else if (fs.existsSync(pb)) {
        fs.rmSync(pb, { force: true }); log.info('[Init] encrypted DB healthy, removed plaintext leftover todos.db.plain-bak')
      }
    } catch (e0) { log.warn('[Init] plain-bak cleanup failed', e0) }
    // A clean init with NO replayable state means any sentinel is stale (either the replay already
    // ran or there is nothing left to replay) — clear it. With a replay pending, the block above
    // owns the lifecycle (clear on proved, keep on unproved).
    if (!replayDecision.replay) { try { dbRecovery.clearRecoveryPending(__ud) } catch { /* best-effort */ } }
    // TQ-1 (2026-10-03): startup reconciliation — a focus whose renderer died (crash / hard kill /
    // throttled death without a terminal transition) left a durable 'tomatoRunningSession' row.
    // Book-or-void from that row instead of trusting the renderer's silent localStorage
    // voidExpired: the phase is recorded (idempotent deterministic id) or explicitly voided,
    // never silently dropped. Runs before any window comes up.
    try {
      if (!tomatoSession) {
        tomatoSession = require('./tomato-session').createTomatoSession({
          call: (op, p) => dbm.call(op, p), log
        })
      }
      tomatoSession.reconcile()
    } catch (e) { log.warn('[TomatoSession] startup reconcile skipped:', e && e.message) }
    handleAppProtocol()
    createMainWindow()
    const win = getMainWindow()
    tomatoTaskbar.init(win) // taskbar progress/title countdown/thumbnail toolbar (pomodoro, Windows native)
    createTray()
    scheduler.setSoundFile(path.join(__dirname, '../../assets/media/confirm1.ogg'))
    scheduler.setShowMainEntry(showMainOrLock) // D10: reminder notification clicks honor the security lock
    registerIpc()
    extWatch.watchDbForExternalWrites()
    // T7 win-bind P1-1: pay the PS cold start (~2.5s spawn + Add-Type) ONCE here at boot so the
    // first drag-release identify probes a hot adapter — the only binding entry point used to
    // spawn PS on the first release itself, and GetCursorPos then sampled ~1-1.7s AFTER the hand
    // let go (wrong-window binds / silent OWN_WINDOW-DESKTOP misses). prewarm never rejects and
    // is deliberately NOT called per-IPC.
    try { require('./win-bind').prewarm() } catch { /* best-effort boot prewarm */ }
    try {
      require('./capture-port-sentinel').wireCaptureDoor(require('./capture-endpoint').start(), log)
    } catch (e) { log.warn('[Init] capture endpoint failed to start:', e && e.message) }
    // Perf (2026-10-02): reloadAll + Meta GC moved AFTER registerIpc/extWatch — they used to run
    // before the IPC/bus wiring, blocking the window-ready path on synchronous GC work. No
    // behavior change: registerIpc is synchronous wiring, reloadAll's fingerprint gate
    // (scheduler.js) makes re-entry safe, and the bus fanout hooks are wired by the time the GC
    // commits run (strictly better peer propagation).
    // P2 2026-10-09: belt-and-braces (a residual reloadAll throw must not escalate to showErrorBox+exit). W67 F2 (2026-11-19): the watcher's mtime baseline was built at watchDbForExternalWrites() BEFORE this reloadAll — whose reminder-watermark write (db.setMeta, bypasses the command bus / no undo-barrier re-baseline) then read as EXTERNAL on the first poll on GC-nothing boots (spurious reloadAll + broadcastTodosChanged wiping the renderer undo stack + needless kickSyncRound) — so we re-baseline right after the boot reload (the same our-own-write hook lan-sync init uses).
    try { scheduler.reloadAll(dbApi()) } catch (e) { log.warn('[Init] scheduler.reloadAll failed at boot; reminders degraded until next rebuild:', e && e.message) }
    try { extWatch.resyncExternalWatch() } catch { /* watcher not started: nothing to re-baseline */ }
    // Meta GC: clean up orphan keys (residue after a repeat rule is deleted / project deadline & milestones become permanent orphans after a category is deleted)
    try {
      // P1 2026-09-19: getAll({deleted:null}) included recycle-bin rows, so a repeatId referenced
      // only by a deleted task kept its repeatRule: meta forever (never GC'd). Only LIVE rows keep
      // a rule alive — D22 (2026-10-02): ALL rows (tombstones included) are passed; computeMetaGc
      // keeps repeatRule keys live-only but treats restorable recycle-bin rows as live for the
      // per-TASK meta families (deleted:0 read wiped a binned row's estimate; restore never reseeds).
      const { computeMetaGc } = require('./handlers/shared')
      // D19-DOM1: tomatoRunAnnounce family rule inputs — the paired-device set (from the LAN sync
      let pairedDeviceIds, ownDeviceId
      try {
        const lanSync = require('./lan-sync-bootstrap')
        pairedDeviceIds = new Set(lanSync.loadPairedPeers().map(p => String((p && p.deviceId) || '')))
        ownDeviceId = lanSync.ensureIdentity().deviceId
      } catch { /* sync module/settings read unavailable: family rule inert */ }
      // W59 F2 (2026-11-16, P2): wire metaStamps so W7's 24h grace-period shield for replicated
      // sync-state meta families actually runs in production (it was dead code — the call site
      // omitted them, and computeMetaGc's `grace > 0 && opts.metaStamps` gate then skipped the
      // whole W7 filter, falling back to legacy local-activity GC that could delete a
      // peer-referenced rule/deadline/docs row and fan the deletion out). The meta table has no
      // age column, so stamps come from the sync_oplog ring's per-key pointer ts (the same
      // honest-stamp channel sync-apply's meta arms write) — one clamped aggregate read over at
      // W62 F2 (2026-11-17): the stamps now come from a SQL aggregate (syncOplogMetaStamps —
      // per-key MAX(ts) over the meta arm only) instead of materializing the whole ring; the
      // newest-wins fold and junk-row guards below stay as belt-and-suspenders so the W59 F2
      // stamp semantics are byte-identical. Keys the ring has already trimmed get no row → no
      // stamp → legacy per-key behavior inside computeMetaGc; if the read throws, metaStamps
      // stays null and the shared.js fail-closed backstop keeps sync families un-GC'd this round.
      let metaStamps = null
      try {
        metaStamps = new Map()
        for (const r of dbm.call('syncOplogMetaStamps') || []) {
          if (!r || r.entity !== 'meta') continue
          const k = String(r.entityId || ''); const ts = Number(r.ts)
          if (!k || !(ts > 0)) continue
          const prev = metaStamps.get(k)
          if (prev === undefined || ts > prev) metaStamps.set(k, ts)
        }
      } catch { metaStamps = null /* oplog unavailable: fail-closed skip protects sync families */ }
      // W62 F2: GC input snapshot (same reads as before — meta keys, categories, ALL rows) is
      // taken synchronously here, but the compute + commit loop is deferred to the first idle
      // tick so it no longer sits between reloadAll and window-ready as a second synchronous
      // full-table pass. Semantics safe: the inputs are snapshotted BEFORE the defer (the GC
      // decides on boot-time state, exactly as the synchronous version did), the bus fanout
      // hooks are wired by the time the callback runs, and the deferred commits land at most one
      // tick later — nothing reads the GC's effects during the synchronous boot tail.
      const gcMetaKeys = dbm.call('listMetaKeys')
      const gcCategories = dbm.call('getAllCategories')
      const gcRows = dbm.call('getAll', {})
      setImmediate(() => {
        try {
          for (const k of computeMetaGc(gcMetaKeys, gcCategories, gcRows, { pairedDeviceIds, ownDeviceId, metaStamps })) {
            require('./command-bus').commit('meta', 'delete', k, { preserveStamp: true }) // Phase-2: GC via the bus
          }
          // D6 P2 (2026-09-21): historical note — the GC loop used to run BEFORE registerIpc wired the
          // bus fanout hooks, so an explicit sync kick was needed. The GC now runs after the wiring;
          // the kick is retained as a belt-and-suspenders no-op while sync is lazy-not-initialized.
          try { require('./lan-sync-bootstrap').kickSyncRound('meta-gc') } catch { /* sync lazy-not-init */ }
        } catch (e) { log.warn('[MetaGC] skipped:', e && e.message) }
      })
    } catch (e) { log.warn('[MetaGC] skipped:', e && e.message) }
    // P3a LAN sync (lazy; never auto-enables — see lan-sync-bootstrap.js header)
    require('./lan-sync-bootstrap').initLanSync({
      db: dbm,
      getWindowSenders: () => BrowserWindow.getAllWindows().filter(w => !w.isDestroyed()).map(w => w.webContents),
      // P0-1 (2026-09-19 UX review): after applying inbound rows, LAN sync re-baselines the
      // external-write watcher — its own WAL writes must not surface as "CLI wrote" and fire a
      // second, undo-stack-wiping full reload on top of the targeted lan-sync-apply broadcast.
      resyncExternalWatch: () => extWatch.resyncExternalWatch(),
    })
    try { require('./relay-sync-bootstrap').initRelaySync() } catch (e) { log.warn('[RelaySync] init failed:', e && e.message) } // Sync v2 optional transport: lazy + default OFF, shares the sync-init boundary (relay-sync-bootstrap.js)
    // Auto-update: init the event bridge + delayed silent check (does not compete with startup; degrades automatically in non-update environments)
    updater.init(win)
    setTimeout(() => { updater.check().then(r => { if (r.active) log.info('[Updater]', r.status) }).catch(() => {}) }, 8000)
    // Periodic re-check for resident instances (4h): users who go long without restarting still get the new-version notice within the current session
    setInterval(() => { updater.check().catch(() => {}) }, 4 * 60 * 60 * 1000).unref?.()

    // Global shortcuts (shortcut settings stored in config.json)
    applyShortcuts(readConfig().shortcutKeySettings)

    // Round-3 stability (2026-09-26): surface a quarantined corrupt config.json to the user (notice-only)
    require('./quarantine-notice').showQuarantineNotice(win, log)

    // [H5 2026-10-25] plaintext-fallback session: surface the degradation once (see enc-migration-notice.js).
    require('./enc-migration-notice').showEncMigrationNotice(win, log)

    // Security lock arming moved to windows.js createMainWindow (W29 P2 2026-11-01): the old
    // once('did-finish-load') here covered only the FIRST window — a window destroyed and
    // recreated before its first load completed left the rebuilt window permanently unlocked.
    // createMainWindow now arms on every creation (fire-time guard keeps it from double-
    // triggering with the load-failure fallback in windows.js).
    log.info('[App] init done. userData=', app.getPath('userData'))
  }).catch(e => {
    // Uncaught exceptions inside the whenReady chain (createTray/registerIpc/applyShortcuts etc.): Electron by default only logs and does not exit,
    // leaving a zombie process with no window and no tray (from the user's view, "double-click does nothing"). Explicitly log + dialog + exit.
    log.error('[App] startup init failed:', e)
    try {
      dialog.showErrorBox('PickDone — ' + i18nM.mt('startupFailed'), String((e && e.stack) || e))
    } catch (_) { /* no dialog available */ }
    app.exit(1)
  })
}

function proxyDb () {
  const methods = { call: (...args) => dbm.call(...args), queryTodos: p => dbm.call('queryTodos', p) }
  // Proxy methods must stay on the returned facade. Spreading an empty
  // Proxy into {} dropped call/getMeta/setMeta on every actual cold start.
  return new Proxy(methods, { get (target, op) {
    if (Object.prototype.hasOwnProperty.call(target, op)) return target[op]
    if (typeof op !== 'string' || op === 'then') return undefined
    return p => dbm.call(op, p)
  } })
}

function dbApi () { return proxyDb() }

let quitting = false // re-entrancy guard for the will-quit flush window (see below)
let flushDone = false // flush window finished; second will-quit passes through so the native quit event (updater autoInstallOnAppQuit) fires
// D10 (2026-09-27): quit-chain guards (extracted to quit-guards.js for plain-node testability).
const { createHangFallback, createReentrancyGuard, shouldRunQuitFlush, shouldRunQuitConfirm } = require('./quit-guards')
// W79 F2: thread the SAME quit predicate into the float's destroy+reopen rebuild paths that
// securityLock/createWindowManager already receive, so a float crash/handshake failure right
// before quit commitment cannot schedule a fresh BrowserWindow into teardown.
tomatoFloat.setQuitProbe(() => quitting)
// D10 (2026-09-27): the 3s hang fallback is armed BEFORE the awaited flush steps (see flushNow) —
// the old code created it only after the sync stop / dbm.close() resolved, so a never-settling
// await left the windowless process hung forever with no timer.
const quitHangFallback = createHangFallback({
  timeoutMs: 3000,
  onExit: () => {
    // Hang fallback only: hard-exit after the bounded flush. Never install here;
    // installation requires a separate explicit click in the update UI.

    // Ordinary quit does not authorize installing a downloaded update.
    try { app.exit(0) } catch {}
  }
})
// D10 (2026-09-27): quitFromTray re-entrancy guard — a second tray-quit click while the confirm
// dialog is open used to open a second dialog and race quitByUser.
const quitFromTrayGuard = createReentrancyGuard()
// Flush-ack handshake (2026-09-11 P1): the old fixed 500ms window raced the renderer's fire-and-forget
// dbMirror invokes (.catch(()=>{})) — late writes were silently dropped after dbm.close(). before-quit
// broadcasts 'app-quitting-flush' with a token; the renderer acks via 'app-quitting-flush-ack' after its
// flush invokes are dispatched; will-quit holds the quit until every live window acked or ≤2s elapsed
// (bounded, so a hung renderer can never block quitting). The two-phase will-quit (flushDone passthrough
// for updater's autoInstallOnAppQuit) is unchanged.
const quitAckModule = require('./quit-ack')
const quitAck = quitAckModule.createQuitAckTracker()
// webContents -> latest 'destroyed'/'render-process-gone' abandon closure (WeakMap: dying senders GC freely)
const quitAckGone = new WeakMap()
app.on('before-quit', () => {
  // Second pass (the re-issued app.quit() below): the DB is already closed, re-broadcasting the flush
  // would only be a dead letter — renderer invokes would fail against a closed handle.
  // TQ-7 (2026-10-03): the singleton-winner-only quit-chain invariant is now enforced by ONE shared
  // predicate in BOTH chained quit phases. before-quit used to guard on flushDone alone while
  // will-quit consulted shouldRunQuitFlush({ranFullInit,...}) — the acting phase was the unguarded
  // one, so any side effect added here (announceIdleForQuit, shipQuitRound, flush broadcast, and
  // state.quitByUser itself) executed in a singleton-lock loser the will-quit guard explicitly
  // declares must not run the chain. Split-guard root removed: one predicate, both phases.
  if (!shouldRunQuitFlush({ ranFullInit, flushDone, quitting })) return
  state.quitByUser = true
  // Running-tomato announcement: flip this device's announce to idle BEFORE the sync node stops
  // (P1-7 2026-09-19 UX review: the old order ran stopSyncForQuit first, so the idle write's
  // kickSyncRound hit a dead node — the announce sat locally until the DB closed and peers showed
  // our countdown for up to the 5-minute round/TTL window as ghosts). The write is local meta and
  // synchronous (db.call); the kick ships it in a final best-effort round, and the peers' TTL rule
  // still covers a crash where the round never completes.
  try { require('./tomato-announce').announceIdleForQuit() } catch { /* announce never initialized */ }
  // R7-B P2: ship the idle announce with an IMMEDIATE round. stopSyncForQuit used to run here,
  // killing the node before the debounced kick fired, so the announce sat locally and peers
  // showed our countdown as ghosts for up to the TTL window. The node now stops inside the
  // will-quit flush window (flushNow), giving this round 500ms-2s of real runway.
  try { require('./lan-sync-bootstrap').shipQuitRound() } catch { /* sync never initialized */ }
  // Stop the LAN sync node (round timers + TCP server + retry timers) BEFORE the quit-flush window
  // closes the DB. Fire-and-forget: stopSync kicks the async server close off immediately and the
  // bootstrap's settings persists run synchronously via db.call, so nothing of sync's outlives
  // the will-quit DB close (2026-09-18 P2 lifecycle fix).
  const liveWindows = []
  // P2 2026-09-12: Date.now() tokens collide within the same millisecond — a stale ack from a previous
  // round could then satisfy (token !== prevToken no longer holds) and cut the flush window short.
  // quit-ack now guarantees strictly increasing tokens across rounds.
  const roundToken = quitAck.nextToken()
  for (const w of BrowserWindow.getAllWindows()) {
    try {
      if (w && !w.isDestroyed()) {
        w.webContents.send('app-quitting-flush', { token: roundToken })
        liveWindows.push(w.webContents.id)
        // P2 2026-09-12: a window destroyed between this send and its ack can never ack, so the flush window previously waited out the full 2s cap every time a window died mid-handshake.
        // When the webContents is destroyed (window closed) or its renderer process is gone (crash — it can never ack either), abandon the sender so allAcked() can go true early. Idempotent via the tracker's abandoned set; acks from still-live windows are unaffected.
        const senderId = w.webContents.id
        // P3 2026-09-12: before-quit can fire more than once (aborted round → re-issued quit), and
        // blind once() attaches then accumulated one dead closure pair per round on long-lived
        // webContents. Keep the latest onGone per webContents in a WeakMap and remove it before
        // re-attaching, so each sender holds at most one live pair.
        const prev = quitAckGone.get(w.webContents)
        if (prev) {
          w.webContents.removeListener('destroyed', prev)
          w.webContents.removeListener('render-process-gone', prev)
        }
        const onGone = () => { try { quitAck.abandon(senderId) } catch { /* dying process */ } }
        quitAckGone.set(w.webContents, onGone)
        w.webContents.once('destroyed', onGone)
        w.webContents.once('render-process-gone', onGone)
      }
    } catch {}
  }
  // Pass the exact expected-sender set: an ack from a sender we never sent to can never satisfy
  // allAcked() (quit-ack P2 2026-09-19).
  quitAck.beginRound(liveWindows, roundToken)
})
// P3 (2026-10-09): Windows shutdown/logoff fires Electron's `session-end` and kills the process WITHOUT running the before-quit/will-quit chain (preventDefault is not honored),
// so the scheduler's reminder-dedupe watermark (flushFiredNow, 60s debounce) was silently lost on every plain OS shutdown. Sync best-effort ONLY (session-end cannot do async work reliably);
// the renderer's debounced dbMirror writes (≤2s) live in renderer memory with no sync channel, so they CANNOT be flushed from main — main persists only its own state; the rest is a known limit.
// W79 F2 honest-skip ledger: session-end CANNOT do async work, so the will-quit flush steps are skipped here BY DESIGN, each with its own backstop —
//   1) dbm.close() / WAL checkpoint: skipped; a lost checkpoint is the same hard-kill class as a power cut (SQLite replays the WAL on next boot, no torn state).
//   2) LAN/relay sync stop (stopSyncForQuit / relay stopForQuit): skipped; their async settle-point persists never run, but peer watermarks/TTL and the next round reconcile the missed round.
//   3) tomatoSession.clear(): skipped; startup reconciliation books-or-voids the durable running-session row on the next boot (a phase that survives only because a crash skipped the clear is exactly what reconciliation exists for).
app.on('session-end', () => { try { scheduler.flushFiredNow() } catch { /* scheduler not initialized / flush failed — best-effort */ } })
app.on('window-all-closed', e => { /* stay resident in the tray, do not quit */ })
app.on('will-quit', (event) => {
  /* P0 quit-flush race (2026-09-09): before-quit only fire-and-forgets 'app-quitting-flush' while the
     old will-quit closed the DB immediately — renderer invokes still inside the dbMirror 2s debounce
     (pending edits / pomodoro ledger) arrived after dbm.close() and were silently dropped. Fix: the
     first will-quit preventDefaults and holds the quit open for a bounded flush window; when done it
     flushes scheduler state and closes the DB, then re-issues app.quit() with flushDone=true so the
     second will-quit is NOT prevented — the native `quit` event must fire because electron-updater's
     autoInstallOnAppQuit installs on quit, and app.exit() would skip it entirely (2026-09-09 review);
     app.exit(0) below is only a hang fallback if the re-issued quit is somehow swallowed again.
     2026-09-11 P1: no longer a fixed 500ms — we wait for the renderer's flush ack ('app-quitting-flush-ack',
     sent after its flush invokes are dispatched) from every live window, capped at 2s so a hung renderer
     cannot block quitting; 500ms remains the floor (the renderer needs a beat to dispatch the writes).
     Verification path: tray → quit / window-X → quit both run before-quit → will-quit(preventDefault) → flush window → flush+close → app.quit() → will-quit(passthrough) → quit; exit exactly once, no lingering tray icon. */
  if (flushDone) return // passthrough: let the native quit (and updater install) proceed
  // D10 (2026-09-27): a second-instance (singleton-lock loser) has no DB, no windows, nothing to
  // flush — pass the quit straight through instead of running the full preventDefault + quitAck +
  // 500ms-floor chain against a null db handle. (Pure decision unit-tested in quit-guards tests.)
  if (!shouldRunQuitFlush({ ranFullInit, flushDone, quitting })) return
  if (quitting) { event.preventDefault(); return }
  quitting = true
  extWatchGate.arm() // C11: disarm the external-write poll BEFORE the flush window opens
  event.preventDefault()
  const FLUSH_FLOOR_MS = 500
  const flushNow = async () => {
    // D10 (2026-09-27): arm the 3s hang fallback BEFORE any await — the old code registered it only
    // after the sync stop / dbm.close() resolved, so a never-settling await hung the process with
    // no exit timer at all.
    quitHangFallback.arm()
    try { extWatch.stopForQuit() } catch {} // release the fs.watchFile poll timers before closing
    try { shortcuts.unregisterAll() } catch {}
    try { require('./win-bind').disposeForQuit() } catch {} // T7: kill the resident PS window-probe child
    // Persist the reminder dedup ledger synchronously (quitting inside the 60s debounce window → reminders resent after restart) + close the db handle (avoids losing one checkpoint and late handle release on Windows)
    try { scheduler.flushFiredNow() } catch {}
    // R7-B P2: the sync node stops here — after the flush window, before the DB handle closes.
    // Round-3 stability (2026-09-26): AWAIT the stop — the settle-point persists (security ring +
    // peer watermarks) run via db.call and must beat dbm.close(); fire-and-forget lost the
    // in-flight round's watermark confirmations.
    try { await require('./lan-sync-bootstrap').stopSyncForQuit() } catch { /* sync never initialized */ }  try { await require('./relay-sync-bootstrap').stopForQuit() } catch { /* relay never initialized */ } // relay: halt poller + let an in-flight round's persist beat dbm.close()
    // TQ-1 (2026-10-03): the quit is now committed (confirm resolved / will-quit teardown) — clear
    // the durable running-session row before the DB closes, so the next boot does not reconcile a
    // phase the user explicitly ended. A phase that survives only because a crash skipped this
    // line is exactly what startup reconciliation books-or-voids.
    try { if (tomatoSession) tomatoSession.clear() } catch { /* best-effort */ }
    try { if (dbm && dbm.close) dbm.close() } catch {}
    flushDone = true
    app.quit()
    // D10 (2026-09-27): the hang fallback armed at flushNow entry STAYS armed through the re-issued
    // quit — it is exactly the old 3s "quit was swallowed again" backstop, now guaranteed to exist
    // even when an awaited flush step never settles (the bug this fix closes).
  }
  // All acks already in (or no live window to wait for): keep the old fast path
  const allAcked = () => quitAck.allAcked()
  if (allAcked()) { setTimeout(flushNow, FLUSH_FLOOR_MS); return }
  // P2 (dw wave5 2026-09-24): the 50ms poll loop was a hand-rolled copy of the same round logic
  // updater.js carried (with a drifted cap); it moved into quit-ack.awaitFlushAcks — the shared
  // bounded wait. Broadcast+abandon wiring stays in before-quit above; lifecycle teardown stays
  // in flushNow. Cap unified on quit-ack.FLUSH_ACK_CAP_MS (2000ms).
  quitAckModule.awaitFlushAcks({ tracker: quitAck, flushMain: () => { if (!flushDone) flushNow() } })
})

/* ================= Full IPC registration (channel names aligned with the project baseline) =================
   Handlers are split by domain into handlers/*.js modules, each exporting (ctx) => ({ channel: fn });
   this file stays the assembly point: ctx injection + Object.assign merge + the unified error-wrap loop. */
function registerIpc () {
  // App-side audit trail (src/main/audit.js) resolves its JSONL path lazily; wire it to the real userData so app.setPath('userData', TODO_USER_DATA_DIR) test isolation is honored
  appAudit.setDirResolver(() => app.getPath('userData'))

  // Shared context injected into every handler domain (argument injection only — handler modules never require index.js)
  const hctx = {
    app, readConfig, writeConfig, i18n: i18nM, log,
    dbm, dbApi, scheduler,
    // TQ-1: durable running-session tracker (created lazily here; the startup reconcile above
    // may have created it first — share the one instance).
    get tomatoSession () {
      if (!tomatoSession) {
        tomatoSession = require('./tomato-session').createTomatoSession({ call: (op, p) => dbm.call(op, p), log })
      }
      return tomatoSession
    },
    getMainWindow, showMainOrLock,
    isLocked, isLockWindow, lockAppNow, unlockAppNow, verifyLockPassword, allowWithinRate,
    isSafeExternal, attachDir,
    resyncDbWatch: () => extWatch.currentResyncDbWatch(), getDbCall: () => (op, p) => dbm.call(op, p),
    notifySyncChange: op => { try { require('./lan-sync-bootstrap').kickSyncRound('local-write:' + op) } catch { /* sync lazy-not-init */ }  try { require('./relay-sync-bootstrap').kickRelayRound('local-write:' + op) } catch { /* relay lazy-not-init */ } },
    broadcastTomatoRecordsChanged, broadcastTodosChanged, broadcastWhiteNoiseUpdated,
    rebuildTrayMenu, getTray: trayCluster.getTray, updateTomatoTray,
    applyShortcuts
    // NOTE: no `getState` here — none of the 9 handler modules read app state
    // (verified 2026-09-12); windowManager keeps its own getState for tray-close
    // behavior. Re-add only with a concrete handler consumer.
  }

  // W71 F2 (P3): the Object.assign bulk merge silently made duplicate channel keys LAST-WINS —
  // a handler module re-exporting an existing channel shadowed the earlier one with no trace,
  // bypassing ipcMain.handle's duplicate-registration throw entirely. Merge incrementally and
  // assert uniqueness instead: a collision is a programming error and fails LOUD at boot.
  const handlerModules = [
    () => require('./handlers/todo')(hctx),
    () => require('./handlers/settings')(hctx),
    () => require('./handlers/security')(hctx),
    () => require('./handlers/backup')(hctx),
    () => require('./handlers/attachments')(hctx),
    () => require('./handlers/csv-import')(hctx),
    () => require('./handlers/tomato')(hctx),
    () => require('./handlers/system')(hctx),
    () => require('./win-bind')(hctx), // T7: five dedicated win-bind:* channels (win-bind/index.js)
    () => require('./cross-platform/bridge-ipc').bridgeIpcHandlers(hctx) // Lane A: crossplatform:* settings channels
  ]
  const handlers = {}
  for (const build of handlerModules) {
    const mod = build()
    for (const ch of Object.keys(mod)) {
      if (Object.prototype.hasOwnProperty.call(handlers, ch)) {
        throw new Error('[IPC] duplicate IPC channel registration: "' + ch + '" is already registered — fix the colliding handler module instead of silently shadowing it')
      }
      handlers[ch] = mod[ch]
    }
  }
  // Flush-ack handshake receiver (see will-quit): renderer sends this after dispatching its debounced
  // flush writes on app-quitting-flush. fire-and-forget (ipcMain.on, not handle) — the main process is
  // on its way out and must not throw back into a dying renderer.
  ipcMain.on('app-quitting-flush-ack', (e, payload) => {
    try {
      // Stale token acks (from a previous quit attempt that was aborted) must not satisfy this round
      if (payload && e && e.sender && quitAck.ack(payload.token, e.sender.id)) {
        log.info('[Quit] flush ack received', quitAck.progress())
        return
      }
      // P2 2026-09-19: an ack whose token belongs to the updater's EARLY flush round
      // (flushOnceOnReady) is stale for the quit round but must still reach that round's tracker,
      // or its allAcked() can never go true and the early flush always waits out its cap.
      try { updater.forwardFlushAck(payload && payload.token, e && e.sender && e.sender.id) } catch { /* best-effort */ }
    } catch { /* dying process — best effort */ }
  })
  // Unified error logging: handler throws are rethrown as-is (the renderer's invoke still rejects) while the main process leaves a trace —
  // previously, handlers throwing silently left no trace in main-process logs, making cross-window issues impossible to diagnose
  for (const [ch, fn] of Object.entries(handlers)) {
    ipcMain.handle(ch, async (e, ...args) => {
      try { return await fn(e, ...args) } catch (err) { log.error(`[IPC] ${ch}`, err); throw err }
    })
  }
}

module.exports = { getMainWindow }
