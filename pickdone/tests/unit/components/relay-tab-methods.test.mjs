/*
 * Unit tests for renderer/js/components/settings/syncRelayMethods.js — the self-hosted relay
 * sync methods mixed into SettingsSyncTab.vue. Driven with a stub host (`this` bindings) and
 * a fake window.syncRelayAPI, pinning the real contracts: every method treats a missing
 * relay API (relay not initialized in this host) as a silent no-op, the busy latch blocks
 * re-entry and always clears (including on failure), status payloads are kept only when they
 * are objects, user-facing toasts go through $message with the i18n keys, a failed sync-now
 * reports the transport error, the forget flow confirms through askConfirm, and the docs
 * link opens through the todoAPI door with a window.open fallback.
 * Run: node --test tests/unit/components/relay-tab-methods.test.mjs
 */
import '../../support/shims.mjs'
import { test, afterAll } from 'vitest'
import assert from 'node:assert/strict'
import { syncRelayMethods } from '../../../renderer/js/components/settings/syncRelayMethods.js'
import { SELF_HOST_RELAY_DOCS_URL } from '../../../renderer/js/components/settings/syncRelayHelpers.js'

const calls = { toast: [], api: [], opened: [] }
let apiImpl = {}

function host () {
  return {
    relayStatus: null,
    relayBusy: false,
    $t: (k, params) => k + (params ? JSON.stringify(params) : ''),
    $message: {
      success: m => calls.toast.push(['success', m]),
      error: m => calls.toast.push(['error', m])
    },
    askConfirm: (title, body, opts, onYes) => { calls.api.push(['confirm', title, body]); onYes() },
    ...syncRelayMethods
  }
}

function installApi () {
  globalThis.window.syncRelayAPI = {
    status: async () => { calls.api.push(['status']); return apiImpl.statusResult },
    configure: async payload => { calls.api.push(['configure', payload]); return apiImpl.configureResult },
    setEnabled: async on => { calls.api.push(['setEnabled', on]); return apiImpl.enabledResult },
    syncNow: async () => { calls.api.push(['syncNow']); return apiImpl.syncNowResult },
    forget: async () => { calls.api.push(['forget']); return apiImpl.forgetResult }
  }
}

afterAll(() => { delete globalThis.window.syncRelayAPI })

function reset () {
  calls.toast.length = 0
  calls.api.length = 0
  calls.opened.length = 0
  apiImpl = {}
}

test('refreshRelay with no relay API is a silent no-op (relay never initialized in this host)', async () => {
  reset()
  const h = host()
  await h.refreshRelay()
  assert.equal(h.relayStatus, null)
  globalThis.window.syncRelayAPI = {} // exists but lacks the status door
  await h.refreshRelay()
  assert.equal(h.relayStatus, null)
  delete globalThis.window.syncRelayAPI
})

test('refreshRelay keeps only object-shaped status payloads (junk resets the view to null)', async () => {
  reset()
  installApi()
  apiImpl.statusResult = { enabled: true, connected: false }
  const h = host()
  await h.refreshRelay()
  assert.deepEqual(h.relayStatus, { enabled: true, connected: false })
  apiImpl.statusResult = 'garbage'
  await h.refreshRelay()
  assert.equal(h.relayStatus, null, 'a non-object status resets the view (defensive against API drift)')
  apiImpl.statusResult = null
  await h.refreshRelay()
  assert.equal(h.relayStatus, null)
})

test('saveRelayConfig persists through configure, toasts success, and latches busy while in flight', async () => {
  reset()
  installApi()
  apiImpl.configureResult = { enabled: false }
  const h = host()
  const p = h.saveRelayConfig({ endpoint: 'https://relay.example.invalid', account: 'a', token: 't' })
  assert.equal(h.relayBusy, true, 'the busy latch engages before the await')
  await p
  assert.deepEqual(calls.api[0], ['configure', { endpoint: 'https://relay.example.invalid', account: 'a', token: 't' }])
  assert.deepEqual(calls.toast, [['success', 'sync.relaySavedMsg']])
  assert.equal(h.relayBusy, false, 'the latch clears')
  assert.deepEqual(h.relayStatus, { enabled: false })
})

