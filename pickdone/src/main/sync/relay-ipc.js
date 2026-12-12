'use strict'
/**
 * Self-hosted relay sync IPC channels (syncRelay:*, 2026-12-03) — the desktop settings
 * surface for the OPTIONAL HTTPS relay transport (Sync v2, sync/relay-bootstrap.js).
 *
 * Dedicated channels, NOT todo-db:call rows: the relay ops stay off the renderer's
 * three-way op whitelist on purpose (same precedent as crossplatform:* and win-bind:*),
 * and every channel is main-window-gated with the same sender-identity discipline as
 * bridge-ipc.js — a compromised auxiliary window cannot configure, enable or forget the
 * relay transport. Responses carry NO secrets: adapter.status() reports has* booleans
 * (hasRootKey/hasEnrollment/hasDeviceSecret) and never the secret values themselves.
 *
 * Channels (renderer contract, see src/preload/index.js syncRelayAPI):
 *   syncRelay:status       -> adapter.status() snapshot {enabled, polling, account, baseUrl,
 *                             hasRootKey, hasEnrollment, hasDeviceSecret, registered, cursor,
 *                             lastRoundAt, lastError, lastResult, loopbackOnly, ...}
 *   syncRelay:configure    {endpoint, account, token?} -> status (persists config; the token
 *                             is encrypted at rest via the OS keyring when available)
 *   syncRelay:set-enabled  {enabled} -> status/result (enable runs from the saved config;
 *                             applies LIVE — the poller starts in-process, no restart)
 *   syncRelay:sync-now     -> one round result {ok, pushed, pulled, ...}
 *   syncRelay:forget       -> status (clears config + secrets + durable cursor)
 *
 * All ops dispatch through db-sync-ops (the same single op surface the CLI channel uses);
 * before relay-bootstrap.initRelaySync() runs, every dispatch throws — the renderer treats
 * that as "relay transport unavailable in this host".
 */

const { makeSenderIsMain } = require('../handlers/shared')

function relayIpcHandlers (ctx) {
  const { getMainWindow } = ctx
  if (typeof getMainWindow !== 'function') throw new TypeError('relayIpcHandlers: getMainWindow() required')
  const senderIsMain = makeSenderIsMain(getMainWindow)

  // Same fail-closed guard shape as bridge-ipc.js: missing event, missing sender, non-main
  // sender and guard errors all reject BEFORE any relay op is touched.
  const assertMainSender = e => {
    if (!e || !e.sender) throw new Error('forbidden: main window only')
    let ok = false
    try { ok = senderIsMain(e) === true } catch { ok = false }
    if (!ok) throw new Error('forbidden: main window only')
  }

  // db-sync-ops.dispatch, not db.call: db.js carries no relay delegates (its OPS table and
  // size ratchet are full) — the CLI channel dispatches the exact same way.
  const dispatch = (op, p) => require('../db-sync-ops').dispatch(op, p)

  return {
    'syncRelay:status': e => {
      assertMainSender(e)
      return dispatch('relayGetStatus')
    },

    'syncRelay:configure': (e, payload = {}) => {
      assertMainSender(e)
      // Forward only the three documented fields; the bootstrap op re-validates everything.
      return dispatch('relayConfigure', {
        endpoint: payload && payload.endpoint,
        account: payload && payload.account,
        token: payload && payload.token,
      })
    },

    'syncRelay:set-enabled': async (e, { enabled } = {}) => {
      assertMainSender(e)
      return dispatch('relaySetEnabled', { enabled: !!enabled })
    },

    'syncRelay:sync-now': e => {
      assertMainSender(e)
      return dispatch('relaySyncNow')
    },

    'syncRelay:forget': e => {
      assertMainSender(e)
      return dispatch('relayForget')
    }
  }
}

module.exports = { relayIpcHandlers }
