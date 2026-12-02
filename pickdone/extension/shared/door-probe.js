// J3 sentinel (qa-r7 P1): the 7789 port-conflict and door-state diagnostics must be USER-VISIBLE.
// The desktop capture door stamps every answer with `X-PickDone-Door: 1` and
// `X-PickDone-Port: <actualPort>`. This module classifies a probe against the door and
// returns the exact user-facing state + message (connected, locked 423, disabled 503,
// auth-error 401, port-moved, foreign, or unreachable). Pure ESM, chrome-free, unit-tested in Node.
import { KEY_HEADER } from './deliver.js'

export const DOOR_HEADER = 'x-pickdone-door'
export const PORT_HEADER = 'x-pickdone-port'

const portOf = endpoint => {
  try { return Number(new URL(endpoint).port) || 80 } catch { return 0 }
}

function normalizeHeaders (raw = {}) {
  const out = {}
  if (raw && typeof raw.forEach === 'function') {
    raw.forEach((v, k) => { out[String(k).toLowerCase()] = v })
    return out
  }
  for (const [k, v] of Object.entries(raw || {})) {
    out[String(k).toLowerCase()] = v
  }
  return out
}

/**
 * @param {{endpoint: string, error?: Error, status?: number, headers?: object, hasKey?: boolean}} probe
 *   exactly one of error/status: a fetch rejection (door absent) or a completed HTTP answer.
 * @returns {{state: 'ok'|'locked'|'disabled'|'auth-error'|'unreachable'|'foreign'|'port-moved', port: number, status: number|null, message: string, bad: boolean}}
 */
export function classifyDoorProbe ({ endpoint, error, status, headers = {}, hasKey } = {}) {
  const endpointPort = portOf(endpoint)
  if (error) {
    return {
      state: 'unreachable',
      port: endpointPort,
      status: null,
      bad: true,
      message: 'PickDone desktop is not reachable at ' + endpoint +
        '. Start PickDone to sync automatically — new captures will stay safely queued locally.'
    }
  }
  const h = normalizeHeaders(headers)
  const door = String(h[DOOR_HEADER] || '') === '1'
  if (!door) {
    return {
      state: 'foreign',
      port: endpointPort,
      status: status ?? null,
      bad: true,
      message: 'Port ' + endpointPort + ' on 127.0.0.1 is occupied by another program (not PickDone), ' +
        'or an outdated PickDone build is answering. Open PickDone Settings -> Capture to verify the ' +
        'actual door address, update the address below, and retry.'
    }
  }
  const doorPort = Number(h[PORT_HEADER])
  if (Number.isFinite(doorPort) && doorPort > 0 && doorPort !== endpointPort) {
    return {
      state: 'port-moved',
      port: doorPort,
      status: status ?? null,
      bad: true,
      message: 'PickDone is listening on port ' + doorPort +
        ' (port ' + endpointPort + ' was busy at startup). ' +
        'Switch the capture address to http://127.0.0.1:' + doorPort + '/capture and retry.'
    }
  }
  const port = (Number.isFinite(doorPort) && doorPort > 0) ? doorPort : endpointPort
  if (status === 503) {
    return {
      state: 'disabled',
      port,
      status: 503,
      bad: true,
      message: 'Capture endpoint is disabled (port ' + port + '). Enable it in PickDone Settings -> Capture.'
    }
  }
  if (status === 423) {
    return {
      state: 'locked',
      port,
      status: 423,
      bad: true,
      message: 'PickDone desktop is locked (port ' + port + '). Unlock PickDone to receive captures.'
    }
  }
  if (status === 401 && typeof hasKey === 'boolean') {
    return {
      state: 'auth-error',
      port,
      status: 401,
      bad: true,
      message: hasKey
        ? 'Invalid access key (HTTP 401). Re-copy the key from PickDone Settings -> Capture.'
        : 'Access key required (HTTP 401). Paste your key from PickDone Settings -> Capture.'
    }
  }
  return {
    state: 'ok',
    port,
    status: status ?? 200,
    bad: false,
    message: 'Connected to PickDone desktop on port ' + port + '.'
  }
}

/**
 * Probe the door from an extension page (popup / options).
 * Sends GET /tasks with X-PickDone-Key when provided so the server's real gate order
 * (503 disabled -> 401 auth -> 423 locked -> 200 connected) is surfaced directly to the user.
 *
 * Accepts either:
 *   probeDoor(endpoint, fetchImpl?, opts?)
 *   probeDoor(endpoint, { apiKey?, fetchImpl? })
 */
export async function probeDoor (endpoint, fetchOrOpts = undefined, maybeOpts = undefined) {
  let fetchImpl = (u, i) => fetch(u, i)
  let opts = {}
  if (typeof fetchOrOpts === 'function') {
    fetchImpl = fetchOrOpts
    opts = maybeOpts || {}
  } else if (fetchOrOpts && typeof fetchOrOpts === 'object') {
    opts = fetchOrOpts
    if (typeof opts.fetchImpl === 'function') fetchImpl = opts.fetchImpl
  }
  const apiKey = typeof opts.apiKey === 'string' ? opts.apiKey.trim() : ''
  const captureUrl = String(endpoint || '')
  const probeUrl = captureUrl.replace(/\/capture$/, '/tasks')
  try {
    // Security: verify X-PickDone-Door: 1 via unauthenticated OPTIONS /capture BEFORE sending
    // X-PickDone-Key so a foreign process sitting on port 7789 never receives the user's key.
    if (apiKey) {
      const pre = await fetchImpl(captureUrl, { method: 'OPTIONS' })
      const preHeaders = normalizeHeaders(pre.headers)
      if (preHeaders['x-pickdone-door'] !== '1') {
        return classifyDoorProbe({ endpoint, status: pre.status, headers: preHeaders, hasKey: true })
      }
    }
    const res = apiKey
      ? await fetchImpl(probeUrl, { method: 'GET', headers: { [KEY_HEADER]: apiKey } })
      : await fetchImpl(probeUrl)
    const headers = normalizeHeaders(res.headers)
    return classifyDoorProbe({ endpoint, status: res.status, headers, hasKey: Boolean(apiKey) })
  } catch (e) {
    return classifyDoorProbe({ endpoint, error: e, hasKey: Boolean(apiKey) })
  }
}
