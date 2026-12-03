import { taskToDto, categoryToDto, episodeToDto } from './pair-contract.js'
import { bridgeFetch } from './native-transport.js'
import {
  createCrossPlatformClient,
  DEFAULT_SESSION_KEY,
  normalizeEndpoint,
  parsePairingInput,
  describeSyncError,
  isAllowedSyncEndpoint
} from '../../../shared/cross-platform/client-sdk.mjs'

export { DEFAULT_SESSION_KEY, normalizeEndpoint, parsePairingInput, describeSyncError, isAllowedSyncEndpoint }

const encoders = { todos: taskToDto, categories: categoryToDto, work_episodes: episodeToDto }
const REFRESH_MARGIN_MS = 5 * 60 * 1000

// Transport is injected in unit tests; the HTTP session below is the real door against the
// desktop bridge routes. Both feed the same request shape: AuthGate envelope with
// a stable messageId per logical request, so a retry after a flaky link can never double-apply.
export function createPairSyncClient({ transport, deviceId, credentials, now = Date.now }) {
  if (typeof transport !== 'function') throw new TypeError('transport required')
  if (!deviceId) throw new TypeError('deviceId required')
  function request(op, payload, messageId = crypto.randomUUID(), entity) {
    if (!credentials?.token || !credentials?.csrfNonce || !credentials?.expiresAt) throw new Error('Pairing credentials required')
    if (credentials.expiresAt <= now()) throw new Error('Pairing token expired')
    if (op === 'sync.push' && credentials.scope !== 'WRITE') throw new Error('WRITE scope required')
    if (!messageId) throw new TypeError('messageId required')
    return transport({ op, bearer: credentials.token, csrfHeader: credentials.csrfNonce, deviceId, messageId, payload, entity })
  }
  return {
    pull: (messageId) => request('sync.pull', undefined, messageId),
    push: (entity, row, messageId) => {
      if (!Object.hasOwn(encoders, entity)) throw new TypeError('unsupported entity')
      return request('sync.push', encoders[entity](row), messageId, entity)
    }
  }
}

// ---- Real HTTP session against the desktop cross-platform bridge ----
//   POST /crossplatform/pair     {challengeId, code, deviceId} -> {token, expiresAt, scope, csrfHeader}
//   POST /crossplatform/refresh  {deviceId, messageId}         -> {token, expiresAt, scope, csrfHeader}
//   POST /crossplatform/pull     {deviceId, messageId, payload:{}}          (READ scope)
//   POST /crossplatform/push     {deviceId, messageId, payload:{ops:[...]}} (WRITE scope)
// Headers: Authorization bearer token + X-PickDone-Request CSRF nonce issued at pairing.
// The endpoint is whatever address the desktop pairing surface displays — loopback on the
// same machine, the controlled-LAN pairing address for another device. Never guessed here.

export const PAIR_ROUTES = Object.freeze({
  pair: '/crossplatform/pair',
  refresh: '/crossplatform/refresh',
  pull: '/crossplatform/pull',
  push: '/crossplatform/push'
})

function resolveNativePreferences(explicit) {
  if (explicit) return explicit
  const cap = typeof globalThis !== 'undefined' ? globalThis.Capacitor : null
  const prefs = cap?.Plugins?.Preferences
  if (prefs && typeof prefs.get === 'function' && typeof prefs.set === 'function') return prefs
  return null
}

function resolveLocalStorage(explicit) {
  if (explicit) return explicit
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) return globalThis.localStorage
  } catch { /* storage blocked in private/sandboxed context */ }
  return null
}

/**
 * Durable key-value storage for pairing credentials.
 * Persists across Android & WebView restarts via localStorage and mirrors to
 * Capacitor Preferences when the native plugin is available.
 */
export function createDurableSessionStorage({ storage, nativePreferences } = {}) {
  const local = resolveLocalStorage(storage)
  const prefs = resolveNativePreferences(nativePreferences)
  const memory = new Map()

  return {
    async getItem(key) {
      if (prefs) {
        try {
          const res = await prefs.get({ key })
          if (res && res.value != null) {
            if (local) {
              try { local.setItem(key, res.value) } catch { /* ignore mirror failure */ }
            }
            return res.value
          }
        } catch { /* fallback to localStorage */ }
      }
      if (local) {
        try {
          const value = local.getItem(key)
          if (value != null) return value
        } catch { /* fallback to memory */ }
      }
      return memory.has(key) ? memory.get(key) : null
    },

    async setItem(key, value) {
      const text = String(value)
      memory.set(key, text)
      if (local) {
        try { local.setItem(key, text) } catch { /* ignore quota errors */ }
      }
      if (prefs) {
        try { await prefs.set({ key, value: text }) } catch { /* ignore plugin errors */ }
      }
    },

    async removeItem(key) {
      memory.delete(key)
      if (local) {
        try { local.removeItem(key) } catch { /* ignore */ }
      }
      if (prefs && typeof prefs.remove === 'function') {
        try { await prefs.remove({ key }) } catch { /* ignore */ }
      }
    }
  }
}

/**
 * Build a postJson adapter for shared createCrossPlatformClient backed by native-aware bridgeFetch.
 */
function makePostJson(fetchImpl) {
  return async function postJson(url, headers, body) {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body)
    })
    let data = null
    try { data = await res.json() } catch { data = null }
    return { status: res.status, ok: res.ok, data }
  }
}

