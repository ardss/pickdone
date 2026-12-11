/**
 * Executed coverage for renderer/js/components/settings/syncLanPairMethods.js — the
 * desktop-to-desktop LAN pairing flows mixed into SettingsSyncTab.vue (pairDiscovered,
 * connectPeer, submitPairing). Elsewhere the module is only SOURCE-PINNED
 * (tests/unit/components/device-center-sync-tab.test.mjs regexes its text), so its
 * promise-chain logic never runs as a module.
 *
 * The methods are driven directly against a stub host (`this` bindings) and a fake
 * window.todoAPI.dbCall — the same seam the relay-tab-methods tests use; lanSync.js is a thin
 * dbCall wrapper, so syncPairRequest / syncPairWithCode / syncGetStatus are all controllable
 * through that one door. No DOM, no sockets: the "dial" never leaves this process.
 *
 * Behavior under test:
 *   - pairDiscovered: the busy/connecting guards drop the dial; success toasts the shared
 *     pair-ok copy, closes the wizard mid-flow (step 'pc') and always clears both latches
 *     + refreshes; failures map through pairFailureKey with the generic fallback;
 *   - connectPeer: an unparsable address warns BEFORE any dial; a typed host:port is split
 *     (bare host dials with a null port); success clears the field and closes the wizard;
 *     a SYNCHRONOUS dbCall throw is contained by the outer catch (latches reset, no toast);
 *   - submitPairing: the manual 6-digit code dials pairTarget or the first listed target
 *     fallback; success clears the draft and re-reads syncGetStatus (a failing post-pair
 *     status refresh is non-fatal and still closes the wizard); failures keep the draft.
 *
 * Run: node node_modules/vitest/vitest.mjs run tests/unit/renderer/settings/sync-lan-pair-methods.test.mjs
 */
import '../../../support/shims.mjs'
import { test, afterAll } from 'vitest'
import assert from 'node:assert/strict'
import { syncLanPairMethods } from '../../../../renderer/js/components/settings/syncLanPairMethods.js'

const toasts = []
const dbCalls = []
let refreshes = 0
let wizardCloses = 0
let warns = []
// op name -> fn(params) returning the "IPC result"; absent op resolves {}
let dbImpl = {}

function host () {
  return {
    busy: false,
    connecting: false,
    connectHost: '',
    pairDraft: '',
    pairTarget: '',
    manualPairTargets: [],
    peers: [],
    wizardStep: null,
    status: null,
    $t: (k, params) => k + (params ? JSON.stringify(params) : ''),
    $message: {
      success: m => toasts.push(['success', m]),
      error: m => toasts.push(['error', m]),
      warning: m => toasts.push(['warning', m])
    },
    refresh: () => { refreshes++ },
    closeAddWizard () { wizardCloses++; this.wizardStep = null },
    ...syncLanPairMethods
  }
}

function installDb () {
  globalThis.window.todoAPI = {
    dbCall: (op, params) => {
      dbCalls.push([op, params])
      const h = dbImpl[op]
      if (h === undefined) return Promise.resolve({})
      return h(params)
    }
  }
}

// The mixin methods do NOT return their promise chains (fire-and-forget, the .finally
// bookkeeping is unobserved), so a test settles the chain with a short real-timer wait —
// the same idiom the relay-tab-methods tests use.
const settle = () => new Promise(r => setTimeout(r, 5))

function reset () {
  toasts.length = 0
  dbCalls.length = 0
  refreshes = 0
  wizardCloses = 0
  warns = []
  dbImpl = {}
}

afterAll(() => { delete globalThis.window.todoAPI })

/* ---------- pairDiscovered ---------- */

test('pairDiscovered: guards drop the dial without touching the transport', () => {
  reset()
  installDb()
  const h = host()
  h.pairDiscovered(null)
  h.pairDiscovered({ port: 58471 }) // a discovered entry without host is not dialable
  h.busy = true
  h.pairDiscovered({ host: '192.0.2.51', port: 58471 })
  h.busy = false
  h.connecting = true
  h.pairDiscovered({ host: '192.0.2.51', port: 58471 })
  assert.deepEqual(dbCalls, [], 'no dial while busy/connecting or without a host')
  assert.deepEqual(toasts, [])
})

