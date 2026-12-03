'use strict'
/**
 * Relay sync bootstrap (Sync v2, 2026-10-10) — the app-side wiring for the OPTIONAL
 * HTTPS relay transport. Extracted from index.js doctrine: index.js keeps one thin
 * require+call after db init; everything else lives here.
 *
 * Responsibilities:
 *   - Build the dependency-injected adapter (relay-sync-adapter.js) from real app surfaces:
 *     settings door (db.js relaySettingGet/Put — machine-local, never oplog-captured),
 *     device identity (LAN sync's sync.deviceId when initialized), revision store bridge
 *     (db-revisions exportToStore), electron-log.
 *   - Register db-sync-ops handlers (relayGetSettings/relaySetEnabled/relayGetStatus/
 *     relaySyncNow/relayForget + relayConfigure, 2026-12-03) so db.call reaches them; the
 *     db.js OPS delegates are the gate-visible surface. NOT renderer-whitelisted on the
 *     todo-db:call channel: the desktop UI reaches these ops through the dedicated
 *     main-window-gated syncRelay:* IPC channels (sync/relay-ipc.js), main/CLI stay on
 *     the dispatch surface.
 *   - Lifecycle: lazy like LAN sync — never auto-enables; if the flag was left on by a
 *     previous session, resume polling (adapter.start) without throwing at boot.
 *
 * Production gates (see adapter header): loopback-only until TLS + enrollment + key-pairing
 * service exist; TODO_RELAY_ALLOW_REMOTE=1 is the explicit unlock for pre-gate testing.
 */

const { randomUUID } = require('node:crypto')
const { pathToFileURL } = require('node:url')
const path = require('node:path')
const log = require('electron-log')
require('../log-isolation') // test isolation: redirect electron-log file transport into TODO_DB_DIR/TODO_USER_DATA_DIR

const { createRelayAdapter } = require('./relay-adapter')

let st = null // { adapter }

/* ---------- injected deps (real app surfaces) ---------- */

/**
 * Machine-local state door, META-backed: the relay adapter's config/secrets (bearer
 * deviceSecret, E2E root key, durable ACK cursor) persist under the 'sync.relay.*' META
 * namespace — the same class as LAN sync's 'sync.pushCursor' bookkeeping. The 'sync.'
 * prefix is machine-local per shared/machine-local-keys.mjs (egress hydration + ingress
 * apply both skip it), so nothing here ever reaches a peer; the local oplog rows are the
 * same trusted posture as LAN sync's pairingSecret. Writes go through the command bus
 * ('meta'/'put' → setMeta) — the single sanctioned write door (check-command-bus), never
 * raw db.call write literals.
 */
const KEY_PREFIX = 'sync.relay.'
// Secret subkeys are encrypted at rest through the SAME OS-keyring door as every other
// main-process secret (capture-endpoint: 'enc1:'-prefixed safeStorage blob, plaintext
// fallback when no usable keyring — unit tests, Linux without a keyring). decryptSecretValue
// passes legacy plaintext rows through unchanged, so pre-encryption persists keep working.
const SECRET_SUBKEYS = new Set(['rootKey', 'enrollment', 'deviceSecret'])
const resolveSecretBox = () => require('../capture-endpoint').resolveSafeStorage()
const settingsGet = key => {
  const dbm = require('../db')
  const v = dbm.call('getMeta', KEY_PREFIX + key)
  if (v == null) return null
  const raw = String(v)
  if (!SECRET_SUBKEYS.has(key)) return raw
  return require('../capture-endpoint').decryptSecretValue(raw, resolveSecretBox())
}
const settingsPut = (key, value) => {
  let stored = String(value)
  if (SECRET_SUBKEYS.has(key)) stored = require('../capture-endpoint').encryptSecretValue(stored, resolveSecretBox())
  require('../command-bus').commit('meta', 'put', [KEY_PREFIX + key, stored])
}
// Real-delete door (W51 F2): forget() must leave get(k) === null — no '' residue in the LWW
// fan-out surface. Same bus verb the CLI slot cleanup uses (machine-local, preserveStamp).
const settingsDel = key => {
  require('../command-bus').commit('meta', 'delete', KEY_PREFIX + key, { preserveStamp: true })
}

