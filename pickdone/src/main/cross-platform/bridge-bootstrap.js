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

const os = require('os')
const crypto = require('crypto')
const { createDesktopRepo } = require('./desktop-repo')
const {
  resolveSafeStorage,
  encryptSecretValue,
  decryptSecretValue
} = require('../capture-endpoint')

// A FIXED port keeps paired phones and browsers working across desktop restarts (an ephemeral
// port changed on every boot and silently broke every pairing). If the preferred port is taken,
// the next ones are tried in order.
const DEFAULT_PORT = 52119
const PORT_CANDIDATES = Array.from({ length: 10 }, (_, i) => DEFAULT_PORT + i)
// Adapter name fragments that are virtual (WSL, Docker, Hyper-V, VPN, tunnels): their address
// is never the one a phone on the Wi-Fi can reach, so they sort last.
const VIRTUAL_ADAPTER_HINTS = /vEthernet|WSL|Docker|Hyper-V|VMware|VirtualBox|Hypervisor|Tailscale|ZeroTier|utun|tun\d|tap\d|Loopback|Npcap|Wintun|ZeroTier|Cloudflare|Zerotier/i

const META_PREFIX = 'crossplatform.'
const ENABLED_KEY = `${META_PREFIX}enabled`
const LAN_ENABLED_KEY = `${META_PREFIX}lanEnabled`
const SECRET_KEY = `${META_PREFIX}pairingSecret`
const NONCE_KEY = `${META_PREFIX}sessionNonce`
const REVOCATIONS_KEY = `${META_PREFIX}revocations`
const DEVICES_KEY = `${META_PREFIX}devices`
const ALLOWED_ORIGINS_KEY = `${META_PREFIX}allowedOrigins`

const DEFAULT_ALLOWED_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
  'https://pickdone.app'
]

function detectLanAddresses () {
  const preferred = []
  const virtual = []
  try {
    const nets = os.networkInterfaces() || {}
    for (const [name, addrs] of Object.entries(nets)) {
      if (!Array.isArray(addrs)) continue
      const isVirtual = VIRTUAL_ADAPTER_HINTS.test(name)
      for (const info of addrs) {
        if (!info || info.internal) continue
        if (info.family === 'IPv4' || info.family === 4) {
          // 169.254.x.x is a link-local address no other device can use
          if (!info.address || info.address.startsWith('169.254.')) continue
          const bucket = isVirtual ? virtual : preferred
          if (!bucket.includes(info.address)) bucket.push(info.address)
        }
      }
    }
  } catch { /* non-fatal */ }
  return [...preferred, ...virtual]
}

function parseRevocations (raw) {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean)
  } catch {
    // Legacy comma-separated string saved prior to JSON codec fix
    return String(raw).split(',').map(s => s.trim()).filter(Boolean)
  }
  return []
}

function resolveAllowedOrigins (dbCall, explicitOrigins) {
  if (explicitOrigins !== undefined) return explicitOrigins
  const merged = new Set(DEFAULT_ALLOWED_ORIGINS)
  try {
    const raw = dbCall('getMeta', ALLOWED_ORIGINS_KEY)
    if (raw) {
      const list = raw.trim().startsWith('[')
        ? JSON.parse(raw)
        : String(raw).split(/[\s,]+/)
      if (Array.isArray(list)) {
        for (const origin of list) {
          const s = String(origin || '').trim().replace(/\/+$/, '')
          if (/^https?:\/\/[^/\s]+$/i.test(s)) merged.add(s)
        }
      }
    }
  } catch { /* keep defaults */ }
  return [...merged]
}

let singleton = null
const runtimeHooks = { isLocked: null, onMutate: null }

function configureBridgeRuntime (hooks = {}) {
  if (typeof hooks.isLocked === 'function') runtimeHooks.isLocked = hooks.isLocked
  if (typeof hooks.onMutate === 'function') runtimeHooks.onMutate = hooks.onMutate
}

