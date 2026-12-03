'use strict'
/**
 * IPC handler registry (extracted from src/main/index.js for structure-size ratchet).
 * Merges every main-process IPC handler module incrementally and fails loud on duplicate
 * channel names instead of letting Object.assign silently shadow a colliding handler.
 */

function collectIpcHandlers (hctx) {
  const handlerModules = [
    () => require('./todo')(hctx),
    () => require('./settings')(hctx),
    () => require('./security')(hctx),
    () => require('./backup')(hctx),
    () => require('./attachments')(hctx),
    () => require('./csv-import')(hctx),
    () => require('./tomato')(hctx),
    () => require('./system')(hctx),
    () => require('../win-bind')(hctx), // T7: five dedicated win-bind:* channels (win-bind/index.js)
    () => require('../cross-platform/bridge-ipc').bridgeIpcHandlers(hctx), // Lane A: crossplatform:* settings channels
    () => require('../sync/relay-ipc').relayIpcHandlers(hctx), // Relay sync (Sync v2): syncRelay:* settings channels
    () => require('./extension-connect').extensionConnectHandlers(hctx) // One-click extension connect: extensionConnect:* channels
  ]
  const handlers = {}
  for (const build of handlerModules) {
    const mod = build()
    for (const ch of Object.keys(mod)) {
      if (Object.prototype.hasOwnProperty.call(handlers, ch)) {
        throw new Error('[IPC] duplicate IPC channel registration: "' + ch + '" is already registered — fix the colliding handler module instead of silently shadowing it')
      }
      handlers[ch] = mod[ch]
    }
  }
  return handlers
}

module.exports = { collectIpcHandlers }
