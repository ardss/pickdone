// Real HTTP transport for the desktop cross-platform bridge (Lane A contract, df9c4aae):
//   POST /crossplatform/pair    {challengeId, code, deviceId} -> {token, expiresAt, scope, csrfHeader}
//   POST /crossplatform/refresh {deviceId, messageId}         -> {token, expiresAt, scope, csrfHeader}
//   POST /crossplatform/pull    {deviceId, messageId, payload:{}}            (READ scope)
//   POST /crossplatform/push    {deviceId, messageId, payload:{ops:[...]}}   (WRITE scope)
//
// Backed by shared/cross-platform/client-sdk.mjs for durable session storage and automatic
// silent token refresh, while keeping the legacy pairDesktop / createBridgeClient exports
// backwards-compatible for existing tests and callers.

import {
  createCrossPlatformClient,
  DEFAULT_SESSION_KEY,
  normalizeEndpoint,
  buildConflictResolution
} from '../../../shared/cross-platform/client-sdk.mjs'

export const PAIR_ROUTES = {
  pair: '/crossplatform/pair',
  refresh: '/crossplatform/refresh',
  pull: '/crossplatform/pull',
  push: '/crossplatform/push'
}

export const WEB_SESSION_KEY = DEFAULT_SESSION_KEY
export { DEFAULT_SESSION_KEY, normalizeEndpoint, buildConflictResolution }

function buildPostJson(fetchImpl, onMeta) {
  return async (url, headers, body) => {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body)
    })
    let data = null
    try { data = await res.json() } catch { data = null }
    if (onMeta) onMeta(data)
    return { status: res.status, ok: res.ok, data }
  }
}

/** Normalize an SDK session or legacy credentials object into the unified web shape. */
export function normalizeCredentials(session, fallbackEndpoint = '') {
  if (!session) return null
  const csrfHeader = session.csrfHeader || session.csrf || ''
  const endpoint = normalizeEndpoint(session.endpoint || fallbackEndpoint)
  if (!session.token || !csrfHeader) return null
  return {
    endpoint,
    token: session.token,
    csrf: csrfHeader,
    csrfHeader,
    expiresAt: Number(session.expiresAt || 0),
    scope: session.scope || 'WRITE',
    deviceId: session.deviceId || ''
  }
}

/** One-shot pairing: exchange the one-time challenge issued by the desktop for scoped credentials. */
export async function pairDesktop({ baseUrl, challengeId, code, deviceId, fetchImpl = fetch, storage = null, storageKey = DEFAULT_SESSION_KEY }) {
  if (!baseUrl) throw new TypeError('baseUrl required')
  if (!challengeId || !deviceId || code == null) throw new TypeError('challengeId, code and deviceId required')
  const sdk = createCrossPlatformClient({
    postJson: buildPostJson(fetchImpl),
    storage,
    storageKey
  })
  const res = await sdk.pair({
    endpoint: baseUrl,
    challengeId,
    code: String(code),
    deviceId
  })
  if (!res.ok) {
    const reason = res.error && res.error !== 'pair_failed' ? res.error : ('HTTP ' + (res.status || 0))
    throw new Error('pairing failed: ' + reason)
  }
  return normalizeCredentials(res.session, baseUrl)
}

/**
 * Create a durable cross-platform sync client backed by shared/cross-platform/client-sdk.mjs.
 * Persists credentials in localStorage (by default when running in a browser) so pairing
 * survives tab close and silently refreshes expiring/expired tokens via POST /crossplatform/refresh.
 */
