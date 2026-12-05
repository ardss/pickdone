/* Sync IPC op registry (P3a LAN sync, 2026-09-16).
 * db.js's OPS table carries five thin delegates (syncGetSettings/syncSetEnabled/syncGetStatus/
 * syncGetPairingCode/syncSetName) that dispatch here, so the cli/check-ipc-op-coverage gate sees
 * them in db.js OPS while the heavy implementation lives in lan-sync-bootstrap.js (keeps db.js
 * under its size ratchet and keeps Electron-free requireability for the CLI).
 * Lifecycle: handlers are registered by initLanSync() after db init; before that every dispatch
 * throws — sync is off by default and the renderer only reaches these ops from the settings UI.
 */
const handlers = Object.create(null)
/* P1 fix (2026-09-25): handlers split into a STATIC layer (registered at module load, survives
 * reset) and a DYNAMIC layer (registered by initLanSync, cleared by reset). Previously reset()
 * wiped the statically-registered getMetaMany too and nothing ever re-registered it, so after a
 * db re-init db.call('getMetaMany') threw 'sync op unavailable' forever. reset() now clears only
 * the dynamic layer. */
const dynamicHandlers = Object.create(null)

/* CONTRACT (2026-09-20, F-UI consumes): batch meta read `getMetaMany(keys: string[])` →
 * [{key, value|null}] with the output ALIGNED 1:1 to the input key order. Read-only, available
 * from ANY renderer window (whitelisted in handlers/todo.js, not main-window-only). Implemented
 * here (not in db.js) for the size ratchet — same split as the sync op siblings — and registered
 * STATICALLY (not via initLanSync) so it works before/independent of LAN sync init. */
/* W67 F2 (2026-11-19): ingress cap on the renderer-supplied key array — repo doctrine caps every
 * other renderer batch (commands:commit ≤1000 C6, log:write ≤200, backup 64MB), but this list was
 * unbounded: a compromised/buggy renderer could hand over an arbitrarily large array and tie up
 * the main process with that many getMeta dispatches. Legit consumers (renderer meta mirrors)
 * read well under a few hundred keys. Rejected with a coded error mirroring the C6 style
 * (err.code = 'TOO_LARGE') BEFORE any key resolves. */
const GET_META_MANY_MAX = 500
handlers.getMetaMany = (keys) => {
  const list = Array.isArray(keys) ? keys : (keys && Array.isArray(keys.keys) ? keys.keys : null)
  if (!list) throw new Error('[db-sync-ops] getMetaMany: keys must be an array of strings')
  if (list.length > GET_META_MANY_MAX) {
    const err = new Error('getMetaMany batch too large: ' + list.length + ' > ' + GET_META_MANY_MAX)
    err.code = 'TOO_LARGE'
    throw err
  }
  const dbm = require('./db')
  return list.map(k => {
    const key = String(k)
    let value = null
    try { value = dbm.call('getMeta', key) } catch { /* closed/uninitialized DB: aligned null keeps the contract shape */ }
    return { key, value: value == null ? null : String(value) }
  })
}

/* Relay sync lifecycle ops (2026-10-10, src/main/relay-sync-adapter.js via
 * relay-sync-bootstrap.initRelaySync): registered DYNAMICALLY at init; these STATIC
 * redirectors exist so db-sync-ops.dispatch stays the single op surface for main/CLI
 * callers (db.js carries no relay delegates this slice — its size ratchet is full, and
 * the renderer whitelist rows come with the Device Center UI follow-up). dispatch()
 * checks `handlers` first, so these MUST redirect to the dynamic layer, never shadow it:
 * before initRelaySync every dispatch throws — relay is OFF by default, same contract as
 * the LAN sync ops above. */
for (const op of ['relayGetSettings', 'relaySetEnabled', 'relayGetStatus', 'relaySyncNow', 'relayForget']) {
  handlers[op] = p => {
    const fn = dynamicHandlers[op]
    if (!fn) throw new Error('[db-sync-ops] relay op unavailable (relay sync not initialized): ' + op)
    return fn(p)
  }
}

module.exports = {
  /** Register/override the sync op handlers (called once from lan-sync-bootstrap.initLanSync). */
  register (map) { Object.assign(dynamicHandlers, map) },

  /** Drop the DYNAMIC handlers only (tests / db re-init) — static ops like getMetaMany stay. */
  reset () { for (const k of Object.keys(dynamicHandlers)) delete dynamicHandlers[k] },

  /** Called by the db.js OPS delegates. */
  dispatch (op, params) {
    const fn = handlers[op] || dynamicHandlers[op]
    if (!fn) throw new Error('[db-sync-ops] sync op unavailable (LAN sync not initialized): ' + op)
    return fn(params)
  }
}