test('saveRelayConfig refuses while busy or without a payload; failures toast the error text', async () => {
  reset()
  installApi()
  const h = host()
  h.relayBusy = true
  await h.saveRelayConfig({ endpoint: 'x' })
  assert.deepEqual(calls.api, [], 'a busy host never re-enters')
  h.relayBusy = false
  await h.saveRelayConfig(null)
  assert.deepEqual(calls.api, [], 'no payload is a no-op')
  apiImpl.configureResult = undefined
  apiImpl.configureError = true
  globalThis.window.syncRelayAPI.configure = async () => { throw new Error('relay unreachable') }
  await h.saveRelayConfig({ endpoint: 'x' })
  assert.ok(calls.toast[0][0] === 'error' && calls.toast[0][1].includes('relay unreachable'))
  assert.equal(h.relayBusy, false, 'the latch clears on failure too')
})

test('toggleRelay routes the op, toasts the intent, and the trailing refresh is the last writer', async () => {
  reset()
  installApi()
  apiImpl.enabledResult = { enabled: true, connected: true }
  const h = host()
  await h.toggleRelay(true)
  assert.deepEqual(calls.api[0], ['setEnabled', true])
  assert.deepEqual(calls.toast[0], ['success', 'sync.relayEnabledMsg'])
  assert.ok(calls.api.some(c => c[0] === 'status'), 'the toggle refreshes the status')
  await new Promise(r => setTimeout(r, 5)) // the trailing refreshRelay (no status data yet) resets the view
  assert.equal(h.relayStatus, null, 'with no status payload the trailing refresh resets the view')

  apiImpl.enabledResult = 'not-an-object'
  apiImpl.statusResult = { enabled: false, connected: true }
  await h.toggleRelay(false)
  assert.deepEqual(calls.toast[1], ['success', 'sync.relayDisabledMsg'])
  await new Promise(r => setTimeout(r, 5))
  assert.deepEqual(h.relayStatus, { enabled: false, connected: true },
    'a non-object toggle result is not applied; the trailing refresh carries the truth')
})

test('relaySyncNow reports pushed/pulled on success and the transport error on failure', async () => {
  reset()
  installApi()
  apiImpl.syncNowResult = { ok: true, pushed: 3, pulled: 5 }
  const h = host()
  await h.relaySyncNow()
  assert.deepEqual(calls.toast[0], ['success', 'sync.relaySyncDoneMsg{"pushed":3,"pulled":5}'])
  apiImpl.syncNowResult = { ok: false, error: 'auth rejected' }
  await h.relaySyncNow()
  assert.deepEqual(calls.toast[1], ['error', 'sync.relaySyncFailMsg{"msg":"auth rejected"}'])
  globalThis.window.syncRelayAPI.syncNow = async () => { throw new Error('timeout') }
  await h.relaySyncNow()
  assert.ok(calls.toast[2][1].includes('timeout'), 'a thrown sync surfaces the same way')
})

test('askRelayForget confirms before forgetting; forgetRelay toasts the done message', async () => {
  reset()
  installApi()
  apiImpl.forgetResult = { enabled: false }
  const h = host()
  h.askRelayForget()
  assert.deepEqual(calls.api[0].slice(0, 3), ['confirm', 'sync.relayForgetTitle', 'sync.relayForgetConfirm'])
  await new Promise(r => setTimeout(r, 5)) // the confirmed forgetRelay runs async
  assert.deepEqual(calls.toast[0], ['success', 'sync.relayForgetDoneMsg'])
  assert.deepEqual(calls.api[1], ['forget'])

  // a busy host never opens the confirm dialog
  reset()
  h.relayBusy = true
  h.askRelayForget()
  assert.deepEqual(calls.api, [])
})

test('openRelayDocs prefers the todoAPI door and falls back to window.open', () => {
  reset()
  const h = host()
  globalThis.window.todoAPI = { openExternal: url => calls.opened.push(['api', url]) }
  try {
    h.openRelayDocs()
    assert.deepEqual(calls.opened, [['api', SELF_HOST_RELAY_DOCS_URL]])
    delete globalThis.window.todoAPI
    globalThis.window.open = (url, target, features) => { calls.opened.push(['open', url, target, features]) }
    h.openRelayDocs()
    assert.deepEqual(calls.opened[1], ['open', SELF_HOST_RELAY_DOCS_URL, '_blank', 'noopener'])
  } finally {
    delete globalThis.window.todoAPI
    delete globalThis.window.open
  }
})