/** Device identity: ONE stable nodeId shared with LAN sync when it is initialized (its
 *  ensureIdentity also stamps the db write author). W48 F2 (P4) fallback: the v2 revision
 *  recorder (db-revisions.cjs loadClock) authors with settings_rows 'sync.deviceId' — the
 *  old self-managed 'sync.relay.nodeId' META key made the two resolvers DIVERGE, so the
 *  relay judged its own locally-authored frames foreign (ownFrame=false) and pinned its
 *  cursor on them forever. Both resolvers now share ONE source: settings_rows
 *  'sync.deviceId', created on first use by whichever resolver runs first. The legacy
 *  META key stays only as a last-resort fallback for a closed/uninitialized db handle. */
function resolveNodeId () {
  try {
    const { ensureIdentity } = require('../lan-sync-bootstrap')
    const id = ensureIdentity()
    if (id && id.deviceId) return id.deviceId
  } catch { /* lan-sync lazy-not-initialized: fall through to the shared settings_rows id */ }
  try {
    // W78: this file lives in src/main/sync/, so the db module is '../db' — the old './db'
    // path never resolved and silently dropped every lookup into the legacy META fallback.
    const dbm = require('../db')
    const row = dbm.call('settingsRowsAll', {}).find(r => r.key === 'sync.deviceId' && !r.deleted)
    if (row && row.value) return String(row.value)
    const id = randomUUID()
    // Single-writer door (check-command-bus): settings rows commit through the command bus,
    // never a raw db.call write.
    require('../command-bus').commit('setting', 'put', { key: 'sync.deviceId', value: id })
    log.info('[RelaySync] fallback device identity created in settings_rows:', id)
    return id
  } catch { /* db closed/not initialized: legacy self-managed id */ }
  let id = settingsGet('nodeId')
  if (!id) {
    id = randomUUID()
    settingsPut('nodeId', id)
    log.info('[RelaySync] fallback device identity created:', id)
  }
  // W78 write-through: a META-only identity is a SECOND identity nothing reconciles — the
  // next clean boot (loadClock / ensureIdentity) would adopt a different settings_rows id
  // and the relay would judge its own frames foreign again. Best-effort push the id through
  // the same single-writer command-bus door so settings_rows adopts it; the closed-db
  // failure path stays intact (the try just falls through and returns the legacy id).
  try {
    require('../command-bus').commit('setting', 'put', { key: 'sync.deviceId', value: id })
    log.info('[RelaySync] fallback device identity written through to settings_rows:', id)
  } catch { /* db still closed/uninitialized: keep the legacy META id for this process */ }
  return id
}

/** Revision store bridge: the app DB's recorded v2 revision DAG → a sync-core store.
 *  Full re-export per round (correct, reuses the recorder's only public bridge); an
 *  incremental feed is the engine worktree's follow-up (documented slice gap). */
async function loadStore () {
  const merge = await import(pathToFileURL(path.join(__dirname, '..', '..', '..', 'shared', 'sync-core', 'causality', 'merge.mjs')).href)
  const dbMod = require('../db')
  const rev = dbMod.revisions || dbMod.__revisionsForTests
  return rev.exportToStore(merge.createRevisionStore, merge.applyEnvelope)
}

/** Pull-side materialization bridge (relay-sync-apply.js): received envelopes → local
 *  DAG + business todos, BEFORE the adapter commits its durable cursor. Throwing fails
 *  the round so the cursor replays — never ack what did not land (spec §18). */
function applyPulled (received, store, nodeId) {
  return require('./relay-apply').applyPulledEnvelopes(received, store, nodeId)
}

/* ---------- IPC op handlers (registered into db.OPS via db-sync-ops) ---------- */