/**
 * Persistent cross-platform client backed by shared createCrossPlatformClient,
 * native CapacitorHttp transport (bridgeFetch), durable storage, and silent /crossplatform/refresh.
 */
export function createPersistentBridgeClient({
  fetchImpl = bridgeFetch,
  storage = createDurableSessionStorage(),
  storageKey = DEFAULT_SESSION_KEY,
  now = () => Date.now()
} = {}) {
  return createCrossPlatformClient({
    postJson: makePostJson(fetchImpl),
    storage,
    storageKey,
    now
  })
}

export async function pairDesktop({ baseUrl, challengeId, code, deviceId, fetchImpl = bridgeFetch }) {
  if (!baseUrl) throw new TypeError('baseUrl required')
  if (!challengeId || !deviceId || code == null) throw new TypeError('challengeId, code and deviceId required')
  const res = await fetchImpl(normalizeEndpoint(baseUrl) + PAIR_ROUTES.pair, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ challengeId, code: String(code), deviceId })
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || !body.ok) throw new Error('pairing failed: ' + (body.error || ('HTTP ' + res.status)))
  return {
    token: body.token,
    csrfNonce: body.csrfHeader,
    csrfHeader: body.csrfHeader,
    expiresAt: Number(body.expiresAt || 0),
    scope: body.scope,
    deviceId: body.deviceId || deviceId
  }
}

export async function refreshDesktop({ baseUrl, credentials, deviceId, fetchImpl = bridgeFetch, uuid = () => crypto.randomUUID() }) {
  if (!baseUrl) throw new TypeError('baseUrl required')
  const csrf = credentials?.csrfNonce || credentials?.csrfHeader
  if (!credentials?.token || !csrf) throw new Error('Pairing credentials required')
  const res = await fetchImpl(normalizeEndpoint(baseUrl) + PAIR_ROUTES.refresh, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + credentials.token,
      'X-PickDone-Request': csrf
    },
    body: JSON.stringify({ deviceId: deviceId || credentials.deviceId, messageId: uuid() })
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || !body.ok) {
    const err = new Error(body.error || ('HTTP ' + res.status))
    err.code = body.error
    err.status = res.status
    throw err
  }
  return {
    ...credentials,
    token: body.token,
    csrfNonce: body.csrfHeader || csrf,
    csrfHeader: body.csrfHeader || csrf,
    expiresAt: Number(body.expiresAt || credentials.expiresAt || 0),
    scope: body.scope || credentials.scope,
    deviceId: body.deviceId || deviceId || credentials.deviceId
  }
}

export function createBridgeSession({
  baseUrl,
  credentials,
  deviceId,
  fetchImpl = bridgeFetch,
  now = Date.now,
  uuid = () => crypto.randomUUID(),
  autoRefresh = false,
  onRefresh = null
}) {
  if (!baseUrl) throw new TypeError('baseUrl required')
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl required')
  if (!deviceId) throw new TypeError('deviceId required')

  let activeCreds = credentials

  async function tryRefresh() {
    const refreshed = await refreshDesktop({
      baseUrl,
      credentials: activeCreds,
      deviceId,
      fetchImpl,
      uuid
    })
    activeCreds = refreshed
    if (typeof onRefresh === 'function') await onRefresh(refreshed)
    return refreshed
  }

  async function call(route, payload, scopeNeeded, retried = false) {
    const csrf = activeCreds?.csrfNonce || activeCreds?.csrfHeader
    if (!activeCreds?.token || !csrf || !activeCreds?.expiresAt) {
      throw new Error('Pairing credentials required — pair with the desktop first')
    }
    if (scopeNeeded === 'WRITE' && activeCreds.scope !== 'WRITE') {
      throw new Error('WRITE scope required — request a write-scoped pairing on the desktop')
    }
    if (!autoRefresh && activeCreds.expiresAt <= now()) {
      throw new Error('Pairing token expired — pair again with the desktop')
    }
    if (autoRefresh && !retried && Number.isFinite(activeCreds.expiresAt) && activeCreds.expiresAt - now() < REFRESH_MARGIN_MS) {
      try {
        await tryRefresh()
      } catch (err) {
        if (activeCreds.expiresAt <= now()) throw err
      }
    }
    const activeCsrf = activeCreds.csrfNonce || activeCreds.csrfHeader
    const messageId = uuid()
    const res = await fetchImpl(normalizeEndpoint(baseUrl) + route, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + activeCreds.token,
        'X-PickDone-Request': activeCsrf
      },
      body: JSON.stringify({ deviceId, messageId, payload })
    })
    const body = await res.json().catch(() => ({}))
    if (autoRefresh && !retried && res.status === 401 && body.error === 'token_expired') {
      await tryRefresh()
      return call(route, payload, scopeNeeded, true)
    }
    if (!res.ok || !body.ok) {
      const err = new Error(body.error || ('HTTP ' + res.status))
      err.code = body.error
      err.status = res.status
      if (body.retryAfterMs != null) err.retryAfterMs = body.retryAfterMs
      throw err
    }
    return body.result
  }

  return {
    /** -> {entities:{todos,categories,work_episodes,...}, projectsV2?, pulledAt} */
    pull: () => call(PAIR_ROUTES.pull, {}, 'READ'),
    /** ops: [{entity, rows:[dto]}] (1..500 rows per op) -> {results:[{entity, outcomes}]} */
    push: ops => call(PAIR_ROUTES.push, { ops }, 'WRITE'),
    refresh: () => tryRefresh()
  }
}