function readMeta (dbCall, key) {
  try {
    const raw = dbCall('getMeta', key)
    if (raw == null) return null
    return typeof raw === 'string' ? raw : (raw && raw.value != null ? String(raw.value) : null)
  } catch {
    return null
  }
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
  const wantedBind = isLanEnabled(dbCall) ? '0.0.0.0' : '127.0.0.1'
  if (singleton && singleton.port != null) {
    if (singleton.bindAddress === wantedBind) {
      return { started: true, port: singleton.port, bridge: singleton }
    }
    // Rebind when LAN exposure changed (e.g. 127.0.0.1 -> 0.0.0.0)
    await singleton.close()
    singleton = null
  }
  const { CrossPlatformBridge } = await import('./http-bridge.mjs')
  const safeStorage = resolveSafeStorage(opts.safeStorage)
  const bridge = new CrossPlatformBridge({
    repo: createDesktopRepo(dbCall),
    stores: {
      pairingSecret: secretMetaStore(dbCall, SECRET_KEY, safeStorage),
      sessionNonce: secretMetaStore(dbCall, NONCE_KEY, safeStorage),
      revocations: metaStore(dbCall, REVOCATIONS_KEY, parseRevocations, v => JSON.stringify(Array.isArray(v) ? v : [])),
      devices: metaStore(dbCall, DEVICES_KEY, v => JSON.parse(v || '[]'), v => JSON.stringify(v))
    },
    allowedOrigins: resolveAllowedOrigins(dbCall, opts.allowedOrigins),
    bindAddress: wantedBind,
    isLocked: opts.isLocked || runtimeHooks.isLocked || (() => false),
    onMutate: opts.onMutate || runtimeHooks.onMutate || null,
    log: opts.log
  })
  // Fixed port first, then the next candidates if one is already in use.
  let lastErr = null
  let listening = null
  const wanted = Number.isInteger(opts.port) && opts.port >= 0 ? [opts.port] : PORT_CANDIDATES
  for (const port of wanted) {
    try {
      listening = await bridge.start({ port })
      lastErr = null
      break
    } catch (e) {
      lastErr = e
      if (!e || e.code !== 'EADDRINUSE') throw e
    }
  }
  if (lastErr) throw lastErr
  singleton = bridge
  return { started: true, port: listening.port, bridge }
}

async function stopCrossPlatformBridge () {
  if (!singleton) return
  await singleton.close()
  singleton = null
}

/** Desktop settings/UI surface: mint a one-time challenge for the displayed code.
 *  When `generateId` is true (UI flow), the device gets a random stable id and `label` is
 *  only what the user sees so two phones can share a name and a name is never a credential. */
function issuePairing (idOrLabel, { scope, label, generateId = false } = {}) {
  if (!singleton || singleton.port == null) throw new Error('cross-platform bridge is not running')
  const deviceId = generateId
    ? ('d-' + crypto.randomBytes(5).toString('hex'))
    : String(idOrLabel || ('d-' + crypto.randomBytes(5).toString('hex')))
  const displayLabel = label != null ? String(label) : (generateId ? String(idOrLabel || '') : deviceId)
  const ch = singleton.issuePairing(deviceId, { scope, label: displayLabel })
  return { ...ch, deviceId, label: displayLabel }
}

/** Desktop settings/UI surface: change a paired device's permission (no re-pairing needed). */
function setDeviceScope (deviceId, scope, dbCall = null) {
  if (singleton && singleton.port != null) {
    singleton.setDeviceScope(deviceId, scope)
    return
  }
  if (!dbCall) throw new Error('cross-platform bridge is not running')
  if (scope !== 'READ' && scope !== 'WRITE') throw new TypeError('scope must be READ or WRITE')
  const raw = readMeta(dbCall, DEVICES_KEY)
  const list = raw ? JSON.parse(raw) : []
  const hit = Array.isArray(list) && list.find(d => d && String(d.deviceId) === String(deviceId))
  if (!hit) throw new Error('unknown device')
  hit.scope = scope
  writeMeta(dbCall, DEVICES_KEY, JSON.stringify(list))
}

/** Desktop settings/UI surface: rename a paired device in place. */
function setDeviceLabel (deviceId, label, dbCall = null) {
  if (singleton && singleton.port != null) {
    singleton.setDeviceLabel(deviceId, label)
    return
  }
  if (!dbCall) throw new Error('cross-platform bridge is not running')
  const raw = readMeta(dbCall, DEVICES_KEY)
  const list = raw ? JSON.parse(raw) : []
  const hit = Array.isArray(list) && list.find(d => d && String(d.deviceId) === String(deviceId))
  if (!hit) throw new Error('unknown device')
  const clean = String(label || '').trim().slice(0, 40)
  hit.label = clean || hit.deviceId
  writeMeta(dbCall, DEVICES_KEY, JSON.stringify(list))
}