test('pairDiscovered: success dials host+port, toasts, closes the pc wizard, clears both latches and refreshes', async () => {
  reset()
  installDb()
  const h = host()
  h.wizardStep = 'pc'
  let busyInFlight = null
  dbImpl.syncPairRequest = () => {
    busyInFlight = [h.busy, h.connecting]
    return Promise.resolve({})
  }
  h.pairDiscovered({ host: '192.0.2.51', port: 58471 })
  await settle()
  assert.deepEqual(dbCalls, [['syncPairRequest', { host: '192.0.2.51', port: 58471 }]])
  assert.deepEqual(busyInFlight, [true, true], 'both latches engage before the dial')
  assert.deepEqual(toasts, [['success', 'sync.pairOkMsg']])
  assert.equal(wizardCloses, 1, 'pairing from inside the wizard closes it')
  assert.equal(h.wizardStep, null)
  assert.equal(h.busy, false, 'the busy latch always clears')
  assert.equal(h.connecting, false, 'the connecting latch always clears')
  assert.equal(refreshes, 1, 'the device list refreshes after the dial settles')
})

test('pairDiscovered: a specific failure maps through pairFailureKey, a reasonless one falls back generic', async () => {
  reset()
  installDb()
  dbImpl.syncPairRequest = () => Promise.reject(new Error('peer rejected pairing'))
  const h = host()
  h.pairDiscovered({ host: '192.0.2.52', port: 58471 })
  await settle()
  assert.deepEqual(toasts, [['error', 'sync.pairRejectedMsg']], 'the reject reason reaches the toast as the mapped key')
  assert.equal(h.busy, false)
  assert.equal(h.connecting, false)
  assert.equal(refreshes, 1, 'even a failed dial refreshes the list')

  reset()
  dbImpl.syncPairRequest = () => Promise.reject(new Error('mystery transport failure'))
  h.pairDiscovered({ host: '192.0.2.53', port: 58471 })
  await settle()
  assert.deepEqual(toasts, [['error', 'sync.pairFailGenericMsg']], 'no recognizable reason falls back to the generic copy')
})

/* ---------- connectPeer ---------- */

test('connectPeer: an unparsable address warns and never dials', async () => {
  reset()
  installDb()
  const h = host()
  h.connectHost = '1.2.3.4:abc' // one colon, invalid port — must not be dialed verbatim
  h.connectPeer()
  await settle()
  assert.deepEqual(dbCalls, [], 'the malformed address never reaches the transport')
  assert.deepEqual(toasts, [['warning', 'sync.connectInvalidAddress']])
  assert.equal(h.busy, false)
  assert.equal(h.connecting, false)

  h.connectHost = '   '
  h.connectPeer()
  await settle()
  assert.equal(dbCalls.length, 0, 'a blank field is the same no-dial path')
  assert.equal(toasts.length, 2)
})

test('connectPeer: busy or connecting host returns before even parsing', () => {
  reset()
  installDb()
  const h = host()
  h.busy = true
  h.connectHost = '192.0.2.54:58471'
  h.connectPeer()
  assert.deepEqual(dbCalls, [])
  assert.deepEqual(toasts, [])
  assert.equal(h.connectHost, '192.0.2.54:58471', 'the typed field is left alone for the user to retry')
})

test('connectPeer: host:port is split for the dial; success clears the field and closes the pc wizard', async () => {
  reset()
  installDb()
  const h = host()
  h.wizardStep = 'pc'
  h.connectHost = '192.0.2.54:58471'
  h.connectPeer()
  await settle()
  assert.deepEqual(dbCalls, [['syncPairRequest', { host: '192.0.2.54', port: 58471 }]])
  assert.deepEqual(toasts, [['success', 'sync.pairOkMsg']])
  assert.equal(h.connectHost, '', 'a successful dial clears the typed address')
  assert.equal(wizardCloses, 1)
  assert.equal(h.wizardStep, null)
  assert.equal(h.busy, false)
  assert.equal(h.connecting, false)
  assert.equal(refreshes, 1)

  reset()
  dbImpl.syncPairRequest = () => Promise.resolve({})
  h.connectHost = 'peer-a.example'
  h.connectPeer()
  await settle()
  assert.deepEqual(dbCalls[0], ['syncPairRequest', { host: 'peer-a.example', port: null }],
    'a bare host dials with a null port (main applies the default port)')
  assert.equal(wizardCloses, 0, 'outside the pc wizard a successful dial keeps the view')
})

test('connectPeer: a mapped failure toasts the reason and still resets the latches', async () => {
  reset()
  installDb()
  dbImpl.syncPairRequest = () => Promise.reject(new Error('operation timed out'))
  const h = host()
  h.connectHost = '192.0.2.55:58471'
  h.connectPeer()
  await settle()
  assert.deepEqual(toasts, [['error', 'sync.pairTimeoutMsg']])
  assert.notEqual(h.connectHost, '', 'the typed address is kept on failure so the user can retry')
  assert.equal(h.busy, false)
  assert.equal(h.connecting, false)
  assert.equal(refreshes, 1)
})