export function createDurableSyncClient({
  storage = typeof localStorage !== 'undefined' ? localStorage : null,
  storageKey = DEFAULT_SESSION_KEY,
  fetchImpl = fetch,
  now = Date.now,
  onSessionChange = null
} = {}) {
  let lastData = null
  const sdk = createCrossPlatformClient({
    postJson: buildPostJson(fetchImpl, data => { lastData = data }),
    storage,
    storageKey,
    now
  })

  function emit(session) {
    const normalized = normalizeCredentials(session)
    if (typeof onSessionChange === 'function') onSessionChange(normalized)
    return normalized
  }

  function buildError(res, fallbackMsg) {
    const code = res.error || ('HTTP ' + (res.status || 0))
    const err = new Error(fallbackMsg || code)
    err.code = res.error
    err.status = res.status
    if (lastData && lastData.retryAfterMs != null) err.retryAfterMs = lastData.retryAfterMs
    return err
  }

  return {
    async loadSession() {
      const s = await sdk.loadSession()
      return emit(s)
    },
    getSession() {
      return normalizeCredentials(sdk.getSession())
    },
    async saveSession(session) {
      const normalized = normalizeCredentials(session)
      await sdk.saveSession(normalized ? {
        endpoint: normalized.endpoint,
        deviceId: normalized.deviceId,
        token: normalized.token,
        expiresAt: normalized.expiresAt,
        scope: normalized.scope,
        csrfHeader: normalized.csrfHeader
      } : null)
      return emit(sdk.getSession())
    },
    async clearSession() {
      await sdk.clearSession()
      return emit(null)
    },
    async pair({ baseUrl, endpoint, challengeId, code, deviceId }) {
      const target = baseUrl || endpoint
      if (!target) throw new TypeError('baseUrl required')
      if (!challengeId || !deviceId || code == null) throw new TypeError('challengeId, code and deviceId required')
      lastData = null
      const res = await sdk.pair({ endpoint: target, challengeId, code: String(code), deviceId })
      if (!res.ok) {
        const reason = res.error && res.error !== 'pair_failed' ? res.error : ('HTTP ' + (res.status || 0))
        throw new Error('pairing failed: ' + reason)
      }
      return emit(res.session)
    },
    async refresh() {
      lastData = null
      const res = await sdk.refresh()
      emit(sdk.getSession())
      if (!res.ok) throw buildError(res)
      return normalizeCredentials(res.session)
    },
    async pull() {
      const cur = await sdk.loadSession()
      if (!cur || !cur.token || !cur.csrfHeader || !cur.expiresAt) {
        throw new Error('Pairing credentials required — pair with the desktop first')
      }
      const wasExpired = cur.expiresAt <= now()
      lastData = null
      const res = await sdk.pull()
      emit(sdk.getSession())
      if (!res.ok) {
        if (wasExpired && (!sdk.getSession() || sdk.getSession().expiresAt <= now())) {
          const err = new Error('Pairing token expired — pair again with the desktop')
          err.code = res.error || 'token_expired'
          err.status = res.status || 401
          throw err
        }
        throw buildError(res)
      }
      return res.result
    },
    async push(ops) {
      const cur = await sdk.loadSession()
      if (!cur || !cur.token || !cur.csrfHeader || !cur.expiresAt) {
        throw new Error('Pairing credentials required — pair with the desktop first')
      }
      if (cur.scope !== 'WRITE') {
        throw new Error('WRITE scope required — ask the desktop for a write-scoped pairing')
      }
      const wasExpired = cur.expiresAt <= now()
      lastData = null
      const res = await sdk.push(ops)
      emit(sdk.getSession())
      if (!res.ok) {
        if (wasExpired && (!sdk.getSession() || sdk.getSession().expiresAt <= now())) {
          const err = new Error('Pairing token expired — pair again with the desktop')
          err.code = res.error || 'token_expired'
          err.status = res.status || 401
          throw err
        }
        throw buildError(res)
      }
      return res.result
    }
  }
}

export function createBridgeClient({
  baseUrl,
  credentials,
  deviceId,
  fetchImpl = fetch,
  now = Date.now,
  storage = null,
  storageKey = DEFAULT_SESSION_KEY,
  onSessionChange = null
}) {
  if (!baseUrl) throw new TypeError('baseUrl required')
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl required')
  if (!deviceId) throw new TypeError('deviceId required')

  const durable = createDurableSyncClient({ storage, storageKey, fetchImpl, now, onSessionChange })
  const normalized = normalizeCredentials(
    credentials ? { ...credentials, deviceId: credentials.deviceId || deviceId } : null,
    baseUrl
  )
  let seeded = false

  async function ensureSeeded() {
    if (seeded) return
    seeded = true
    if (normalized) {
      await durable.saveSession(normalized)
    }
  }

  return {
    getSession: () => durable.getSession() || normalized,
    /** Refresh the current session token via POST /crossplatform/refresh. */
    refresh: async () => {
      await ensureSeeded()
      return durable.refresh()
    },
    /** Full desktop snapshot -> {entities:{todos,categories,work_episodes,...}, projectsV2, pulledAt} */
    pull: async () => {
      await ensureSeeded()
      return durable.pull()
    },
    /** ops: [{entity, rows:[dto]}] (1..500 rows per op) -> {results:[{entity, outcomes}]} */
    push: async ops => {
      await ensureSeeded()
      return durable.push(ops)
    }
  }
}
