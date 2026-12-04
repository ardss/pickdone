/**
 * [extension-connect] IPC contract for the extensionConnect:* channels
 * (src/main/handlers/extension-connect.js) — mirrors the channel-discipline style of
 * tests/unit/cross-platform/sync-relay-ipc.test.mjs.
 *
 * 2026-12-04 loopback-handshake redesign: the desktop NO LONGER registers anything on
 * the system. Pins:
 *   - exactly two channels (connect / status), nothing else;
 *   - main-window gating: aux-window sender / missing event / senderless → reject (fail-closed);
 *   - connect() mints a one-time nonce and returns the loopback /connect?n=... URL for the
 *     live door — NEVER the access key, and nothing is written to disk or the registry;
 *   - connect() with no live door fails with an actionable error and no URL;
 *   - status() reports the door endpoint state + lastAuthAt without the key;
 *   - a failing capture-endpoint read fails closed (door disabled shape, lastAuthAt 0).
 * All facts are injected via ctx.extensionConnectOverrides — the real db and server handle
 * are never touched from tests.
 *
 * Run: node --test tests/unit/main/extension-bridge/ipc-contract.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { extensionConnectHandlers } = require('../../../../src/main/handlers/extension-connect.js')

const KEY = 'a'.repeat(48)
const DOOR = { enabled: true, endpoint: 'http://127.0.0.1:7797/capture', port: 7797, key: KEY }

function stubCtx (overrides = {}) {
  const mainWebContents = { id: 1 }
  const ctx = {
    getMainWindow: () => ({ isDestroyed: () => false, webContents: mainWebContents }),
    log: { warn: () => {} },
    extensionConnectOverrides: overrides
  }
  return {
    handlers: extensionConnectHandlers(ctx),
    mainEvent: { sender: mainWebContents },
    auxEvent: { sender: { id: 99 } }
  }
}

test('contract: exactly the two extensionConnect:* channels, nothing else', () => {
  const { handlers } = stubCtx()
  assert.deepEqual(Object.keys(handlers).sort(), ['extensionConnect:connect', 'extensionConnect:status'])
})

test('contract: aux-window sender, missing event and senderless calls reject on EVERY channel', async () => {
  const { handlers, auxEvent } = stubCtx()
  for (const [ch, fn] of Object.entries(handlers)) {
    for (const [label, ev] of [['aux window', auxEvent], ['no event', undefined], ['senderless', {}]]) {
      let threw = null
      try {
        // connect() is async since the P0-1 auto-enable fix: a gate rejection is a
        // rejected promise (awaited here) rather than a synchronous throw.
        const out = fn(ev)
        if (out && typeof out.then === 'function') await out
      } catch (e) { threw = e }
      assert.ok(threw, `${ch} must reject ${label}`)
      assert.match(threw.message, /forbidden: main window only/, `${ch} rejected for the wrong reason: ${threw && threw.message}`)
    }
  }
})

test('connect(): mints a nonce and returns the loopback /connect?n= URL, NEVER the key', async () => {
  let mints = 0
  const { handlers, mainEvent } = stubCtx({
    doorInfo: DOOR,
    mintNonce: () => { mints++; return 'nonce-' + mints }
  })
  const r = await handlers['extensionConnect:connect'](mainEvent)
  assert.equal(r.ok, true, 'connect succeeds: ' + r.error)
  assert.equal(r.connectUrl, 'http://127.0.0.1:7797/connect?n=nonce-1')
  assert.equal(mints, 1, 'exactly one one-time nonce per click')
  assert.ok(!('key' in r), 'the access key never travels down the IPC bridge')
  assert.ok(!JSON.stringify(r).includes(KEY), 'the response payload never carries the key')
})

test('connect(): a door without a live endpoint fails closed with no URL and mints nothing', async () => {
  let mints = 0
  const { handlers, mainEvent } = stubCtx({
    doorInfo: null,
    mintNonce: () => { mints++; return 'n' },
    // auto-enable tried but the door could not be enabled (closed db shape)
    enableDoor: () => ({ ok: false, code: 'door_disabled' })
  })
  const r = await handlers['extensionConnect:connect'](mainEvent)
  assert.equal(r.ok, false)
  assert.equal(r.connectUrl, null)
  assert.equal(mints, 0, 'no nonce is minted when the door is down')
  assert.equal(r.code, 'door_disabled', 'failures carry a MACHINE code for renderer localization')
  assert.match(r.error, /capture door|Settings/i)
})

test('connect(): auto-enable runs BEFORE minting — a disabled door is turned on, then the URL is returned', async () => {
  let enabled = false
  let mints = 0
  const { handlers, mainEvent } = stubCtx({
    doorInfo: () => (enabled ? DOOR : null),
    mintNonce: () => { mints++; return 'nonce-' + mints },
    enableDoor: () => { enabled = true; return { ok: true, info: DOOR } }
  })
  const r = await handlers['extensionConnect:connect'](mainEvent)
  assert.equal(r.ok, true, 'auto-enable rescued the disabled door: ' + r.error)
  assert.equal(enabled, true, 'the door was enabled first')
  assert.equal(mints, 1, 'the nonce is minted only AFTER the door is live')
  assert.equal(r.connectUrl, 'http://127.0.0.1:7797/connect?n=nonce-1')
  assert.ok(!JSON.stringify(r).includes(KEY), 'the response payload never carries the key')
})

test('connect(): structured machine codes for every failure shape (door_not_listening / secret_missing)', async () => {
  const a = stubCtx({
    doorInfo: null,
    enableDoor: () => ({ ok: true, info: DOOR }),
    mintNonce: () => null // door live but the nonce mint failed → listener-level failure
  })
  const r1 = await a.handlers['extensionConnect:connect'](a.mainEvent)
  assert.equal(r1.ok, false)
  assert.equal(r1.code, 'door_not_listening')
  assert.equal(r1.connectUrl, null)

  const b = stubCtx({
    doorInfo: null,
    enableDoor: () => ({ ok: false, code: 'secret_missing' })
  })
  const r2 = await b.handlers['extensionConnect:connect'](b.mainEvent)
  assert.equal(r2.ok, false)
  assert.equal(r2.code, 'secret_missing')
})

test('connect({autoEnable:false}): the legacy fail-only behavior is still available', async () => {
  let enableCalls = 0
  const { handlers, mainEvent } = stubCtx({
    doorInfo: null,
    mintNonce: () => 'n',
    enableDoor: () => { enableCalls++; return { ok: true, info: DOOR } }
  })
  const r = await handlers['extensionConnect:connect'](mainEvent, { autoEnable: false })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'door_not_listening')
  assert.equal(enableCalls, 0, 'autoEnable:false skips the enable path entirely')
})

test('status(): door endpoint state + lastAuthAt, no key anywhere in the payload', () => {
  const { handlers, mainEvent } = stubCtx({
    connectStatus: { door: { enabled: true, endpoint: 'http://127.0.0.1:7797/capture', port: 7797 }, lastAuthAt: 1234 }
  })
  const st = handlers['extensionConnect:status'](mainEvent)
  assert.equal(st.door.enabled, true)
  assert.equal(st.door.endpoint, 'http://127.0.0.1:7797/capture')
  assert.equal(st.lastAuthAt, 1234)
  assert.ok(!('registered' in st), 'the removed registration field stays removed')
  assert.ok(!('manifestPath' in st), 'the removed manifestPath field stays removed')
  assert.ok(!JSON.stringify(st).includes(KEY), 'the status payload never carries the key')
})

test('status(): an unwired capture-endpoint fails closed (disabled door shape, lastAuthAt 0)', () => {
  const { handlers, mainEvent } = stubCtx({ connectStatus: undefined })
  // doorInfo override absent → the module would require('../capture-endpoint'); under unit
  // tests that module loads fine but its db is closed → currentDoorInfo/connectStatus fail
  // closed. Force the failure shape by pointing doorInfo/connectStatus at stubs that throw.
  const st = handlers['extensionConnect:status'](mainEvent)
  assert.equal(st.door.enabled, false)
  assert.equal(st.door.endpoint, null)
  assert.equal(st.lastAuthAt, 0)
})
