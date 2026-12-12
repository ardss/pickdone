import { Capacitor, CapacitorHttp } from '@capacitor/core'
import { isAllowedSyncEndpoint } from '../../../shared/cross-platform/client-sdk.mjs'

// The browser/PWA must keep fetch() and its browser Origin/CORS enforcement.
// The Capacitor Android/iOS runtime uses native HTTP, avoiding WebView
// mixed-content blocking when an explicitly paired local desktop uses HTTP.
// Never follow redirects: a scoped bearer token must never leak to a new host.
// Cleartext http:// is restricted strictly to loopback and private RFC 1918 LAN hosts.
export function createBridgeFetch ({
  isNative = () => Capacitor.isNativePlatform(),
  nativeRequest = options => CapacitorHttp.request(options),
  webFetch = (url, options) => fetch(url, options)
} = {}) {
  return async function bridgeFetch (url, options = {}) {
    if (!isAllowedSyncEndpoint(url)) {
      return {
        ok: false,
        status: 0,
        json: async () => ({ ok: false, error: 'cleartext_public_host_blocked' })
      }
    }
    if (!isNative()) {
      const controller = typeof AbortController !== 'undefined' && !options.signal ? new AbortController() : null
      const timer = controller ? setTimeout(() => controller.abort(), 12_000) : null
      try {
        const nextOpts = { redirect: 'error', ...options, ...(controller ? { signal: controller.signal } : {}) }
        return await webFetch(url, nextOpts)
      } catch (err) {
        const code = err && err.name === 'AbortError' ? 'network_timeout' : 'network_unreachable'
        return { ok: false, status: 0, json: async () => ({ ok: false, error: code }) }
      } finally {
        if (timer) clearTimeout(timer)
      }
    }

    const data = typeof options.body === 'string'
      ? JSON.parse(options.body)
      : options.body
    let result
    try {
      result = await nativeRequest({
        url,
        method: options.method || 'GET',
        headers: options.headers || {},
        ...(data !== undefined ? { data } : {}),
        connectTimeout: 12000,
        readTimeout: 15000,
        disableRedirects: true
      })
    } catch (err) {
      const msg = String(err && err.message || '')
      const code = /timeout/i.test(msg) ? 'network_timeout' : 'network_unreachable'
      return { ok: false, status: 0, json: async () => ({ ok: false, error: code }) }
    }

    return {
      ok: result.status >= 200 && result.status < 300,
      status: result.status,
      json: async () => {
        if (typeof result.data === 'string') {
          try { return JSON.parse(result.data) } catch { return {} }
        }
        return result.data || {}
      }
    }
  }
}

export const bridgeFetch = createBridgeFetch()
