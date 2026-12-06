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
 *                              P0-1 fix: when the capture door is currently disabled (or
 *                              never bound), the handler AUTO-ENABLES it first (enable meta
 *                              + secret + listener via capture-endpoint.enableCaptureDoor)
 *                              BEFORE minting the nonce, so the button never opens a dead
 *                              /connect page. autoEnable defaults to ON; pass
 *                              { autoEnable: false } to keep the old fail-only behavior.
 *                              Failures carry a MACHINE CODE (code: 'door_disabled' |
 *                              'door_not_listening' | 'secret_missing' | 'open_failed')
 *                              so the renderer can localize; `error` is English log text
 *                              only and must NEVER be interpolated into user toasts.
 *   extensionConnect:status  -> { door: {enabled, endpoint, port}|null-shape, lastAuthAt,
 *                              listening, bindError } for the settings section state.
 *
 * Dedicated channels, NOT todo-db:call rows (same precedent as crossplatform:* /
 * syncRelay:*), and every channel is MAIN-WINDOW-gated with the same sender-identity
 * discipline as relay-ipc.js. Responses carry NO secrets: the nonce in connectUrl is the
 * single-use handshake ticket by design, and status reports booleans + the loopback
 * endpoint — never the access key.
 */

const { makeSenderIsMain } = require('./shared')

/** English log text per machine code (renderer localizes via `code`, never via this). */
const CODE_ERROR_TEXT = {
  door_disabled: 'the capture door could not be enabled — enable it in Settings -> Connections',
  door_not_listening: 'the capture door is not listening (bind failed)',
  secret_missing: 'the capture door has no access key',
  open_failed: 'the connect page could not be opened'
}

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

  const fail = (code, connectUrl = null) => ({
    ok: false,
    code,
    error: CODE_ERROR_TEXT[code] || CODE_ERROR_TEXT.door_not_listening,
    connectUrl
  })

  // Capture-endpoint facts. Tests inject everything through ctx.extensionConnectOverrides
  // (doorInfo / mintNonce / connectStatus / enableDoor) — the real db and server handle are
  // closed under unit tests and are never touched.
  const overrides = () => ctx.extensionConnectOverrides || {}
  const cap = () => {
    try { return require('../capture-endpoint') } catch (e) {
      if (log) log.warn('[extensionConnect] capture-endpoint read failed:', e && e.message)
      return null
    }
  }
  const doorInfo = () => {
    const di = overrides().doorInfo
    if (di !== undefined) return typeof di === 'function' ? di() : di // tests / DI (stateful fns allowed)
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
  const enableDoor = () => {
    if (overrides().enableDoor) return Promise.resolve(overrides().enableDoor()) // tests / DI
    const m = cap()
    if (!m || typeof m.enableCaptureDoor !== 'function') return Promise.resolve({ ok: false, code: 'door_disabled' })
    return m.enableCaptureDoor()
  }

  return {
    'extensionConnect:connect': async (e, payload) => {
      assertMainSender(e)
      const autoEnable = !(payload && payload.autoEnable === false) // desktop UI button: default ON
      let door = doorInfo()
      if ((!door || !door.endpoint) && autoEnable) {
        // P0-1 fix: turn the door on (persist enable state, ensure a secret, start the
        // listener) BEFORE minting anything — the /connect page must find a live door.
        let enabled = null
        try { enabled = await enableDoor() } catch (err) {
          if (log) log.warn('[extensionConnect] auto-enable failed:', err && err.message)
          enabled = { ok: false, code: 'door_disabled' }
        }
        if (!enabled || !enabled.ok) return fail((enabled && enabled.code) || 'door_disabled')
        door = doorInfo()
      }
      if (!door || !door.endpoint) return fail('door_not_listening')
      const nonce = mintNonce()
      if (!nonce) return fail('door_not_listening')
      const connectUrl = String(door.endpoint).replace(/\/capture$/, '/connect') + '?n=' + encodeURIComponent(nonce)
      return { ok: true, error: null, code: null, connectUrl }
    },

    'extensionConnect:status': e => {
      assertMainSender(e)
      if (overrides().connectStatus) return overrides().connectStatus // tests / DI
      const m = cap()
      try {
        return m ? m.connectStatus() : { door: { enabled: false, endpoint: null, port: null }, lastAuthAt: 0, listening: false, bindError: null }
      } catch {
        return { door: { enabled: false, endpoint: null, port: null }, lastAuthAt: 0, listening: false, bindError: null }
      }
    }
  }
}

module.exports = { extensionConnectHandlers }
