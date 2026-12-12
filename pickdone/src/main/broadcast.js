/* Broadcast helpers (moved verbatim out of index.js 2026-10-30): fan a DB-change reason out to
   every live window. Pure dependency injection — the only electron object needed is
   BrowserWindow.getAllWindows(). index.js constructs the factory once at module top (after the
   electron require, before any consumer) and injects the same three functions into extWatch,
   the dbm ledger hook and the IPC handler context exactly as before.
   W45-F2 (P4): all three functions share ONE liveness gate — window not destroyed AND its
   webContents present and not destroyed (a window whose webContents already died could blow
   past the old isDestroyed-only check in two of the three; broadcastWhiteNoiseUpdated and
   win-bind's defaultBroadcast already carried the double gate). */
function createBroadcasts ({ BrowserWindow }) {
  function alive (w) {
    return !!w && !w.isDestroyed() && w.webContents && !w.webContents.isDestroyed()
  }
  function broadcastTomatoRecordsChanged (reason, excludeWebContents) {
    for (const w of BrowserWindow.getAllWindows()) {
      try {
        if (!alive(w)) continue
        if (excludeWebContents && w.webContents === excludeWebContents) continue
        w.webContents.send('tomato-records-changed', { reason, at: Date.now() })
      } catch {}
    }
  }
  function broadcastTodosChanged (reason, excludeWebContents) {
    for (const w of BrowserWindow.getAllWindows()) {
      try {
        if (!alive(w)) continue
        if (excludeWebContents && w.webContents === excludeWebContents) continue
        w.webContents.send('todos-changed', { reason, at: Date.now() })
      } catch {}
    }
  }
  function broadcastHabitsChanged (payload, excludeWebContents) {
    for (const w of BrowserWindow.getAllWindows()) {
      try {
        if (!alive(w)) continue
        if (excludeWebContents && w.webContents === excludeWebContents) continue
        w.webContents.send('external-habits-changed', payload)
      } catch {}
    }
  }
  function broadcastWhiteNoiseUpdated () {
    for (const w of BrowserWindow.getAllWindows()) {
      try { if (alive(w)) w.webContents.send('white-noise-updated') } catch {}
    }
  }
  return { broadcastTomatoRecordsChanged, broadcastTodosChanged, broadcastHabitsChanged, broadcastWhiteNoiseUpdated }
}

module.exports = { createBroadcasts }
