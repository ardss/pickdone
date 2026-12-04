/**
 * capture-endpoint — main-process wiring for the local HTTP capture door (S4, P0).
 *
 * Boot line (src/main/index.js, one line): require('./capture-endpoint').start()
 *
 * State lives in two MACHINE-LOCAL meta rows ('_'-prefixed → the shared machine-local-keys
 * filter keeps them off every sync egress — a captured secret or the toggle state can never
 * ride LAN/cloud sync to a peer):
 *   '_captureEndpointEnabled' = '1' when the user turned the tab switch on (default absent = OFF)
 *   '_captureEndpointSecret'  = the 48-hex access key (minted by the settings tab on enable),
 *                               stored ENCRYPTED ('enc1:'-prefixed safeStorage blob) whenever
 *                               the OS keyring is available; plaintext fallback otherwise
 *
 * Both are read PER REQUEST, so toggling the switch or regenerating the key in the settings
 * tab takes effect on the next request without a restart. The db may not be open yet at boot —
 * every read guards to fail-closed (disabled / no secret → nothing is reachable).
 *
 * Secret-at-rest: safeStorage encrypts before the value touches meta and decrypts on read
 * (QA defect: the key used to sit in meta as plaintext). Without a usable keyring (early
 * boot, Linux without a keyring) the value falls back to plaintext — the settings tab shows
 * a warning in that case (it can detect the missing 'enc1:' prefix). The settings tab keeps
 * minting the key through the normal bus meta.put (plaintext lands once); the very next
 * getSecret read (per request / at boot) migrates it to the encrypted form.
 */

const db = require('../db')
const { startCaptureServer } = require('./server')
const { CAPTURE_HOST, CAPTURE_PATH } = require('./contract.cjs')
const doorFile = require('../extension-bridge/door-file')

const META_PORT_KEY = '_captureEndpointPort'

const META_ENABLED_KEY = '_captureEndpointEnabled'
const META_SECRET_KEY = '_captureEndpointSecret'

/** Prefix marking an encrypted-at-rest secret (safeStorage blob, base64). */
const SECRET_ENC_PREFIX = 'enc1:'

/** Live bind state of the capture door listener (surfaces in connectStatus for the settings UI). */
let doorListenState = { listening: false, bindError: null }

/**
 * Resolve the safeStorage to use: an injected one wins (tests); otherwise Electron's, and
 * only when encryption is actually available (null → plaintext fallback).
 */
function resolveSafeStorage (injected) {
  if (injected !== undefined) return injected
  try {
    const { safeStorage } = require('electron')
    if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()) {
      return safeStorage
    }
  } catch { /* not in electron main (unit tests): plaintext fallback */ }
  return null
}

/** Encrypt a secret for storage; no/unusable safeStorage → plaintext fallback. */
function encryptSecretValue (plain, safeStorage) {
  if (!safeStorage) return plain
  if (typeof safeStorage.isEncryptionAvailable === 'function' && !safeStorage.isEncryptionAvailable()) return plain
  return SECRET_ENC_PREFIX + Buffer.from(safeStorage.encryptString(plain)).toString('base64')
}

/** Decrypt a stored secret; plaintext values pass through; failures fail closed (null). */
function decryptSecretValue (stored, safeStorage) {
  if (typeof stored !== 'string' || !stored) return null
  if (!stored.startsWith(SECRET_ENC_PREFIX)) return stored // plaintext fallback (or not yet migrated)
  if (!safeStorage) return null // encrypted at rest but no keyring now: fail closed
  try {
    return safeStorage.decryptString(Buffer.from(stored.slice(SECRET_ENC_PREFIX.length), 'base64'))
  } catch {
    return null // corrupt blob: never hand back garbage as the key
  }
}

/**
 * One-shot migration: a plaintext secret row + a usable keyring → re-written encrypted.
 * Injected read/write/safeStorage keep it unit-testable without electron or a real db.
 */
function migrateSecret ({ read, write, safeStorage }) {
  const raw = read()
  if (!raw || typeof raw !== 'string' || raw.startsWith(SECRET_ENC_PREFIX) || !safeStorage) return
  try {
    write(encryptSecretValue(raw, safeStorage))
  } catch { /* keyring hiccup: keep plaintext, retry on next boot */ }
}

function readMeta (key) {
  try {
    if (!db.isOpen()) return null
    const v = db.call('getMeta', key)
    return v == null ? null : String(v)
  } catch {
    return null // closed/re-initializing handle: fail closed
  }
}

function writeMeta (key, value) {
  try {
    // via the bus singleton (same shape as scheduler.js / external-db-watch.js machine-local
    // meta writes): the capture secret is a '_' machine-local key, never a sync egress
    require('../command-bus').commit('meta', 'put', [key, value], { preserveStamp: true })
  } catch { /* fail closed: keep the old value */ }
}

