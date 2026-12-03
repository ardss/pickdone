/**
 * Pure validation/normalization helpers for the self-hosted relay settings sub-block
 * (SyncAdvancedDrawer.vue "Self-hosted relay"). The endpoint rule REUSES the shared
 * client-side gate (shared/cross-platform/client-sdk.mjs isAllowedSyncEndpoint — the same
 * rule the phone/web clients enforce): https is always allowed, cleartext http only for
 * loopback / private-RFC1918-LAN / .local hosts. The main process re-validates every field
 * in relayConfigure/enable (defense in depth) — these helpers only gate the UI round-trip.
 * Kept dependency-free of Vue so unit tests can import it directly.
 */
import { isAllowedSyncEndpoint, normalizeEndpoint } from '../../../../shared/cross-platform/client-sdk.mjs'

/** Mirrors src/main/sync/relay-adapter.js ACCOUNT_RE (single semantic source, main re-checks). */
export const RELAY_ACCOUNT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

export const RELAY_TOKEN_MAX = 512

/** User-facing self-hosting docs (settings warning link). */
export const SELF_HOST_RELAY_DOCS_URL = 'https://pickdone.app/docs/sync/self-hosted-relay/'

/** Trim + strip trailing slashes (delegates to the shared normalizer). */
export function normalizeRelayEndpoint (raw) {
  return normalizeEndpoint(raw)
}

/** Loopback-only host test mirroring src/main/sync/relay-adapter.js isLoopbackBaseUrl. */
export function isLoopbackRelayHost (rawUrl) {
  let parsed
  try { parsed = new URL(normalizeRelayEndpoint(rawUrl)) } catch { return false }
  const h = (parsed.hostname || '').toLowerCase().replace(/^\[|\]$/g, '')
  return h === '127.0.0.1' || h === 'localhost' || h === '::1'
}

/**
 * Validate one endpoint string. Returns {ok, errorKey?} — errorKey is an i18n key in the
 * sync.* namespace. loopbackOnly (adapter status) means this build refuses non-loopback
 * relays unless the app was started with TODO_RELAY_ALLOW_REMOTE=1, so a public endpoint
 * gets the dedicated gate message instead of a generic scheme error.
 */
export function validateRelayEndpoint (raw, { loopbackOnly = false } = {}) {
  const url = normalizeRelayEndpoint(raw)
  if (!url) return { ok: false, errorKey: 'sync.relayErrEndpoint' }
  let parsed
  try { parsed = new URL(url) } catch { return { ok: false, errorKey: 'sync.relayErrEndpoint' } }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return { ok: false, errorKey: 'sync.relayErrEndpoint' }
  // Shared cleartext rule: public hosts MUST use https
  if (!isAllowedSyncEndpoint(url)) return { ok: false, errorKey: 'sync.relayErrHttpPublic' }
  // Production gate: this build only reaches loopback relays without the env unlock
  if (loopbackOnly && !isLoopbackRelayHost(url)) return { ok: false, errorKey: 'sync.relayErrRemoteGate' }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return { ok: false, errorKey: 'sync.relayErrEndpoint' }
  return { ok: true, errorKey: '' }
}

/** Validate the account id (same charset the relay schema and adapter accept). */
export function validateRelayAccount (raw) {
  const account = String(raw || '').trim()
  if (!RELAY_ACCOUNT_RE.test(account)) return { ok: false, errorKey: 'sync.relayErrAccount' }
  return { ok: true, errorKey: '' }
}

/** Validate the optional enrollment/registration token. */
export function validateRelayToken (raw) {
  const token = String(raw == null ? '' : raw).trim()
  if (token.length > RELAY_TOKEN_MAX) return { ok: false, errorKey: 'sync.relayErrToken' }
  return { ok: true, errorKey: '' }
}

/**
 * Whole-form validation for the drawer's Save button. Checks in field order so the first
 * error the user meets is the one reported.
 */
export function validateRelayForm ({ endpoint, account, token } = {}, opts = {}) {
  const checks = [
    validateRelayEndpoint(endpoint, opts),
    validateRelayAccount(account),
    validateRelayToken(token)
  ]
  const first = checks.find(r => !r.ok)
  return first || { ok: true, errorKey: '' }
}
