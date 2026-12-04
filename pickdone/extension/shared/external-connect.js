// One-click desktop connect (loopback handshake, 2026-12-04 redesign): the PickDone
// desktop app serves a handshake page on its local capture door (GET /connect?n=...).
// That page fetches the door's endpoint + access key from the SAME origin
// (GET /connect/token, nonce-protected) and sends them to THIS extension via
// chrome.runtime.sendMessage('<fixed id>', { type: 'pd-capture-connect', endpoint, key }).
// externally_connectable in manifest.json admits ONLY http://127.0.0.1/* and
// http://localhost/*, so a web page on the loopback is the only possible sender.
//
// Fail-closed by construction: the message shape is validated, the endpoint must pass
// validateCaptureEndpoint (loopback, /capture path), the key must be 48-hex, and the
// pair is VERIFIED with an authenticated request against the door itself
// (shared/door-probe.js probeDoor) before anything is stored. A wrong or foreign
// pair is rejected and nothing touches chrome.storage.local.
//
// Pure ESM, chrome-free where possible (unit-tested in Node like the sibling modules).

import { validateCaptureEndpoint } from './endpoint-contract.js'

export const CONNECT_MESSAGE_TYPE = 'pd-capture-connect'
const KEY_RE = /^[0-9a-f]{48}$/

/**
 * Access-key shape check shared by the external-connect handshake and the popup's manual
 * field: exactly 48 lowercase hex chars (the desktop mints crypto.randomBytes(24) hex).
 * @param {string} key
 * @returns {boolean}
 */
export function isValidAccessKey (key) {
  return typeof key === 'string' && KEY_RE.test(key)
}

/**
 * The sender must be a plain web page on the loopback: http://127.0.0.1:<port>/... or
 * http://localhost:<port>/... . externally_connectable already restricts this at the
 * browser level; the check stays here as defense in depth (a compromised/odd sender
 * shape is refused before any message field is read).
 */
export function isLoopbackPageSender (sender) {
  if (!sender || typeof sender.url !== 'string') return false
  let url
  try { url = new URL(sender.url) } catch { return false }
  if (url.protocol !== 'http:') return false
  const host = url.hostname.toLowerCase()
  if (host !== '127.0.0.1' && host !== 'localhost') return false
  // sender.origin (when the browser provides it) must agree with the URL's origin.
  if (typeof sender.origin === 'string' && sender.origin !== url.origin) return false
  return true
}

/**
 * Validate the wire shape { type:'pd-capture-connect', endpoint, key }. Returns
 * { ok:true, endpoint, key } with the NORMALIZED loopback endpoint, or
 * { ok:false, error } with a user-facing message.
 */
export function parseConnectRequest (msg) {
  if (!msg || typeof msg !== 'object' || msg.type !== CONNECT_MESSAGE_TYPE) {
    return { ok: false, error: 'Unknown message type.' }
  }
  const key = typeof msg.key === 'string' ? msg.key.trim() : ''
  if (!KEY_RE.test(key)) return { ok: false, error: 'Invalid access key format.' }
  let endpoint
  try {
    endpoint = validateCaptureEndpoint(msg.endpoint)
  } catch (e) {
    return { ok: false, error: 'Invalid endpoint (' + e.message + ')' }
  }
  return { ok: true, endpoint, key }
}

/**
 * Prove the endpoint+key pair actually opens the door: an authenticated GET /tasks
 * through the existing probeDoor helper. The 401 gate runs BEFORE the lock gate on the
 * server, so both 'ok' (200) and 'locked' (423) answers prove key possession; every
 * other state (auth-error / disabled / foreign / port-moved / unreachable) rejects.
 * @returns {{ok:true} | {ok:false, error:string}}
 */
export async function verifyPair (endpoint, key, probeDoor) {
  if (typeof probeDoor !== 'function') return { ok: false, error: 'probe helper unavailable' }
  const r = await probeDoor(endpoint, { apiKey: key })
  if (r && (r.state === 'ok' || r.state === 'locked')) return { ok: true }
  const reason = (r && r.message) ? r.message : 'The PickDone desktop did not accept the connection info.'
  return { ok: false, error: reason }
}

/**
 * The onMessageExternal handler body. deps (storage / probeDoor) are injected so the
 * whole flow is driven in Node tests without chrome.
 * @returns {Promise<{ok:true} | {ok:false, error:string}>}
 */
export async function handleExternalConnectMessage (msg, sender, deps = {}) {
  if (!isLoopbackPageSender(sender)) return { ok: false, error: 'Sender is not a loopback page.' }
  const parsed = parseConnectRequest(msg)
  if (!parsed.ok) return { ok: false, error: parsed.error }
  let verdict
  try {
    verdict = await verifyPair(parsed.endpoint, parsed.key, deps.probeDoor)
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) }
  }
  if (!verdict.ok) return { ok: false, error: verdict.error }
  // Persist ONLY after verification passed — exactly the keys the service worker and
  // popup already read for the manual path.
  try {
    await deps.storage.set({ pdCaptureEndpoint: parsed.endpoint, pdCaptureKey: parsed.key })
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) }
  }
  return { ok: true }
}
