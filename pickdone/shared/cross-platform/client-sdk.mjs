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
const DEFAULT_REQUEST_TIMEOUT_MS = 12_000

function defaultMsgId () {
  return `m_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
}

export function normalizeEndpoint (url) {
  return String(url || '').trim().replace(/\/+$/, '')
}

/**
 * Only allow cleartext http:// to loopback or private RFC 1918 LAN / .local hosts.
 * Any public internet host MUST use https:// so capability tokens never cross the open web in cleartext.
 */
export function isAllowedSyncEndpoint (rawUrl) {
  let parsed
  try {
    parsed = new URL(normalizeEndpoint(rawUrl))
  } catch {
    return false
  }
  if (parsed.protocol === 'https:') return true
  if (parsed.protocol !== 'http:') return false
  const host = (parsed.hostname || '').toLowerCase().replace(/^\[|\]$/g, '')
  if (!host) return false
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.local')) return true
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!ipv4) return false
  const a = Number(ipv4[1])
  const b = Number(ipv4[2])
  const c = Number(ipv4[3])
  const d = Number(ipv4[4])
  if ([a, b, c, d].some(n => n < 0 || n > 255)) return false
  if (a === 10) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 127) return true
  return false
}

/**
 * Parse a pairing input pasted or scanned from Desktop.
 * Accepts BOTH:
 *   1. Compact URI: pickdone://pair?e=<endpoint>&c=<challengeId>&k=<6digits>&d=<deviceId>
 *   2. JSON bundle: {"endpoint":"http://...","challengeId":"...","code":"123456","deviceId":"..."}
 * Tolerates surrounding whitespace and accidental markdown fences.
 */
export function parsePairingInput (raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()
  if (!cleaned) return { ok: false, error: 'invalid_payload' }

  // 1. Compact URI (QR / short link): pickdone://pair?e=...&c=...&k=...&d=...
  if (/^pickdone:\/\/pair\b/i.test(cleaned)) {
    try {
      const u = new URL(cleaned)
      const challengeId = (u.searchParams.get('c') || u.searchParams.get('challengeId') || '').trim()
      const code = (u.searchParams.get('k') || u.searchParams.get('code') || '').trim()
      const deviceId = (u.searchParams.get('d') || u.searchParams.get('deviceId') || '').trim()
      const endpoint = normalizeEndpoint(u.searchParams.get('e') || u.searchParams.get('endpoint') || '')
      if (!challengeId || !code || !deviceId) return { ok: false, error: 'invalid_payload' }
      return { ok: true, endpoint, challengeId, code, deviceId }
    } catch {
      return { ok: false, error: 'invalid_payload' }
    }
  }

  // 2. JSON bundle
  try {
    const obj = JSON.parse(cleaned)
    if (!obj || typeof obj !== 'object') return { ok: false, error: 'invalid_payload' }
    const challengeId = String(obj.challengeId || obj.c || '').trim()
    const code = obj.code != null ? String(obj.code).trim() : (obj.k != null ? String(obj.k).trim() : '')
    const deviceId = String(obj.deviceId || obj.d || '').trim()
    const endpoint = normalizeEndpoint(obj.endpoint || obj.url || obj.e || '')
    if (!challengeId || !code || !deviceId) return { ok: false, error: 'invalid_payload' }
    return { ok: true, endpoint, challengeId, code, deviceId }
  } catch {
    if (/^\d{6}$/.test(cleaned)) {
      return { ok: true, endpoint: '', challengeId: '', code: cleaned, deviceId: '' }
    }
    return { ok: false, error: 'invalid_payload' }
  }
}

/**
 * Translate machine error codes from the desktop bridge or transport layer into clear,
 * actionable user copy (zh-CN / en-US).
 */
export function describeSyncError (codeOrMessage, locale = 'zh-CN') {
  const isZh = /^zh/i.test(String(locale || ''))
  const raw = String(codeOrMessage || '').trim()
  const key = raw.replace(/^pairing failed:\s*/i, '').trim()
  const zh = {
    app_locked: '桌面端处于锁屏状态，请先在电脑上解锁 PickDone 后重试。',
    token_revoked: '此设备已在桌面端被断开连接，请重新配对。',
    token_expired: '同步凭证已过期，请重新配对。',
    token_bad_scope: '此设备当前为「只读」权限，无法上传改动；请在桌面端「同步与设备」中切换为「可读写」。',
    origin_rejected: '桌面端拒绝了当前网页来源，请确认连接地址正确或使用桌面端提供的配对信息。',
    challenge_expired: '配对码已过期，请在桌面端重新点击「添加设备」生成新的配对码。',
    challenge_burned: '该配对码已被使用或失效，请在桌面端生成新的配对码。',
    challenge_bad_code: '配对码不正确，请核对桌面端显示的 6 位数字。',
    challenge_throttled: '连续输错次数过多，当前配对码已锁定，请在桌面端重新生成。',
    challenge_unknown: '配对码无效或桌面端已重启，请在桌面端重新生成。',
    rate_limited: '操作过于频繁，请稍等一分钟后再试。',
    network_timeout: '连接桌面端超时：请确认两台设备在同一 Wi-Fi，桌面端已打开且开启了同步，并检查防火墙放行。',
    network_unreachable: '无法连接到桌面端：请确认桌面端正在运行、与当前设备在同一局域网，且地址无误。',
    cleartext_public_host_blocked: '出于安全限制，仅允许局域网或本机使用 HTTP；公网地址必须使用 HTTPS。',
    endpoint_required: '缺少桌面端连接地址：请直接粘贴桌面端「复制配对信息」的完整内容，或手动填写电脑地址。',
    not_paired: '尚未与桌面端配对，请先粘贴配对信息完成连接。',
    invalid_payload: '配对信息格式无效，请从桌面端「设置 → 同步与设备 → 添加设备」完整复制后粘贴。'
  }
  const en = {
    app_locked: 'Desktop PickDone is locked. Unlock it on your computer and try again.',
    token_revoked: 'This device was disconnected on the desktop. Pair again to reconnect.',
    token_expired: 'Sync session expired. Pair again on your desktop to reconnect.',
    token_bad_scope: 'This device is set to Read-only. Switch it to Read & write in desktop Sync & Devices to push changes.',
    origin_rejected: 'Desktop rejected this browser origin. Check your desktop sync settings or use an allowed origin.',
    challenge_expired: 'Pairing code expired. Click "Add device" on your desktop to generate a fresh code.',
    challenge_burned: 'This pairing code was already used. Generate a new code on your desktop.',
    challenge_bad_code: 'Incorrect pairing code. Check the 6-digit code shown on your desktop.',
    challenge_throttled: 'Too many wrong attempts. This pairing code is locked — generate a new one on your desktop.',
    challenge_unknown: 'Pairing code not found (desktop may have restarted). Generate a fresh code on your desktop.',
    rate_limited: 'Too many requests. Wait a minute and try again.',
    network_timeout: 'Connection to desktop timed out. Make sure both devices are on the same Wi-Fi, desktop PickDone is open with Sync on, and the firewall allows it.',
    network_unreachable: 'Cannot reach desktop PickDone. Check that it is running on the same Wi-Fi and the address is correct.',
    cleartext_public_host_blocked: 'For security, HTTP is only allowed on your local network or this device. Public hosts require HTTPS.',
    endpoint_required: 'Desktop address is missing. Paste the full pairing bundle from desktop or enter the desktop address.',
    not_paired: 'Not connected to desktop yet. Paste the pairing info from desktop first.',
    invalid_payload: 'Invalid pairing info. Copy the complete pairing info from Desktop → Settings → Sync & Devices → Add device.'
  }
  const table = isZh ? zh : en
  if (table[key]) return table[key]
  if (/failed to fetch|networkerror|load failed|err_connection|econnrefused|ehostunreach/i.test(raw)) {
    return table.network_unreachable
  }
  if (/timeout|aborted/i.test(raw)) return table.network_timeout
  return raw || (isZh ? '同步失败，请稍后重试。' : 'Sync failed. Please try again.')
}

async function defaultPostJson (url, headers, body, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      redirect: 'error',
      ...(controller ? { signal: controller.signal } : {})
    })
    let data = null
    try { data = await res.json() } catch { data = null }
    return { status: res.status, ok: res.ok, data }
  } catch (err) {
    if (err && err.name === 'AbortError') {
      return { status: 0, ok: false, data: { error: 'network_timeout' } }
    }
    return { status: 0, ok: false, data: { error: 'network_unreachable' } }
  } finally {
    if (timer) clearTimeout(timer)
  }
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

  function resolveExpiry (data, fallback = 0) {
    if (data && Number.isFinite(Number(data.expiresInMs)) && Number(data.expiresInMs) > 0) {
      return now() + Number(data.expiresInMs)
    }
    return (data && Number(data.expiresAt)) || fallback
  }

  async function pair ({ endpoint, challengeId, code, deviceId }) {
    const base = normalizeEndpoint(endpoint)
    if (!base) return { ok: false, error: 'endpoint_required' }
    if (!isAllowedSyncEndpoint(base)) return { ok: false, error: 'cleartext_public_host_blocked' }
    const r = await postJson(`${base}/crossplatform/pair`, {}, { challengeId, code, deviceId })
    if (!r.ok || !r.data || !r.data.ok) {
      return { ok: false, status: r.status, error: (r.data && r.data.error) || 'pair_failed' }
    }
    const next = {
      endpoint: base,
      deviceId: r.data.deviceId || deviceId,
      token: r.data.token,
      expiresAt: resolveExpiry(r.data, 0),
      scope: r.data.scope || 'WRITE',
      csrfHeader: r.data.csrfHeader
    }
    await saveSession(next)
    return { ok: true, session: next }
  }

  async function refresh () {
    const cur = await loadSession()
    if (!cur) return { ok: false, error: 'not_paired' }
    if (!isAllowedSyncEndpoint(cur.endpoint)) return { ok: false, error: 'cleartext_public_host_blocked' }
    const r = await postJson(
      `${cur.endpoint}/crossplatform/refresh`,
      {
        Authorization: `Bearer ${cur.token}`,
        'X-PickDone-Request': cur.csrfHeader
      },
      { deviceId: cur.deviceId, messageId: defaultMsgId() }
    )
    if (!r.ok || !r.data || !r.data.ok || typeof r.data.token !== 'string' || !r.data.token) {
      const err = (r.data && r.data.error) || 'refresh_failed'
      if (err === 'token_revoked') await clearSession()
      return { ok: false, status: r.status, error: err }
    }
    const next = {
      ...cur,
      token: r.data.token,
      expiresAt: resolveExpiry(r.data, cur.expiresAt),
      scope: r.data.scope || cur.scope,
      csrfHeader: r.data.csrfHeader || cur.csrfHeader
    }
    await saveSession(next)
    return { ok: true, session: next }
  }

  async function authedPost (path, payload, retried = false) {
    let cur = await loadSession()
    if (!cur) return { ok: false, status: 401, error: 'not_paired' }
    if (!isAllowedSyncEndpoint(cur.endpoint)) return { ok: false, status: 0, error: 'cleartext_public_host_blocked' }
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
    // Live scope change (desktop upgraded READ->WRITE or downgraded WRITE->READ): refresh once
    // to learn the authoritative server scope; if upgraded to WRITE, retry transparently.
    if (!retried && r.status === 401 && err === 'token_bad_scope') {
      const ref = await refresh()
      if (ref.ok && ref.session && ref.session.scope === 'WRITE' && path === '/crossplatform/push') {
        return authedPost(path, payload, true)
      }
      return { ok: false, status: r.status, error: err }
    }
    if (r.status === 401 && err === 'token_revoked') {
      await clearSession()
    }
    if (!r.ok || !r.data || !r.data.ok) {
      return { ok: false, status: r.status, error: err || 'request_failed' }
    }
    // Detect desktop scope upgrade/downgrade on /pull immediately without waiting 24h for token expiry
    const remoteScope = r.data.result && r.data.result.effectiveScope
    if (!retried && remoteScope && remoteScope !== cur.scope) {
      await refresh()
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
