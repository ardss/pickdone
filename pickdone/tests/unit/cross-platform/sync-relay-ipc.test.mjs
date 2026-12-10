/**
 * IPC contract test for the self-hosted relay sync channels (syncRelay:*, src/main/sync/relay-ipc.js).
 * Mirrors the channel-discipline part of tests/live/cross-platform/bridge-settings.test.mjs
 * (sender gating + param forwarding) for the NEW prefix; the crossplatform:* eight-channel
 * assertion over there stays untouched — this prefix has its own contract.
 *
 * The handler layer dispatches through db-sync-ops, so the ops are stubbed at that seam
 * (register dynamic handlers, assert the forwarding, reset afterwards).
 * Run: node --test tests/unit/cross-platform/sync-relay-ipc.test.mjs
 */
import { test, afterAll } from 'vitest'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { relayIpcHandlers } = require('../../../src/main/sync/relay-ipc.js')
const dbSyncOps = require('../../../src/main/db-sync-ops')

const EXPECTED_CHANNELS = [
  'syncRelay:status',
  'syncRelay:configure',
  'syncRelay:set-enabled',
  'syncRelay:sync-now',
  'syncRelay:forget'
]

/** Stub relay ops: record dispatched calls, answer canned values. */
function stubRelayOps () {
  const calls = []
  dbSyncOps.register({
    relayGetStatus: p => { calls.push({ op: 'relayGetStatus', p }); return { enabled: false, polling: false, account: null, baseUrl: null, hasEnrollment: false } },
    relayConfigure: p => { calls.push({ op: 'relayConfigure', p }); return { enabled: false, account: p.account, baseUrl: p.endpoint, hasEnrollment: !!p.token } },
    relaySetEnabled: p => { calls.push({ op: 'relaySetEnabled', p }); return { enabled: !!p.enabled } },
    relaySyncNow: p => { calls.push({ op: 'relaySyncNow', p }); return { ok: true, pushed: 1, pulled: 0 } },
    relayForget: p => { calls.push({ op: 'relayForget', p }); return { enabled: false, account: null } }
  })
  return calls
}

function stubCtx () {
  const mainWebContents = { id: 1 }
  return {
    handlers: relayIpcHandlers({ getMainWindow: () => ({ isDestroyed: () => false, webContents: mainWebContents }), log: { info: () => {} } }),
    mainEvent: { sender: mainWebContents },
    auxEvent: { sender: { id: 99 } }
  }
}

test('contract: exactly the five syncRelay:* channels, nothing else', () => {
  const { handlers } = stubCtx()
  assert.deepEqual(Object.keys(handlers).sort(), [...EXPECTED_CHANNELS].sort())
})

test('contract: aux-window sender and missing event are rejected on EVERY channel (fail-closed)', async () => {
  stubRelayOps()
  const { handlers, auxEvent } = stubCtx()
  const reject = async (label, fn, ev) => {
    let threw = null
    try {
      const r = fn(ev, {})
      if (r && typeof r.then === 'function') await r
    } catch (e) { threw = e }
    assert.ok(threw, `${label} must reject`)
    assert.match(threw.message, /forbidden: main window only/, `${label} rejected for the wrong reason: ${threw && threw.message}`)
  }
  for (const [ch, fn] of Object.entries(handlers)) {
    await reject(ch + ' (aux)', fn, auxEvent)
    await reject(ch + ' (no event)', fn, undefined)
    await reject(ch + ' (senderless)', fn, {})
  }
})

test('contract: main-window calls forward the documented params to the relay ops', async () => {
  const calls = stubRelayOps()
  const { handlers, mainEvent } = stubCtx()

  const st = handlers['syncRelay:status'](mainEvent)
  assert.equal(st.enabled, false)

  // configure forwards ONLY the three documented fields (extra junk is dropped before dispatch)
  const cfg = handlers['syncRelay:configure'](mainEvent, { endpoint: 'http://127.0.0.1:8787/', account: 'acc-1', token: 'enr-1', hijack: 'x' })
  assert.equal(cfg.baseUrl, 'http://127.0.0.1:8787/')
  const cfgCall = calls.find(c => c.op === 'relayConfigure')
  assert.deepEqual(cfgCall.p, { endpoint: 'http://127.0.0.1:8787/', account: 'acc-1', token: 'enr-1' })

  // set-enabled forwards a real boolean (never undefined)
  const on = await handlers['syncRelay:set-enabled'](mainEvent, { enabled: true })
  assert.equal(on.enabled, true)
  assert.deepEqual(calls.find(c => c.op === 'relaySetEnabled').p, { enabled: true })
  await handlers['syncRelay:set-enabled'](mainEvent, {})
  assert.deepEqual(calls.filter(c => c.op === 'relaySetEnabled')[1].p, { enabled: false })

  const round = handlers['syncRelay:sync-now'](mainEvent)
  assert.equal(round.ok, true)

  const forgotten = handlers['syncRelay:forget'](mainEvent)
  assert.equal(forgotten.enabled, false)
  assert.deepEqual(Object.keys(handlers).sort(), [...EXPECTED_CHANNELS].sort())
})

afterAll(() => { dbSyncOps.reset() })
