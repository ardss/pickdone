'use strict'

/* W79 F2: quit-guarded destroy+delayed-reopen tail shared by tomato-float's two rebuild paths
 * (handshake failure + render-process-gone). Both paths used to schedule reopen() with NO quit
 * guard (security-lock and the main window have them; the float was missed) — a crash or
 * handshake failure right before quit commitment put a fresh BrowserWindow mid-teardown (against
 * a closing DB), and reopen() cleared dockedToTray / the user-closed marker (trampling persisted
 * UI state). The quit state is checked at ARM time and again when the timer FIRES (a quit can be
 * confirmed inside the delay; same fire-time guard precedent as security-lock.js and the windows.js
 * W79 crash-reload timer). index.js threads the SAME `() => quitting` predicate it already passes
 * to securityLock/createWindowManager via setQuitProbe — no reverse require of index.js.
 * Extracted from tomato-float.js (size-gate split along a real responsibility boundary) and kept
 * factory-shaped so plain-node tests can inject the window accessors, reopen and timers. */

const REOPEN_DELAY_MS = 500

function createFloatReopenGuard ({ getWindow = () => null, reopen = () => {}, log = null, delayMs = REOPEN_DELAY_MS, setTimeout: setT = setTimeout } = {}) {
  let quitProbe = null
  function quitInFlight () { try { return !!(quitProbe && quitProbe()) } catch { return false } }
  return {
    setQuitProbe (fn) { quitProbe = typeof fn === 'function' ? fn : null },
    /** Destroy the (half-dead) float window, then reopen after the delay unless a quit is in
     *  flight at arm time or has been confirmed by fire time. */
    destroyAndScheduleReopen (reason, delay = delayMs) {
      try { const w = getWindow(); if (w && !w.isDestroyed()) w.destroy() } catch (e) { /* already gone */ }
      if (quitInFlight()) { if (log) log.warn('[TomatoFloat] ' + reason + ' — quit in flight at rebuild arm time, float stays down'); return }
      setT(() => {
        if (quitInFlight()) { if (log) log.warn('[TomatoFloat] ' + reason + ' — quit confirmed during the rebuild delay, dropping reopen'); return }
        try { reopen() } catch (e) { if (log) log.warn('[TomatoFloat] rebuild failed (' + reason + ')', e) }
      }, delay)
    },
  }
}

module.exports = { createFloatReopenGuard, REOPEN_DELAY_MS }
