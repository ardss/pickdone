// PickDone capture extension — the delivery primitive.
// Chrome-free pure ESM (deps injected): the MV3 service worker wires it to chrome.storage,
// unit tests stub fetch. Every delivery POST carries the X-PickDone-Key handshake header
// read from where the user pasted the access key; without a stored key the header is simply
// omitted and the desktop server answers 401 (fail closed) — the queue then backs off.

export const KEY_HEADER = 'X-PickDone-Key'
export { DEFAULT_CAPTURE_ENDPOINT as DEFAULT_DELIVER_ENDPOINT } from './endpoint-contract.js'

export const DELIVERY_CODES = Object.freeze({
  LOCKED: 'LOCKED',
  DISABLED: 'DISABLED',
  AUTH_ERROR: 'AUTH_ERROR',
  HTTP_ERROR: 'HTTP_ERROR'
})

/**
 * Classify a non-OK HTTP status from the PickDone desktop capture door.
 * @param {number} status
 * @returns {{ code: string, detail: string }}
 */
export function classifyDeliveryStatus (status) {
  if (status === 423) {
    return { code: DELIVERY_CODES.LOCKED, detail: 'PickDone desktop is locked' }
  }
  if (status === 503) {
    return { code: DELIVERY_CODES.DISABLED, detail: 'capture endpoint is disabled' }
  }
  if (status === 401) {
    return { code: DELIVERY_CODES.AUTH_ERROR, detail: 'missing or invalid access key' }
  }
  return { code: DELIVERY_CODES.HTTP_ERROR, detail: '' }
}

/**
 * @param {object} deps
 * @param {() => Promise<string>} deps.getEndpoint  the POST target URL
 * @param {() => Promise<string>} deps.getKey  the stored access key ('' when none)
 * @param {(url: string, init: object) => Promise<{ok: boolean, status: number, json?: () => Promise<any>}>} [deps.fetchImpl]
 */
export function createDeliver ({ getEndpoint, getKey, fetchImpl = (u, i) => fetch(u, i) }) {
  return async function deliver (payload) {
    const endpoint = await getEndpoint()
    const headers = { 'Content-Type': 'application/json' }
    const key = await getKey()
    if (key) headers[KEY_HEADER] = key
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload)
    })
    if (!res.ok) {
      const { code, detail } = classifyDeliveryStatus(res.status)
      let serverError = ''
      if (typeof res.json === 'function') {
        try {
          const body = await res.json()
          if (body && typeof body.error === 'string') serverError = body.error
        } catch { /* ignore non-JSON error bodies */ }
      }
      const suffix = detail || serverError
      const err = new Error(suffix ? `delivery failed: HTTP ${res.status} (${suffix})` : `delivery failed: HTTP ${res.status}`)
      err.status = res.status
      err.code = code
      err.serverError = serverError || null
      throw err
    }
  }
}
