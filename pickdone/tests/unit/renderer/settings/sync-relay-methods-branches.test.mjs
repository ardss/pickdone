/**
 * Branch-gap coverage for renderer/js/components/settings/syncRelayMethods.js. The happy
 * paths and the busy-latch contracts already run in
 * tests/unit/components/relay-tab-methods.test.mjs; the branches that never executed there
 * live here — every CATCH and every guard arm of the mixin:
 *   - refreshRelay: a REJECTED status read keeps the previous status (never resets to null);
 *   - a host with NO window at all (aux/test context): every method is a silent no-op;
 *   - the api-exists-but-door-missing arms (configure/setEnabled/syncNow/forget absent);
 *   - toggleRelay: a rejected setEnabled toasts the transport message, clears the latch and
 *     still runs the trailing refresh; a host without $message never crashes on the catch;
 *   - relaySyncNow: pushed/pulled default to 0, a missing error text renders as the em dash;
 *   - forgetRelay: a rejected forget toasts the message and clears the latch;
 *   - saveRelayConfig: a non-Error rejection (plain string) surfaces verbatim.
 *
 * Run: node node_modules/vitest/vitest.mjs run tests/unit/renderer/settings/sync-relay-methods-branches.test.mjs
 */
import '../../../support/shims.mjs'
import { test, afterAll } from 'vitest'
import assert from 'node:assert/strict'
import { syncRelayMethods } from '../../../../renderer/js/components/settings/syncRelayMethods.js'

const toasts = []
const apiCalls = []
let apiImpl = {}

function host ({ withMessage = true } = {}) {
  return {
    relayStatus: null,
    relayBusy: false,
    $t: (k, params) => k + (params ? JSON.stringify(params) : ''),
    ...(withMessage ? { $message: { success: m => toasts.push(['success', m]), error: m => toasts.push(['error', m]) } } : {}),
    ...syncRelayMethods
  }
}

function installApi () {
  globalThis.window.syncRelayAPI = {
    status: async () => { apiCalls.push(['status']); return apiImpl.status },
    configure: async payload => { apiCalls.push(['configure', payload]); return apiImpl.configure },
    setEnabled: async on => { apiCalls.push(['setEnabled', on]); return apiImpl.enabled },
    syncNow: async () => { apiCalls.push(['syncNow']); return apiImpl.syncNow },
    forget: async () => { apiCalls.push(['forget']); return apiImpl.forget }
  }
}

function reset () {
  toasts.length = 0
  apiCalls.length = 0
  apiImpl = {}
}

afterAll(() => { delete globalThis.window.syncRelayAPI })

test('refreshRelay: a rejected status read keeps the previous status instead of resetting it', async () => {
  reset()
  installApi()
  const h = host()
  h.relayStatus = { enabled: true, connected: true }
  globalThis.window.syncRelayAPI.status = async () => { throw new Error('relay ops not initialized') }
  await h.refreshRelay()
  assert.deepEqual(h.relayStatus, { enabled: true, connected: true },
    'a failed read never wipes the last known transport state')
})

test('a host without any window (aux/test context): every relay method is a silent no-op', async () => {
  reset()
  const realWindow = globalThis.window
  delete globalThis.window
  try {
    const h = host()
    h.relayStatus = { enabled: true }
    await h.refreshRelay()
    assert.deepEqual(h.relayStatus, { enabled: true }, 'no window: nothing to read, nothing touched')
    await h.saveRelayConfig({ endpoint: 'https://relay.example.com' })
    assert.equal(h.relayBusy, false)
    await h.toggleRelay(true)
    assert.equal(h.relayBusy, false)
    await h.relaySyncNow()
    assert.equal(h.relayBusy, false)
    await h.forgetRelay()
    assert.equal(h.relayBusy, false)
    assert.deepEqual(toasts, [], 'no toasts can fire without a window either')
  } finally {
    globalThis.window = realWindow
  }
})

