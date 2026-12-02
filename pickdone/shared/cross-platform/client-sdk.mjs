/**
 * Shared Cross-Platform Sync Client SDK (Single Source of Truth for Android & Web PWA).
 *
 * Unifies:
 *   - Durable session storage (endpoint, deviceId, token, expiresAt, csrfHeader, scope)
 *   - Automatic silent token refresh via POST /crossplatform/refresh (no 15-min sudden death)
 *   - Unified pull/push envelope marshaling & messageId generation
 *   - Shared 3-way conflict resolution helper (keep-local / take-remote / copy-both)
 *   - Canonical scheduledDay conversion (epoch-ms <-> YYYYMMDD)
 *
 * Pure ESM with zero browser/Capacitor hard imports: clients inject their transport
 * (`postJson(url, headers, body)`) and durable storage (`getItem` / `setItem` / `removeItem`).
 */

import { scheduledDayToEpochMs, epochMsToScheduledDay } from './dto.mjs'

export const DEFAULT_SESSION_KEY = 'pickdone.crossplatform.session.v1'
const REFRESH_MARGIN_MS = 5 * 60 * 1000

function defaultMsgId () {
  return `m_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
}

export function normalizeEndpoint (url) {
  return String(url || '').trim().replace(/\/+$/, '')
}

async function defaultPostJson (url, headers, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body)
  })
  let data = null
  try { data = await res.json() } catch { data = null }
  return { status: res.status, ok: res.ok, data }
}

/**
 * Create a shared cross-platform bridge client with persistent credentials and auto-refresh.
 * @param {object} opts
 *   postJson?: async (url, headers, body) => { status, ok, data }
 *   storage?:  { getItem(k), setItem(k, v), removeItem(k) } (sync or async)
 *   storageKey?: string
 *   now?: () => number
 */
export function createCrossPlatformClient (opts = {}) {
  const postJson = opts.postJson || defaultPostJson
  const storage = opts.storage || null
  const storageKey = opts.storageKey || DEFAULT_SESSION_KEY
  const now = opts.now || (() => Date.now())

  let session = null

  async function loadSession () {
    if (session) return session
    if (!storage) return null
    try {
      const raw = await storage.getItem(storageKey)
      if (!raw) return null
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
      if (parsed && parsed.endpoint && parsed.token && parsed.deviceId && parsed.csrfHeader) {
        session = parsed
        return session
      }
    } catch { /* corrupt stored session: treat as unpaired */ }
    return null
  }

  async function saveSession (next) {
    session = next
    if (!storage) return
    try {
      if (!next) await storage.removeItem(storageKey)
      else await storage.setItem(storageKey, JSON.stringify(next))
    } catch { /* storage quota/disabled: keep in memory */ }
  }

  async function clearSession () {
    await saveSession(null)
  }

  async function pair ({ endpoint, challengeId, code, deviceId }) {
    const base = normalizeEndpoint(endpoint)
    if (!base) return { ok: false, error: 'endpoint_required' }
    const r = await postJson(`${base}/crossplatform/pair`, {}, { challengeId, code, deviceId })
    if (!r.ok || !r.data || !r.data.ok) {
      return { ok: false, status: r.status, error: (r.data && r.data.error) || 'pair_failed' }
    }
    const next = {
      endpoint: base,
      deviceId: r.data.deviceId || deviceId,
      token: r.data.token,
      expiresAt: r.data.expiresAt || 0,
      scope: r.data.scope || 'WRITE',
      csrfHeader: r.data.csrfHeader
    }
    await saveSession(next)
    return { ok: true, session: next }
  }

  async function refresh () {
    const cur = await loadSession()
    if (!cur) return { ok: false, error: 'not_paired' }
    const r = await postJson(
      `${cur.endpoint}/crossplatform/refresh`,
      {
        Authorization: `Bearer ${cur.token}`,
        'X-PickDone-Request': cur.csrfHeader
      },
      { deviceId: cur.deviceId, messageId: defaultMsgId() }
    )
    if (!r.ok || !r.data || !r.data.ok) {
      const err = (r.data && r.data.error) || 'refresh_failed'
      if (err === 'token_revoked') await clearSession()
      return { ok: false, status: r.status, error: err }
    }
    const next = {
      ...cur,
      token: r.data.token,
      expiresAt: r.data.expiresAt || cur.expiresAt,
      scope: r.data.scope || cur.scope,
      csrfHeader: r.data.csrfHeader || cur.csrfHeader
    }
    await saveSession(next)
    return { ok: true, session: next }
  }

  async function authedPost (path, payload, retried = false) {
    let cur = await loadSession()
    if (!cur) return { ok: false, status: 401, error: 'not_paired' }
    if (!retried && cur.expiresAt && cur.expiresAt - now() < REFRESH_MARGIN_MS) {
      const ref = await refresh()
      if (ref.ok) cur = ref.session
    }
    const r = await postJson(
      `${cur.endpoint}${path}`,
      {
        Authorization: `Bearer ${cur.token}`,
        'X-PickDone-Request': cur.csrfHeader
      },
      { deviceId: cur.deviceId, messageId: defaultMsgId(), payload }
    )
    const err = r.data && r.data.error
    if (!retried && r.status === 401 && err === 'token_expired') {
      const ref = await refresh()
      if (ref.ok) return authedPost(path, payload, true)
    }
    if (r.status === 401 && err === 'token_revoked') {
      await clearSession()
    }
    if (!r.ok || !r.data || !r.data.ok) {
      return { ok: false, status: r.status, error: err || 'request_failed' }
    }
    return { ok: true, status: r.status, result: r.data.result, replay: !!r.data.replay }
  }

  function pull () {
    return authedPost('/crossplatform/pull', {})
  }

  function push (ops) {
    return authedPost('/crossplatform/push', { ops })
  }

  return {
    getSession: () => session,
    loadSession,
    saveSession,
    clearSession,
    pair,
    refresh,
    pull,
    push
  }
}

/**
 * Shared 3-way conflict resolution helper (keep-local | take-remote | keep-both).
 * Returns the concrete mutation plan `{ saveLocal, pushRows }` for mobile/web callers.
 */
export function buildConflictResolution (conflict, choice, now = Date.now()) {
  const local = conflict && conflict.local ? { ...conflict.local } : null
  const remote = conflict && conflict.remote ? { ...conflict.remote } : null
  if (choice === 'take-remote' && remote) {
    return { saveLocal: [remote], pushRows: [] }
  }
  if (choice === 'keep-local' && local) {
    const bumped = { ...local, updatedAt: Math.max(now, (remote && remote.updatedAt || 0) + 1) }
    return { saveLocal: [bumped], pushRows: [bumped] }
  }
  if (choice === 'keep-both' && local && remote) {
    const copyId = `${local.taskId || local.id || 'task'}_copy_${now.toString(36)}`
    const copy = {
      ...local,
      id: copyId,
      taskId: copyId,
      title: `${local.title || local.content || ''} (copy)`.trim(),
      content: `${local.title || local.content || ''} (copy)`.trim(),
      createdAt: now,
      updatedAt: now
    }
    return { saveLocal: [remote, copy], pushRows: [copy] }
  }
  return { saveLocal: [], pushRows: [] }
}

export { scheduledDayToEpochMs, epochMsToScheduledDay }
