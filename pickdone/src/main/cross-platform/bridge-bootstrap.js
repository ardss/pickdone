'use strict'
/**
 * Cross-platform bridge bootstrap — the Electron main wiring (Lane A, 2026-11-07).
 *
 * DISABLED BY DEFAULT: the HTTP bridge only listens when the desktop meta key
 * `crossplatform.enabled` === '1' AND the caller invokes start (wired behind the
 * sync settings surface — no boot-time listener is added here). Binding is
 * 127.0.0.1 ONLY; the port is ephemeral unless a caller pins one.
 *
 * Persisted state lives in the existing db meta table via db.call (getMeta/setMeta)
 * — pairing secret, session nonce and token revocations survive desktop restarts,
 * which keeps valid mobile/web tokens valid across restarts and revocations sticky.
 *
 * The security stack is the one from 85d5f3c1 (one-shot pairing challenge, scoped
 * HMAC capability tokens, AuthGate origin/CSRF/replay/rate/scope); no second
 * transport, no direct SQL surface, no commands on the wire.
 */

const { createDesktopRepo } = require('./desktop-repo')
const {
  resolveSafeStorage,
  encryptSecretValue,
  decryptSecretValue
} = require('../capture-endpoint')

const META_PREFIX = 'crossplatform.'
const ENABLED_KEY = `${META_PREFIX}enabled`
const LAN_ENABLED_KEY = `${META_PREFIX}lanEnabled`
const SECRET_KEY = `${META_PREFIX}pairingSecret`
const NONCE_KEY = `${META_PREFIX}sessionNonce`
const REVOCATIONS_KEY = `${META_PREFIX}revocations`
const DEVICES_KEY = `${META_PREFIX}devices`

let singleton = null
const runtimeHooks = { isLocked: null, onMutate: null }

function configureBridgeRuntime (hooks = {}) {
  if (typeof hooks.isLocked === 'function') runtimeHooks.isLocked = hooks.isLocked
  if (typeof hooks.onMutate === 'function') runtimeHooks.onMutate = hooks.onMutate
}

function writeMeta (dbCall, key, value) {
  dbCall('setMeta', [key, String(value)])
}

function secretMetaStore (dbCall, key, safeStorage) {
  return {
    load: () => {
      try {
        const raw = dbCall('getMeta', key)
        if (raw == null) return null
        const str = typeof raw === 'string' ? raw : (raw && raw.value != null ? String(raw.value) : null)
        if (!str) return null
        const plain = decryptSecretValue(str, safeStorage)
        // Auto-migrate legacy plaintext secrets to OS keyring encryption when available
        if (plain && safeStorage && !str.startsWith('enc1:')) {
          try { writeMeta(dbCall, key, encryptSecretValue(plain, safeStorage)) } catch { /* best-effort migrate */ }
        }
        return plain
      } catch { return null }
    },
    save: v => {
      writeMeta(dbCall, key, encryptSecretValue(String(v), safeStorage))
    }
  }
}

function metaStore (dbCall, key, decode, encode) {
  const dec = decode || (v => v)
  const enc = encode || (v => String(v))
  return {
    // REAL db contract (db.js OPS): getMeta(key) -> string|null; setMeta([key, value]).
    // (an earlier {key, value} object shape only worked against test stubs — QA R5 follow-up)
    load: () => {
      try {
        const raw = dbCall('getMeta', key)
        if (raw == null) return null
        if (typeof raw === 'string') return dec(raw)
        return raw && raw.value != null ? dec(raw.value) : null
      } catch { return null }
    },
    save: v => { writeMeta(dbCall, key, enc(v)) }
  }
}

function readMetaFlag (dbCall, key) {
  try {
    const raw = dbCall('getMeta', key)
    const v = raw == null ? null : (typeof raw === 'string' ? raw : (raw && raw.value != null ? raw.value : null))
    return v === '1'
  } catch { return false }
}

function isBridgeEnabled (dbCall) {
  return readMetaFlag(dbCall, ENABLED_KEY)
}

/**
 * LAN exposure: the bridge binds 127.0.0.1 unless the user EXPLICITLY enabled LAN
 * access in the settings page (meta crossplatform.lanEnabled === '1'). Default-off.
 */
function isLanEnabled (dbCall) {
  return readMetaFlag(dbCall, LAN_ENABLED_KEY)
}

/**
 * Start the bridge if (and only if) the user enabled it.
 * @param {Function} getDbCall () => (op, params) => result — lazy db access
 * @param {object} opts { port?, allowedOrigins?, log? }
 * @returns {Promise<{started:boolean, reason?:string, port?:number, bridge?:object}>}
 */