// Read door (PD20 VS Code extension MVP): the ONE wholesale read dispatch for the door's
// GET routes. Read-only op set (queryTodos/categoriesAllRows/querySourcesByTask/
// queryEpisodesByTask — no write op ever reaches db.call here: linkSource writes exclusively
// through bus.commit inside handlers.linkSource). Fail-closed: a closed handle answers null.
function readDoorQuery (op, arg) {
  try {
    if (!db.isOpen()) return null
    return db.call(op, arg)
  } catch {
    return null
  }
}

let activeHandle = null
let injectedSafeStorage = undefined // memoized from the last start() for door-info reads

/**
 * The live door state, decrypted — the single source the door-file writer and the
 * extensionConnect IPC handlers use. Returns { enabled, endpoint, port, key } or null
 * when the db is closed / the handle never bound (fail-closed: no endpoint, no file).
 */
function currentDoorInfo () {
  const safeStorage = resolveSafeStorage(injectedSafeStorage)
  const enabled = readMeta(META_ENABLED_KEY) === '1'
  const key = decryptSecretValue(readMeta(META_SECRET_KEY), safeStorage)
  const port = Number(readMeta(META_PORT_KEY)) || (activeHandle && activeHandle.actualPort) || null
  if (!enabled || !key || !Number.isInteger(port) || port < 1) return null
  return { enabled: true, endpoint: 'http://' + CAPTURE_HOST + ':' + port + CAPTURE_PATH, port, key }
}

/** Mirror the door state into the companion door file (write when enabled+live, remove
 *  when explicitly disabled). A CLOSED db is a boot/recovery transient, NOT a disable —
 *  removing the file then could wipe a healthy companion setup mid-boot, so the sync is
 *  skipped (the ready-handler / bus hook re-syncs once the db is open). Best-effort: a
 *  file error never breaks the door itself. */
function syncDoorFileNow () {
  try {
    if (!db.isOpen()) return { ok: true, skipped: true, reason: 'db closed' }
    const target = doorFile.doorFilePath({})
    const info = currentDoorInfo()
    if (!info) {
      const removed = doorFile.removeDoorFile(target)
      return { ok: true, wrote: false, removed: !!removed, path: target }
    }
    try {
      doorFile.writeDoorFile(target, { endpoint: info.endpoint, port: info.port, key: info.key })
      return { ok: true, wrote: true, removed: false, path: target }
    } catch (e) {
      return { ok: false, error: String(e && e.message || e), path: target }
    }
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) }
  }
}

/**
 * One-click connect support: mint a one-time /connect nonce on the live door handle.
 * Returns the nonce string, or null when no door handle is bound (fail-closed — the
 * IPC layer turns that into an actionable error).
 */
function mintConnectNonce () {
  try { return activeHandle && typeof activeHandle.mintConnectNonce === 'function' ? activeHandle.mintConnectNonce() : null } catch { return null }
}

/**
 * P0-1 one-click fix: turn the capture door ON (enable meta + a minted secret + a live
 * listener) so the desktop "一键连接浏览器扩展" button NEVER lands on a dead /connect page.
 * Idempotent; every step fail-closed. Returns
 *   { ok: true, info }                                   — door live, info = currentDoorInfo()
 *   { ok: false, code, bindError? }  with code one of
 *     'door_disabled'    — the enable meta write did not stick (closed db / bus failure)
 *     'secret_missing'   — no access key could be minted or decrypted
 *     'door_not_listening' — the HTTP listener never bound (bindError carries the reason)
 */
async function enableCaptureDoor () {
  try {
    if (readMeta(META_ENABLED_KEY) !== '1') writeMeta(META_ENABLED_KEY, '1')
  } catch { /* fail closed below */ }
  if (readMeta(META_ENABLED_KEY) !== '1') return { ok: false, code: 'door_disabled' }
  const safeStorage = resolveSafeStorage(injectedSafeStorage)
  try {
    if (!decryptSecretValue(readMeta(META_SECRET_KEY), safeStorage)) {
      // 48-hex key, same shape the settings tab mints (crypto.randomBytes(24))
      const fresh = require('crypto').randomBytes(24).toString('hex')
      writeMeta(META_SECRET_KEY, encryptSecretValue(fresh, safeStorage))
    }
  } catch { /* fail closed below */ }
  if (!decryptSecretValue(readMeta(META_SECRET_KEY), safeStorage)) return { ok: false, code: 'secret_missing' }
  // (Re)start the listener when it never bound or nothing is running. A fresh start() also
  // resets doorListenState, so a past EADDRINUSE does not poison the retry.
  if (!activeHandle || doorListenState.bindError) {
    try { start({ safeStorage: injectedSafeStorage }) } catch { /* surfaced via doorListenState below */ }
  }
  const handle = activeHandle
  if (handle && handle.ready && typeof handle.ready.then === 'function') {
    try { await handle.ready } catch { /* bind failure recorded in doorListenState.bindError */ }
  }
  const info = currentDoorInfo()
  if (!info) {
    return { ok: false, code: 'door_not_listening', bindError: doorListenState.bindError }
  }
  return { ok: true, info }
}