test('connectPeer: a SYNCHRONOUS dbCall throw is contained by the outer catch (latches reset, no toast)', async () => {
  reset()
  installDb()
  dbImpl.syncPairRequest = () => { throw new Error('bridge torn down mid-call') }
  const h = host()
  h.connectHost = '192.0.2.56:58471'
  h.connectPeer()
  await settle()
  assert.equal(dbCalls.length, 1, 'the dial was attempted once')
  assert.deepEqual(toasts, [], 'the promise chain never ran, so no chain-installed toast fired')
  assert.equal(h.busy, false, 'the outer catch still resets the busy latch')
  assert.equal(h.connecting, false)
})

/* ---------- submitPairing ---------- */

test('submitPairing: busy or connecting host never dials the code', () => {
  reset()
  installDb()
  const h = host()
  h.busy = true
  h.pairDraft = '123456'
  h.submitPairing()
  h.busy = false
  h.connecting = true
  h.submitPairing()
  assert.deepEqual(dbCalls, [])
  assert.deepEqual(toasts, [])
})

test('submitPairing: dials pairTarget, clears the draft, refreshes status and closes the pc wizard', async () => {
  reset()
  installDb()
  dbImpl.syncGetStatus = () => Promise.resolve({ enabled: true, peers: [{ deviceId: 'dev-1' }] })
  const h = host()
  h.wizardStep = 'pc'
  h.pairDraft = '654321'
  h.pairTarget = 'dev-1'
  h.submitPairing()
  await settle()
  assert.deepEqual(dbCalls[0], ['syncPairWithCode', { code: '654321', deviceId: 'dev-1' }])
  assert.deepEqual(toasts, [['success', 'sync.pairOkMsg']])
  assert.equal(h.pairDraft, '', 'the one-shot code is consumed')
  assert.deepEqual(h.status, { enabled: true, peers: [{ deviceId: 'dev-1' }] }, 'the post-pair status refresh lands')
  assert.equal(wizardCloses, 1)
  assert.equal(h.wizardStep, null)
  assert.equal(h.busy, false)
})

test('submitPairing: without an explicit target the first listed device id is dialed', async () => {
  reset()
  installDb()
  const h = host()
  h.pairDraft = '111111'
  h.pairTarget = ''
  h.manualPairTargets = [{ deviceId: 'mp-1', label: 'Manual pick' }]
  h.submitPairing()
  await settle()
  assert.deepEqual(dbCalls[0], ['syncPairWithCode', { code: '111111', deviceId: 'mp-1' }],
    'the manual-pair dialog target wins')

  reset()
  dbImpl.syncGetStatus = () => Promise.resolve({ enabled: true })
  const h2 = host()
  h2.pairDraft = '222222'
  h2.manualPairTargets = []
  h2.peers = [{ deviceId: 'peer-9' }]
  h2.submitPairing()
  await settle()
  assert.deepEqual(dbCalls[0], ['syncPairWithCode', { code: '222222', deviceId: 'peer-9' }],
    'the fallback walks down to the first discovered peer')
})

test('submitPairing: a failing post-pair status refresh is non-fatal — wizard still closes, latch clears', async () => {
  reset()
  installDb()
  dbImpl.syncGetStatus = () => Promise.reject(new Error('status door gone'))
  const realWarn = console.warn
  console.warn = (...a) => { warns.push(a) }
  const h = host()
  h.wizardStep = 'pc'
  h.pairDraft = '333333'
  h.pairTarget = 'dev-2'
  try {
    h.submitPairing()
    await settle()
  } finally {
    console.warn = realWarn
  }
  assert.deepEqual(toasts, [['success', 'sync.pairOkMsg']], 'the pair itself succeeded')
  assert.equal(warns.length, 1, 'the failure is logged, not swallowed silently')
  assert.match(String(warns[0][0]), /post-pair status refresh failed/)
  assert.equal(h.pairDraft, '')
  assert.equal(wizardCloses, 1, 'the flow completes despite the refresh failure')
  assert.equal(h.busy, false)
})

test('submitPairing: failures keep the draft, map the reason, fall back to the wrong-code copy', async () => {
  reset()
  installDb()
  dbImpl.syncPairWithCode = () => Promise.reject(new Error('peer throttled pairing attempts'))
  const h = host()
  h.pairDraft = '999999'
  h.pairTarget = 'dev-3'
  h.submitPairing()
  await settle()
  assert.deepEqual(toasts, [['error', 'sync.pairThrottledMsg']])
  assert.equal(h.pairDraft, '999999', 'a failed code is kept on screen for correction')
  assert.equal(wizardCloses, 0)
  assert.equal(h.busy, false)

  reset()
  dbImpl.syncPairWithCode = () => Promise.reject(new Error('bad code'))
  h.submitPairing()
  await settle()
  assert.deepEqual(toasts, [['error', 'sync.pairFailMsg']], 'an unrecognized reason lands on the wrong-code copy')
})
