/* Round-3 stability (2026-09-26, finding-6): the second-instance handler used to call
 * showMainOrLock() unconditionally. When the event arrived before app.whenReady() resolved
 * (cold start with a slow dbRecovery/dbm.init chain), showMainOrLock() fell through to
 * createMainWindow() -> new BrowserWindow, which Electron hard-throws before app ready —
 * the exception escaped the listener and surfaced as a crash dialog on a plain double launch.
 *
 * Extracted here so the gate is unit-testable under plain node (index.js cannot be require()d
 * without executing the app bootstrap). Behavior when ready is unchanged: show synchronously.
 */
function wireSecondInstance (app, show, isQuitting = null, log = null) {
  app.on('second-instance', (event, argv) => {
    // d-wave fix (2026-10-14): during the quit-flush window (quitting=true, flush in progress /
    // DB already closed) showMainOrLock() would createMainWindow() against a shut-down DB,
    // resurrecting a broken window. Once quitting started, a second-instance nudge must be
    // ignored — the app is going down.
    if (typeof isQuitting === 'function' && isQuitting()) return
    // W46 fix 5 (P3, data-path only): the argv of the second instance used to be discarded
    // outright. It is now captured and logged (when a logger was wired) so a deep-link /
    // file-association payload leaves a trace — no deep-link handling is implemented here,
    // this is the observability anchor future work can build on.
    try { if (log && Array.isArray(argv) && argv.length) log.info('[Gate] second-instance argv:', argv.join(' ')) } catch { /* logging is best-effort */ }
    if (app.isReady()) { show(); return }
    // Not ready yet: defer until the ready chain finished, so show() can never reach
    // new BrowserWindow before app ready.
    // W46 fix 1 (P2): the deferred callback used to call show() unconditionally. If the main
    // instance's whenReady chain FAILED right after (db init error -> showErrorBox + quit,
    // quitting=true, windows torn down), the still-pending then() resurrected the dismantled
    // window — exactly the shape the :12-15 guard exists to prevent. Re-check isQuitting at
    // resolution time.
    app.whenReady().then(() => {
      if (typeof isQuitting === 'function' && isQuitting()) return
      show()
    }).catch(() => {})
  })
}

module.exports = { wireSecondInstance }