async function startCrossPlatformBridge (getDbCall, opts = {}) {
  const dbCall = getDbCall()
  if (!isBridgeEnabled(dbCall)) {
    return { started: false, reason: 'disabled (sync.crossPlatform not enabled by the user)' }
  }
  if (singleton && singleton.port != null) {
    return { started: true, port: singleton.port, bridge: singleton }
  }
  const { CrossPlatformBridge } = await import('./http-bridge.mjs')
  const safeStorage = resolveSafeStorage(opts.safeStorage)
  const bridge = new CrossPlatformBridge({
    repo: createDesktopRepo(dbCall),
    stores: {
      pairingSecret: secretMetaStore(dbCall, SECRET_KEY, safeStorage),
      sessionNonce: secretMetaStore(dbCall, NONCE_KEY, safeStorage),
      revocations: metaStore(dbCall, REVOCATIONS_KEY),
      devices: metaStore(dbCall, DEVICES_KEY, v => JSON.parse(v || '[]'), v => JSON.stringify(v))
    },
    allowedOrigins: opts.allowedOrigins || [],
    bindAddress: isLanEnabled(dbCall) ? '0.0.0.0' : '127.0.0.1',
    isLocked: opts.isLocked || runtimeHooks.isLocked || (() => false),
    onMutate: opts.onMutate || runtimeHooks.onMutate || null,
    log: opts.log
  })
  const listening = await bridge.start({ port: opts.port || 0 })
  singleton = bridge
  return { started: true, port: listening.port, bridge }
}

async function stopCrossPlatformBridge () {
  if (!singleton) return
  await singleton.close()
  singleton = null
}

/** Desktop settings/UI surface: mint a one-time challenge for the displayed code. */
function issuePairing (deviceId, { scope } = {}) {
  if (!singleton || singleton.port == null) throw new Error('cross-platform bridge is not running')
  return singleton.issuePairing(deviceId, scope ? { scope } : undefined)
}

/** Desktop settings/UI surface: unpair (revoke every token of a device). */
function revokeDevice (deviceId) {
  if (!singleton) throw new Error('cross-platform bridge is not running')
  singleton.revokeDevice(deviceId)
}

function setBridgeEnabled (dbCall, enabled) {
  writeMeta(dbCall, ENABLED_KEY, enabled ? '1' : '0')
  // disabling the bridge tears the LAN exposure with it (safer default on re-enable)
  if (!enabled) writeMeta(dbCall, LAN_ENABLED_KEY, '0')
}

function setLanEnabled (dbCall, enabled) {
  if (!isBridgeEnabled(dbCall)) throw new Error('enable cross-platform sync before enabling LAN access')
  writeMeta(dbCall, LAN_ENABLED_KEY, enabled ? '1' : '0')
}

/** Settings surface: full sanitized snapshot (running, port, bind, devices, lastError). */
function getStatus (dbCall) {
  if (!singleton || singleton.port == null) {
    return { running: false, enabled: isBridgeEnabled(dbCall), lanEnabled: isLanEnabled(dbCall), devices: (metaStore(dbCall, DEVICES_KEY, v => JSON.parse(v || '[]')).load() || []), lastError: null }
  }
  const st = singleton.status()
  st.enabled = isBridgeEnabled(dbCall)
  st.lanEnabled = isLanEnabled(dbCall)
  return st
}

function bootExternalDoors ({ isLocked, broadcastTodosChanged, scheduler, dbApi, extWatch, dbm, log }) {
  const onMutate = () => {
    try { broadcastTodosChanged() } catch { /* best-effort */ }
    try { scheduler.reloadAll(dbApi()) } catch { /* best-effort */ }
    try { extWatch.resyncExternalWatch() } catch { /* best-effort */ }
  }
  try {
    require('../capture-port-sentinel').wireCaptureDoor(
      require('../capture-endpoint').start({ isLocked, onMutate }),
      log
    )
  } catch (e) { log.warn('[Init] capture endpoint failed to start:', e && e.message) }
  try {
    configureBridgeRuntime({ isLocked, onMutate })
    startCrossPlatformBridge(() => (op, p) => dbm.call(op, p), { log: (tag, msg) => log.info(`[${tag}]`, msg) })
      .catch(err => log.warn('[Init] cross-platform bridge auto-start failed:', err && err.message))
  } catch (e) { log.warn('[Init] cross-platform bridge bootstrap failed:', e && e.message) }
}

module.exports = {
  startCrossPlatformBridge,
  stopCrossPlatformBridge,
  configureBridgeRuntime,
  bootExternalDoors,
  issuePairing,
  revokeDevice,
  setBridgeEnabled,
  setLanEnabled,
  getStatus,
  isBridgeEnabled,
  isLanEnabled,
  __keys: { ENABLED_KEY, LAN_ENABLED_KEY, SECRET_KEY, NONCE_KEY, REVOCATIONS_KEY, DEVICES_KEY },
  __metaStore: metaStore
}