function registerOps (adapter) {
  const { ACCOUNT_RE, isCleartextSafeBaseUrl } = require('./relay-adapter')
  require('../db-sync-ops').register({
    relayGetSettings: () => adapter.status(),
    relayGetStatus: () => adapter.status(),
    // 2026-12-03 (desktop settings surface): persist {endpoint, account, token} WITHOUT
    // enabling — the "Save" half of the settings form, so "Turn on" can run later from the
    // stored configuration alone. Validation mirrors adapter.enable's input rules (fail
    // BEFORE any write); the remote/loopback production gate stays in enable(), because
    // whether an endpoint is usable depends on the env unlock at the moment of enabling.
    relayConfigure: p => {
      const endpoint = String((p && p.endpoint) || '').trim().replace(/\/+$/, '')
      const account = String((p && p.account) || '').trim()
      const token = p && p.token != null ? String(p.token).trim() : ''
      if (!ACCOUNT_RE.test(account)) throw new Error('relayConfigure: account must match ' + ACCOUNT_RE.source)
      let u
      try { u = new URL(endpoint) } catch { throw new Error('relayConfigure: endpoint must be an absolute URL') }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('relayConfigure: endpoint must be http(s)')
      if (u.username || u.password || u.search || u.hash) throw new Error('relayConfigure: endpoint must be a bare origin (no credentials/query/hash)')
      // Cleartext rule enforced in the main process too (the renderer helper is not a boundary):
      // a public http endpoint would carry the device bearer secret over the open web.
      if (!isCleartextSafeBaseUrl(endpoint)) throw new Error('relayConfigure: cleartext http is only allowed to loopback or private LAN relays — public relays must use https')
      if (token.length > 512) throw new Error('relayConfigure: token too long (max 512)')
      // Rebind guard (same doctrine as adapter.enable's identity-residue check): switching
      // account/endpoint while a device credential or ACK cursor exists would carry the old
      // bearer secret + cursor onto the new relay — demand an explicit forget first.
      const prevAccount = settingsGet('account')
      const prevEndpoint = settingsGet('baseUrl')
      let prevCursor = 0
      try { prevCursor = Number((JSON.parse(settingsGet('state') || 'null') || {}).cursor) || 0 } catch { /* unreadable residue counts via the other keys */ }
      const identityResidue = !!(settingsGet('deviceSecret') || prevCursor > 0)
      if (identityResidue && (prevAccount || prevEndpoint) && (prevAccount !== account || prevEndpoint !== endpoint)) {
        throw new Error('relayConfigure: an existing relay registration belongs to another account/endpoint — forget it before rebinding')
      }
      settingsPut('account', account)
      settingsPut('baseUrl', endpoint)
      if (token) settingsPut('enrollment', token)
      return adapter.status()
    },
    relaySetEnabled: async p => {
      if (p && p.enabled) {
        // F4 #8 (2026-10-21): adapter.enable() VALIDATES first and fails BEFORE any settings
        // write, so a rejected enable can no longer leave the revisionsFlag flipped + a
        // full-table backfill behind as side effects of an op the UI reported as failed.
        // deferStart runs validation + config persist ONLY — the flag flip and the v1 backfill
        // must still land BEFORE the first round (a head-less pull before the backfill is the
        // untracked-local-loss hazard syncv2-untracked-local-backfill pins), they just must not
        // run for an enable that never validated.
        // 2026-12-03: the settings UI enables from the SAVED configuration (relayConfigure) —
        // absent fields fall back to the persisted values; the adapter's own validation still
        // runs on whatever resolves, so a torn/absent config is rejected, never guessed.
        const saved = k => { const v = settingsGet(k); return v == null || v === '' ? undefined : v }
        const r = await adapter.enable({
          account: (p.account != null && p.account !== '') ? p.account : saved('account'),
          baseUrl: (p.baseUrl != null && p.baseUrl !== '') ? p.baseUrl : saved('baseUrl'),
          rootKey: p.rootKey,
          enrollment: (p.enrollment != null && p.enrollment !== '') ? p.enrollment : saved('enrollment'),
        }, { deferStart: true })
        // the relay transport's payload IS the v2 revision DAG — with the recorder flag off
        // there is nothing to push. Flip it on here (machine-local op, revisionsFlag doctrine);
        // disable() leaves it on deliberately: recording without a transport is inert, and
        // keeping history makes a re-enable continuity-preserving.
        // D2 fix (2026-10-21): a FAILED flag flip used to be warn-and-continue — enable then ran
        // a round + started the poller on an EMPTY revision DAG (recorder off ⇒ nothing to push,
        // nothing causally comparable). Fail closed instead: roll the enable back
        // (adapter.disable()) and reject the op; never go live half-configured.
        try { require('../db').call('revisionsFlag', { on: true }) } catch (e) {
          log.warn('[RelaySync] revisionsFlag flip failed — rolling back enable:', e && e.message)
          try { await adapter.disable() } catch (de) { log.warn('[RelaySync] enable rollback failed:', de && de.message) }
          throw new Error('relaySetEnabled: revisionsFlag flip failed after enable — enable rolled back (nothing went live): ' + ((e && e.message) || e))
        }
        // P1 backfill (2026-10-11 delivery audit): recording is record-only-forward, so a
        // v1-era row (predating the flag) had no revision — it never entered the push DAG AND
        // its missing head let the first pulled remote envelope claim causalCurrent over a
        // concurrent untracked local edit (silent newer-local loss). Record every live row
        // that has no revision once, right after the flag is on. Idempotent by construction.
        // W36 (P3, fail-closed): the backfill used to be warn-and-continue, contradicting the
        // fail-closed contract the revisionsFlag branch above documents — an enable that went
        // live on an EMPTY DAG is exactly the untracked-local-loss hazard. Mirror that branch:
        // roll the enable back and reject the op; never go live half-configured.
        try {
          const bf = require('../db').call('revisionsBackfillUnrecorded', { entity: 'todo' })
          if (bf && bf.backfilled) log.info(`[RelaySync] backfilled ${bf.backfilled} v1-era todo row(s) into the revision DAG`)
        } catch (e) {
          log.warn('[RelaySync] v1 revision backfill failed — rolling back enable:', e && e.message)
          try { await adapter.disable() } catch (de) { log.warn('[RelaySync] enable rollback failed:', de && de.message) }
          throw new Error('relaySetEnabled: v1 revision backfill failed after enable — enable rolled back (nothing went live): ' + ((e && e.message) || e))
        }
        // Original enable semantics restored AFTER the flag/backfill: one immediate round
        // (fail-open on connectivity, round never throws into the op) + the poller.
        const firstRound = await adapter.round()
        adapter.start()
        return { ...r, ...adapter.status(), firstRound }
      }
      return adapter.disable()
    },
    relaySyncNow: () => adapter.round(),
    relayForget: () => adapter.forget(),
  })
}

