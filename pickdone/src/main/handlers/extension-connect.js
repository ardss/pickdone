'use strict'
/**
 * Extension-connect IPC channels (extensionConnect:*, 2026-12-04, loopback handshake
 * redesign) — the desktop settings surface for the one-click browser-extension connection.
 *
 *   extensionConnect:connect -> mints a one-time /connect nonce in the live capture-door
 *                              server and returns the loopback handshake URL
 *                              http://127.0.0.1:<port>/connect?n=<nonce> which the renderer
 *                              opens in the default browser (window.todoAPI.openExternal).
 *                              The page pairs the FIXED-id browser extension by handing it
 *                              the endpoint + key through the nonce-gated /connect/token —
 *                              the desktop itself never registers anything on the system.
 *   extensionConnect:status  -> { door: {enabled, endpoint, port}|null-shape, lastAuthAt }
 *                              for the settings section state.
 *
 * Dedicated channels, NOT todo-db:call rows (same precedent as crossplatform:* /
 * syncRelay:*), and every channel is MAIN-WINDOW-gated with the same sender-identity
 * discipline as relay-ipc.js. Responses carry NO secrets: the nonce in connectUrl is the
 * single-use handshake ticket by design, and status reports booleans + the loopback
 * endpoint — never the access key.
 */

const { makeSenderIsMain } = require('./shared')

function extensionConnectHandlers (ctx) {
  const { getMainWindow, log } = ctx
  if (typeof getMainWindow !== 'function') throw new TypeError('extensionConnectHandlers: getMainWindow() required')
  const senderIsMain = makeSenderIsMain(getMainWindow)

  const assertMainSender = e => {
    if (!e || !e.sender) throw new Error('forbidden: main window only')
    let ok = false
    try { ok = senderIsMain(e) === true } catch { ok = false }
    if (!ok) throw new Error('forbidden: main window only')
  }

  // Capture-endpoint facts. Tests inject everything through ctx.extensionConnectOverrides
  // (doorInfo / mintNonce / connectStatus) — the real db and server handle are closed under
  // unit tests and are never touched.
  const overrides = () => ctx.extensionConnectOverrides || {}
  const cap = () => {
    try { return require('../capture-endpoint') } catch (e) {
      if (log) log.warn('[extensionConnect] capture-endpoint read failed:', e && e.message)
      return null
    }
  }
  const doorInfo = () => {
    if (overrides().doorInfo !== undefined) return overrides().doorInfo // tests / DI
    const m = cap()
    try { return m ? m.currentDoorInfo() : null } catch (e) {
      if (log) log.warn('[extensionConnect] door info read failed:', e && e.message)
      return null
    }
  }
  const mintNonce = () => {
    if (overrides().mintNonce) return overrides().mintNonce() // tests / DI
    const m = cap()
    try { return m ? m.mintConnectNonce() : null } catch { return null }
  }

  return {
    'extensionConnect:connect': e => {
      assertMainSender(e)
      const door = doorInfo()
      if (!door || !door.endpoint) {
        return { ok: false, error: 'capture door is not running — enable it in Settings -> Connections', connectUrl: null }
      }
      const nonce = mintNonce()
      if (!nonce) return { ok: false, error: 'could not start the connect handshake', connectUrl: null }
      const connectUrl = String(door.endpoint).replace(/\/capture$/, '/connect') + '?n=' + encodeURIComponent(nonce)
      return { ok: true, error: null, connectUrl }
    },

    'extensionConnect:status': e => {
      assertMainSender(e)
      if (overrides().connectStatus) return overrides().connectStatus // tests / DI
      const m = cap()
      try { return m ? m.connectStatus() : { door: { enabled: false, endpoint: null, port: null }, lastAuthAt: 0 } } catch {
        return { door: { enabled: false, endpoint: null, port: null }, lastAuthAt: 0 }
      }
    }
  }
}

module.exports = { extensionConnectHandlers }