test('saveRelayConfig: an api object without the configure door is a no-op; a STRING rejection surfaces verbatim', async () => {
  reset()
  globalThis.window.syncRelayAPI = {}
  const h = host()
  await h.saveRelayConfig({ endpoint: 'https://relay.example.com', account: 'a', token: 't' })
  assert.deepEqual(toasts, [], 'the door is missing: silent no-op, no fake success')
  assert.equal(h.relayBusy, false)

  installApi()
  globalThis.window.syncRelayAPI.configure = async () => { throw 'relay module half-initialized' } // eslint-disable-line no-throw-literal
  await h.saveRelayConfig({ endpoint: 'https://relay.example.com', account: 'a', token: 't' })
  assert.deepEqual(toasts, [['error', 'relay module half-initialized']],
    'a non-Error rejection has no .message, so the raw value is shown')
  assert.equal(h.relayBusy, false, 'the latch clears on a string rejection too')
})

test('toggleRelay: a missing api or setEnabled door is a no-op; a rejected toggle toasts and still refreshes', async () => {
  reset()
  installApi()
  const h = host()
  delete globalThis.window.syncRelayAPI
  await h.toggleRelay(true)
  assert.deepEqual(apiCalls, [], 'no api at all: no call, no toast')
  installApi()
  delete globalThis.window.syncRelayAPI.setEnabled
  await h.toggleRelay(true)
  assert.deepEqual(apiCalls, [], 'the setEnabled door is missing: silent no-op')

  installApi()
  globalThis.window.syncRelayAPI.setEnabled = async () => { throw new Error('relay transport unavailable') }
  await h.toggleRelay(true)
  assert.deepEqual(toasts, [['error', 'relay transport unavailable']],
    'the catch surfaces the transport message (140-char slice)')
  assert.equal(h.relayBusy, false, 'the latch clears inside the finally')
  assert.ok(apiCalls.some(c => c[0] === 'status'), 'the trailing refreshRelay still runs after a failure')
})

test('toggleRelay: a host without $message survives a failing toggle (no toast call, no crash)', async () => {
  reset()
  installApi()
  const h = host({ withMessage: false })
  globalThis.window.syncRelayAPI.setEnabled = async () => { throw new Error('relay down') }
  await h.toggleRelay(false)
  assert.equal(h.relayBusy, false)
  assert.ok(apiCalls.some(c => c[0] === 'status'), 'the trailing refresh still ran')
  await h.relaySyncNow()
  assert.equal(h.relayBusy, false, 'the same guard holds for the sync-now catch')
})

test('relaySyncNow: zero counters default to 0; a missing error text renders as the em dash placeholder', async () => {
  reset()
  installApi()
  const h = host()
  apiImpl.syncNow = { ok: true }
  await h.relaySyncNow()
  assert.deepEqual(toasts[0], ['success', 'sync.relaySyncDoneMsg{"pushed":0,"pulled":0}'],
    'an ok round without counters reports 0/0, not undefined')

  apiImpl.syncNow = { ok: false }
  await h.relaySyncNow()
  assert.deepEqual(toasts[1], ['error', 'sync.relaySyncFailMsg{"msg":"—"}'],
    'a failed round without an error text shows the em dash placeholder')

  reset()
  installApi()
  const h2 = host()
  h2.relayBusy = true
  await h2.relaySyncNow()
  assert.deepEqual(apiCalls, [], 'a busy host never dials syncNow')
})

test('forgetRelay: a missing forget door is a no-op; a rejected forget toasts and clears the latch', async () => {
  reset()
  installApi()
  const h = host()
  delete globalThis.window.syncRelayAPI.forget
  await h.forgetRelay()
  assert.deepEqual(apiCalls, [], 'the forget door is missing: silent no-op')

  installApi()
  globalThis.window.syncRelayAPI.forget = async () => { throw new Error('forget refused') }
  await h.forgetRelay()
  assert.deepEqual(toasts, [['error', 'forget refused']])
  assert.equal(h.relayBusy, false, 'the latch clears on failure')

  reset()
  installApi()
  const h2 = host()
  h2.relayBusy = true
  await h2.forgetRelay()
  assert.deepEqual(apiCalls, [], 'a busy host never forgets')
})