/**
 * Called once from src/main/index.js right after initLanSync. Never auto-enables: it only
 * resumes polling when a previous session left the flag on (the user's persisted intent).
 */
function initRelaySync () {
  if (st) return st // idempotent: re-init keeps the running adapter (mirrors LAN sync singleton)
  const adapter = createRelayAdapter({
    nodeId: resolveNodeId(),
    settingsGet,
    settingsPut,
    settingsDel,
    loadStore,
    applyPulled,
    log,
  })
  registerOps(adapter)
  if (adapter.status().enabled) {
    // boot resume is fire-and-forget: a relay that is down at boot must not fail startup
    try { adapter.start() } catch (e) { log.warn('[RelaySync] resume failed:', e && e.message) }
  }
  st = { adapter }
  return st
}

function adapterOrNull () { return st ? st.adapter : null }

/** W36 (system.js data:relocate failure path): stopForQuit halted the poller BEFORE the db
 *  close; when the migration fails and the app re-inits on the OLD dir, the poller must resume
 *  (same semantics as the boot resume in initRelaySync: start only when the flag was left on).
 *  Never throws — a failed resume is logged, the next kick/round retries. */
function resumeAfterRelocate () {
  const a = adapterOrNull()
  if (!a) return
  try {
    if (a.status().enabled) a.start()
  } catch (e) { log.warn('[RelaySync] resume after relocate failed:', e && e.message) }
}

/** Quit path: stop the poller and let an in-flight round settle (its durable-state persist
 *  must beat the db close), mirroring stopSyncForQuit's await-the-stop contract. */
async function stopForQuit () {
  if (!st) return
  st.adapter.stop()
  try { await st.adapter.whenIdle() } catch { /* round already failed into lastError */ }
}

/** Local-write kick (wired next to the LAN sync kick in index.js notifySyncChange): debounced
 *  by the adapter's inFlight coalescing; no-op before init or while disabled/paused. */
function kickRelayRound (reason) {
  const a = adapterOrNull()
  if (!a) return
  try { a.kick() } catch (e) { log.warn('[RelaySync] kick failed (' + String(reason || '') + '):', e && e.message) }
}

module.exports = { initRelaySync, stopForQuit, kickRelayRound, resumeAfterRelocate }

// Test-only hooks: tests re-init against a fresh db by resetting the module singleton.
module.exports.__test = {
  reset () { if (st) { try { st.adapter.stop() } catch {} } st = null },
  getState: () => st,
  resolveNodeId, // W48 F2 (P4): nodeId single-source regression coverage
}