/**
 * extensionConnect:status payload: the door's loopback endpoint state (NEVER the key),
 * the listener bind state (listening / bindError — the settings UI surfaces bind failures
 * as a localized error strip instead of a dead button), plus the last successful
 * key-handshake timestamp from the live server handle.
 */
function connectStatus () {
  const info = currentDoorInfo()
  const door = info
    ? { enabled: true, endpoint: info.endpoint, port: info.port }
    : { enabled: false, endpoint: null, port: null }
  const lastAuthAt = activeHandle && Number.isFinite(activeHandle.lastAuthAt) ? activeHandle.lastAuthAt : 0
  return {
    door,
    lastAuthAt,
    listening: !!doorListenState.listening,
    bindError: doorListenState.bindError
  }
}

function start (opts = {}) {
  const safeStorage = resolveSafeStorage(opts.safeStorage)
  injectedSafeStorage = opts.safeStorage
  // memoize the migration per raw value so per-request getSecret calls don't rewrite meta
  let migratedRaw = null
  const migrate = () => {
    const raw = readMeta(META_SECRET_KEY)
    if (raw === migratedRaw) return
    migratedRaw = raw
    migrateSecret({ read: () => raw, write: v => writeMeta(META_SECRET_KEY, v), safeStorage })
  }
  migrate() // encrypt anything plaintext left over from an earlier session
  // Companion door file: keep it in step with the door state. The bus hook fires on the
  // settings tab's meta.put commits (enable / disable / regenerate) — no polling anywhere.
  try {
    require('../command-bus').onCommit('capture-door-file', ({ entity, verb, payload }) => {
      if (entity !== 'meta' || verb !== 'put' || !Array.isArray(payload) || !payload.length) return
      const key = payload[0]
      if (key !== META_ENABLED_KEY && key !== META_SECRET_KEY) return
      syncDoorFileNow()
    })
  } catch { /* bus not available (unit stubs): lifecycle sync below still runs */ }
  const handle = startCaptureServer(Object.assign({
    // THE ingest door's write side: every capture becomes a todo + sourceRef + link through
    // the SAME command bus every other writer uses.
    bus: require('../command-bus'),
    // read door (PD20 VS Code extension MVP): read-only db ops, fail-closed on a closed handle
    query: readDoorQuery,
    linkSource: payload => require('./handlers').linkSource({
      bus: require('../command-bus'),
      query: readDoorQuery,
      payload
    }),
    getMeta: k => readMeta(k),
    getSecret: () => {
      migrate() // also covers a key the settings tab minted after boot
      return decryptSecretValue(readMeta(META_SECRET_KEY), safeStorage)
    },
    isEnabled: () => readMeta(META_ENABLED_KEY) === '1',
    appVersion: (() => { try { return require('electron').app ? require('electron').app.getVersion() : '' } catch { return '' } })()
  }, opts))
  doorListenState = { listening: false, bindError: null }
  if (handle && handle.ready && typeof handle.ready.then === 'function') {
    handle.ready.then(boundPort => {
      if (Number.isInteger(boundPort) && boundPort > 0) writeMeta(META_PORT_KEY, String(boundPort))
      doorListenState = { listening: true, bindError: null }
      syncDoorFileNow() // publish (or clear) the door file with the ACTUAL bound port
    }).catch(e => {
      // P0-1 fix: a bind failure is no longer swallowed — the settings surface reads it
      // through connectStatus().listening/bindError and shows a localized error strip.
      doorListenState = {
        listening: false,
        bindError: String((e && (e.code || e.message)) || e || 'bind failed').slice(0, 120)
      }
      syncDoorFileNow()
    })
  } else {
    doorListenState = { listening: true, bindError: null } // injected handle without a ready promise (tests)
    syncDoorFileNow()
  }
  activeHandle = handle
  return handle
}

async function stop () {
  if (!activeHandle) return
  const h = activeHandle
  activeHandle = null
  try { doorFile.removeDoorFile(doorFile.doorFilePath({})) } catch { /* best-effort: companion file cleanup */ }
  try {
    if (typeof h.close === 'function') await h.close()
    else if (h.server && typeof h.server.close === 'function') await new Promise(r => h.server.close(r))
  } catch { /* best-effort shutdown */ }
}

module.exports = {
  start,
  stop,
  currentDoorInfo,
  syncDoorFileNow,
  mintConnectNonce,
  enableCaptureDoor,
  connectStatus,
  META_ENABLED_KEY,
  META_SECRET_KEY,
  META_PORT_KEY,
  SECRET_ENC_PREFIX,
  resolveSafeStorage,
  encryptSecretValue,
  decryptSecretValue,
  migrateSecret
}