/** Desktop settings/UI surface: unpair (revoke every token of a device). */
function revokeDevice (deviceId, dbCall = null) {
  if (singleton) {
    singleton.revokeDevice(deviceId)
    return
  }
  if (!dbCall) throw new Error('cross-platform bridge is not running')
  const rawRev = readMeta(dbCall, REVOCATIONS_KEY)
  const revList = rawRev ? parseRevocations(rawRev) : []
  const tokenKey = 'device:' + String(deviceId)
  if (!revList.includes(tokenKey)) revList.push(tokenKey)
  writeMeta(dbCall, REVOCATIONS_KEY, JSON.stringify(revList))
  const rawDev = readMeta(dbCall, DEVICES_KEY)
  const devList = rawDev ? JSON.parse(rawDev) : []
  const hit = Array.isArray(devList) && devList.find(d => d && String(d.deviceId) === String(deviceId))
  if (hit) {
    hit.revokedAt = Date.now()
    writeMeta(dbCall, DEVICES_KEY, JSON.stringify(devList))
  }
}

function setBridgeEnabled (dbCall, enabled, { lan } = {}) {
  writeMeta(dbCall, ENABLED_KEY, enabled ? '1' : '0')
  // Disabling the bridge always resets LAN exposure and rotates the CSRF session nonce
  // so old browser headers cannot be reused across disable/re-enable cycles.
  if (!enabled) {
    writeMeta(dbCall, LAN_ENABLED_KEY, '0')
    try {
      const store = secretMetaStore(dbCall, NONCE_KEY, resolveSafeStorage(null))
      store.save(crypto.randomBytes(24).toString('base64url'))
    } catch { /* best-effort nonce rotation */ }
  } else if (typeof lan === 'boolean') {
    writeMeta(dbCall, LAN_ENABLED_KEY, lan ? '1' : '0')
  }
}

function setLanEnabled (dbCall, enabled) {
  if (!isBridgeEnabled(dbCall)) throw new Error('enable cross-platform sync before enabling LAN access')
  writeMeta(dbCall, LAN_ENABLED_KEY, enabled ? '1' : '0')
}

/** Settings surface: full sanitized snapshot (running, port, bind, lanAddresses, locked, devices, lastError). */
function getStatus (dbCall) {
  const lanAddresses = detectLanAddresses()
  if (!singleton || singleton.port == null) {
    let locked = false
    try { locked = !!(typeof runtimeHooks.isLocked === 'function' && runtimeHooks.isLocked()) } catch { locked = false }
    return {
      running: false,
      locked,
      enabled: isBridgeEnabled(dbCall),
      lanEnabled: isLanEnabled(dbCall),
      lanAddresses,
      devices: (metaStore(dbCall, DEVICES_KEY, v => JSON.parse(v || '[]')).load() || []),
      lastError: null
    }
  }
  const st = singleton.status()
  st.enabled = isBridgeEnabled(dbCall)
  st.lanEnabled = isLanEnabled(dbCall)
  st.lanAddresses = lanAddresses
  return st
}

function bootExternalDoors ({ isLocked, broadcastTodosChanged, broadcastHabitsChanged, scheduler, dbApi, extWatch, dbm, log }) {
  const onMutate = (_reason, meta) => {
    try { broadcastTodosChanged() } catch { /* best-effort */ }
    if (typeof broadcastHabitsChanged === 'function' && meta && Array.isArray(meta.entities) && meta.entities.includes('habits')) {
      try {
        const raw = dbm.call('getMeta', 'db.habitsState')
        const doc = typeof raw === 'string' ? JSON.parse(raw) : null
        if (doc && typeof doc === 'object' && Array.isArray(doc.habits)) {
          broadcastHabitsChanged({
            fields: {
              habits: doc.habits,
              moments: doc.moments,
              deleted: doc.deleted,
              deletedMoments: doc.deletedMoments
            },
            savedAt: doc.savedAt
          })
        }
      } catch { /* best-effort habits live-refresh */ }
    }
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
  setDeviceScope,
  setDeviceLabel,
  revokeDevice,
  setBridgeEnabled,
  setLanEnabled,
  getStatus,
  isBridgeEnabled,
  isLanEnabled,
  __keys: { ENABLED_KEY, LAN_ENABLED_KEY, SECRET_KEY, NONCE_KEY, REVOCATIONS_KEY, DEVICES_KEY },
  __metaStore: metaStore
}
