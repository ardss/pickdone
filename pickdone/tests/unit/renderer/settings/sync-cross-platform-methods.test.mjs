/**
 * Executed coverage for renderer/js/components/settings/syncCrossPlatformMethods.js — the
 * Phone/Web companion bridge + Add-Device wizard methods mixed into SettingsSyncTab.vue.
 * Elsewhere only connectBrowserExtension runs as a module (tests/unit/renderer/settings/
 * extension-connect.test.mjs) and the rest of the file is only SOURCE-PINNED, so 21 of the
 * 24 methods never execute under coverage.
 *
 * The method object is driven directly against a stub host (`this` bindings) and fake
 * window.crossPlatformAPI / window.extensionConnectAPI / window.todoAPI — the same seam the
 * extension-connect tests use. No DOM is required (the methods guard every document access),
 * no sockets: the bridge is always a resolved/rejected promise.
 *
 * Behavior under test:
 *   - refreshCross: missing/unavailable/failing bridge = silent; a status payload lands in
 *     crossStatus and pre-selects the first LAN address; the mobile wizard detects a newly
 *     paired device (live device row or a 'used' challenge) and tears down the countdown;
 *     an 'expired' challenge only flags the expiry; a revoked row never reads as paired;
 *   - the wizard lifecycle (open/back/close restores focus, clears timers and pairing state);
 *   - the web-companion launcher (todoAPI door, window.open fallback);
 *   - enableLanForWizard / onToggleLocalOnly (setLan semantics + error toasts, busy latch);
 *   - the device-type pill resolvers (localized presets, untranslated CLI presets, fallback);
 *   - alias editing (start guard, empty/unchanged draft cancels, save via setLabel);
 *   - the extension status/capture plumbing (refreshExtStatus default payload, embedded
 *     capture refresh, toggleExtDoor busy latch + guaranteed trailing refresh);
 *   - startPcWizard / startMobileWizard (enable-through-wizard, poll timer arming);
 *   - issueCrossPairing (label fallback, payload shaping, countdown, error toast);
 *   - startCrossCountdown (future = armed + seconds left, past = expired + timer cleared);
 *   - copyText (clipboard write, failure toast), askRevokeCross (confirm-gated revoke).
 *
 * Run: node node_modules/vitest/vitest.mjs run tests/unit/renderer/settings/sync-cross-platform-methods.test.mjs
 */
import '../../../support/shims.mjs'
import { test, beforeEach, afterEach } from 'vitest'
import assert from 'node:assert/strict'
import { syncCrossPlatformMethods } from '../../../../renderer/js/components/settings/syncCrossPlatformMethods.js'

// Small English lexicon: only the keys whose VALUE the assertions need to distinguish
// (preset labels, pill labels, tips). Everything else echoes the key.
const LOCALE = {
  'crossPlatform.pairPresetWeb': 'Web Browser',
  'crossPlatform.pairPresetPhone': 'My Phone',
  'crossPlatform.pairPresetTablet': 'My Tablet',
  'sync.deviceTypeWeb': 'Web device',
  'sync.deviceTypePhoneOnly': 'Phone device',
  'sync.deviceTypePhone': 'Companion device',
  'sync.aliasSaved': 'alias saved',
  'sync.aliasSaveFail': 'alias save failed',
  'sync.unpairDoneMsg': 'unpaired {name}',
  'sync.onlineTip': 'online now',
  'sync.offlineTip': 'offline now',
  'crossPlatform.copiedTip': 'copied to clipboard',
  'aiSettings.copyFailedMsg': 'copy failed'
}
const t = (key, params) => {
  let s = LOCALE[key] != null ? LOCALE[key] : key
  if (params) for (const [k, v] of Object.entries(params)) s = s.replaceAll('{' + k + '}', String(v))
  return s
}

const toasts = []
const confirms = []
const refreshes = []
const focusCalls = []

function host (extra = {}) {
  return {
    crossStatus: { running: false },
    selectedLanIp: '',
    wizardStep: null,
    wizardKind: null,
    wizardPairedSuccess: false,
    crossPairing: null,
    crossPairingExpired: false,
    crossPairSecondsLeft: null,
    busy: false,
    extConn: null,
    extConnBusy: false,
    relTick: 1,
    aliasEditingId: null,
    aliasDraft: '',
    pairLabel: '',
    pairScope: '',
    activeEndpoint: 'http://192.0.2.10:58471',
    enabled: true,
    _crossCountdownTimer: null,
    _wizardPollTimer: null,
    _wizardPrevFocus: null,
    $t: t,
    $message: {
      success: m => toasts.push(['success', m]),
      error: m => toasts.push(['error', m])
    },
    $nextTick: fn => Promise.resolve().then(fn),
    $refs: {},
    focusAliasInput: () => { focusCalls.push(1) },
    askConfirm (title, body, opts, onYes) { confirms.push([title, body, opts]); onYes() },
    refresh: () => refreshes.push(1),
    ...syncCrossPlatformMethods,
    ...extra
  }
}

function reset () {
  toasts.length = 0
  confirms.length = 0
  refreshes.length = 0
  focusCalls.length = 0
}

/* Every interval armed by the mixin (wizard poll, pairing countdown) is recorded and torn
   down after each test so no stray 2s tick leaks into a later test of this file. */
let liveIntervals = []
let realSetInterval
let realClearInterval
let prevNavigatorDesc
let fakeDoc = null

beforeEach(() => {
  reset()
  realSetInterval = globalThis.setInterval
  realClearInterval = globalThis.clearInterval
  liveIntervals = []
  globalThis.setInterval = (fn, ms, ...a) => { const id = realSetInterval(fn, ms, ...a); liveIntervals.push(id); return id }
  globalThis.clearInterval = id => realClearInterval(id)
  prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
})

afterEach(() => {
  globalThis.setInterval = realSetInterval
  globalThis.clearInterval = realClearInterval
  for (const id of liveIntervals) realClearInterval(id)
  delete globalThis.window.crossPlatformAPI
  delete globalThis.window.extensionConnectAPI
  delete globalThis.window.todoAPI
  delete globalThis.window.open
  delete globalThis.window.appUI
  if (prevNavigatorDesc) Object.defineProperty(globalThis, 'navigator', prevNavigatorDesc)
  else delete globalThis.navigator
  if (fakeDoc) { delete globalThis.document; fakeDoc = null }
})

/** Install a fake document whose only member is a pre-selected "focused" element. */
function useFakeDocument (activeElement) {
  fakeDoc = { activeElement }
  globalThis.document = fakeDoc
}

function withClipboard (impl, fn) {
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: impl }, configurable: true })
  return fn()
}

/* ---------- refreshCross ---------- */

test('refreshCross: a missing, door-less or failing bridge is a silent no-op', async () => {
  const h = host()
  const sentinel = { running: false, marker: 'untouched' }
  h.crossStatus = sentinel
  await h.refreshCross()
  assert.equal(h.crossStatus, sentinel, 'no bridge API at all')
  globalThis.window.crossPlatformAPI = {}
  await h.refreshCross()
  assert.equal(h.crossStatus, sentinel, 'the status door is missing')
  globalThis.window.crossPlatformAPI = { status: async () => { throw new Error('bridge down') } }
  await h.refreshCross()
  assert.equal(h.crossStatus, sentinel, 'a rejected status read is swallowed')
  globalThis.window.crossPlatformAPI = { status: async () => null }
  await h.refreshCross()
  assert.equal(h.crossStatus, sentinel, 'a null payload leaves the view alone')
})

test('refreshCross: a status payload lands and pre-selects the first LAN address once', async () => {
  const h = host()
  const st = { running: true, lanAddresses: ['192.0.2.10', '192.0.2.11'], devices: [], challenge: null }
  globalThis.window.crossPlatformAPI = { status: async () => st }
  await h.refreshCross()
  assert.equal(h.crossStatus, st)
  assert.equal(h.selectedLanIp, '192.0.2.10', 'the first advertised LAN address is pre-selected')

  await h.refreshCross()
  assert.equal(h.selectedLanIp, '192.0.2.10', 'an existing selection is never overwritten')
})

test('refreshCross: a live unrevoked device row (or a used challenge) completes the mobile wizard pairing', async () => {
  const h = host()
  h.wizardStep = 'mobile'
  h.crossPairing = { deviceId: 'dev-7', challengeId: 'ch-1' }
  h._crossCountdownTimer = 4242
  const cleared = []
  const realClear = globalThis.clearInterval
  globalThis.clearInterval = id => { cleared.push(id); return realClear(id) }
  const st = { running: true, devices: [{ deviceId: 'dev-7', revokedAt: null }], challenge: null }
  globalThis.window.crossPlatformAPI = { status: async () => st }
  await h.refreshCross()
  globalThis.clearInterval = realClear
  assert.equal(h.wizardPairedSuccess, true, 'the wizard flips to the success step')
  assert.equal(h.crossPairing, null, 'the pending pairing state is dropped')
  assert.deepEqual(cleared, [4242], 'the pairing countdown is stopped')
  assert.equal(h._crossCountdownTimer, null)
})

test('refreshCross: a revoked device row never reads as paired; a used challenge does', async () => {
  const h = host()
  h.wizardStep = 'mobile'
  h.crossPairing = { deviceId: 'dev-7', challengeId: 'ch-1' }
  globalThis.window.crossPlatformAPI = {
    status: async () => ({ running: true, devices: [{ deviceId: 'dev-7', revokedAt: 1700000000000 }], challenge: null })
  }
  await h.refreshCross()
  assert.equal(h.wizardPairedSuccess, false, 'a revoked row is not a pairing success')
  assert.notEqual(h.crossPairing, null, 'a revoked row keeps the pending pairing card up')

  h.crossPairing = { deviceId: 'dev-7', challengeId: 'ch-2' }
  globalThis.window.crossPlatformAPI = {
    status: async () => ({ running: true, devices: [], challenge: { challengeId: 'ch-9', state: 'used' } })
  }
  await h.refreshCross()
  assert.equal(h.wizardPairedSuccess, false, 'a challenge for another pairing id is ignored')

  h.crossPairing = { deviceId: 'dev-7', challengeId: 'ch-2' }
  globalThis.window.crossPlatformAPI = {
    status: async () => ({ running: true, devices: [], challenge: { challengeId: 'ch-2', state: 'used' } })
  }
  await h.refreshCross()
  assert.equal(h.wizardPairedSuccess, true, 'the consumed challenge completes the pairing')
  assert.equal(h.crossPairing, null)
})

test('refreshCross: an expired challenge only flags the expiry and keeps the pairing card', async () => {
  const h = host()
  h.wizardStep = 'mobile'
  h.crossPairing = { deviceId: 'dev-7', challengeId: 'ch-3' }
  globalThis.window.crossPlatformAPI = {
    status: async () => ({ running: true, devices: [], challenge: { challengeId: 'ch-3', state: 'expired' } })
  }
  await h.refreshCross()
  assert.equal(h.crossPairingExpired, true)
  assert.notEqual(h.crossPairing, null, 'the pairing card stays up so the user can re-issue')
  assert.equal(h.wizardPairedSuccess, false)
})

/* ---------- wizard lifecycle ---------- */

test('openAddWizard records the focused element and resets the wizard flags', () => {
  const prev = { focus: () => {} }
  useFakeDocument(prev)
  const h = host()
  h.wizardPairedSuccess = true
  h.crossPairingExpired = true
  h.openAddWizard()
  assert.equal(h.wizardStep, 'pick', 'the default entry step is the picker')
  assert.equal(h._wizardPrevFocus, prev, 'focus is captured for the close-time restore')
  assert.equal(h.wizardPairedSuccess, false)
  assert.equal(h.crossPairingExpired, false)
  h.openAddWizard('mobile')
  assert.equal(h.wizardStep, 'mobile', 'an explicit step is honored')
})

test('backToWizardPick drops the pairing card, both timers and the wizard flags', () => {
  const h = host()
  h.wizardStep = 'mobile'
  h.wizardPairedSuccess = true
  h.crossPairingExpired = true
  h.crossPairing = { deviceId: 'dev-1' }
  h._crossCountdownTimer = 11
  h._wizardPollTimer = 22
  const cleared = []
  const realClear = globalThis.clearInterval
  globalThis.clearInterval = id => { cleared.push(id); return realClear(id) }
  h.backToWizardPick()
  globalThis.clearInterval = realClear
  assert.equal(h.wizardStep, 'pick')
  assert.equal(h.wizardPairedSuccess, false)
  assert.equal(h.crossPairingExpired, false)
  assert.equal(h.crossPairing, null)
  assert.deepEqual(cleared.sort(), [11, 22], 'both wizard timers are stopped')
  assert.equal(h._crossCountdownTimer, null)
  assert.equal(h._wizardPollTimer, null)
})

test('closeAddWizard stops the timers and restores focus to the captured element', async () => {
  const focusCalls2 = []
  const prev = { focus: () => { focusCalls2.push(1) } }
  useFakeDocument(prev)
  const h = host()
  h.wizardStep = 'mobile'
  h.crossPairing = { deviceId: 'dev-1' }
  h._crossCountdownTimer = 31
  h._wizardPollTimer = 32
  h._wizardPrevFocus = prev
  h.closeAddWizard()
  await h.$nextTick(() => {})
  await new Promise(r => setTimeout(r, 5))
  assert.equal(h.wizardStep, null)
  assert.equal(h.crossPairing, null)
  assert.equal(h._crossCountdownTimer, null)
  assert.equal(h._wizardPollTimer, null)
  assert.equal(h._wizardPrevFocus, null, 'the captured element is released')
  assert.equal(focusCalls2.length, 1, 'focus goes back to the opener')
  assert.deepEqual(liveIntervals.filter(id => id === 31 || id === 32).length, 0)
})

test('closeAddWizard: a focus restore that throws (detached element) is swallowed', async () => {
  let attempted = 0
  const h = host()
  h._wizardPrevFocus = { focus () { attempted++; throw new Error('element detached') } }
  h.closeAddWizard()
  await new Promise(r => setTimeout(r, 5))
  assert.equal(attempted, 1, 'the restore was attempted once')
  assert.equal(h._wizardPrevFocus, null, 'and never retried')
})

/* ---------- openWebCompanion ---------- */

test('openWebCompanion: the shell door opens the companion URL; without it window.open is the fallback', () => {
  const h = host()
  const opened = []
  globalThis.window.todoAPI = { openExternal: url => opened.push(url) }
  h.openWebCompanion()
  assert.deepEqual(opened, ['https://pickdone.app/app/'])

  delete globalThis.window.todoAPI
  const winOpened = []
  globalThis.window.open = (url, target, features) => winOpened.push([url, target, features])
  h.openWebCompanion()
  assert.deepEqual(winOpened, [['https://pickdone.app/app/', '_blank', 'noopener']])
})

/* ---------- enableLanForWizard / onToggleLocalOnly ---------- */

test('enableLanForWizard: enables LAN, keeps the returned status, then issues the pairing', async () => {
  const h = host()
  h.pairScope = 'WRITE'
  const issued = []
  let busyInFlight = null
  globalThis.window.crossPlatformAPI = {
    setLan: async on => { busyInFlight = h.busy; return { on } },
    issuePairing: async (label, scope) => { issued.push([label, scope]); return { challengeId: 'ch-x', code: '111111', expiresAt: Date.now() + 60000, scope } }
  }
  await h.enableLanForWizard()
  assert.equal(busyInFlight, true, 'the busy latch engages during the toggle')
  assert.deepEqual(h.crossStatus, { on: true })
  assert.equal(h.busy, false)
  assert.equal(issued.length, 1, 'the wizard flows straight into issuing the pairing')
  assert.deepEqual(issued[0], ['My Phone', 'WRITE'], 'an empty label falls back to the phone preset')
})

test('enableLanForWizard: a failing setLan toasts the message, clears busy and never issues a pairing', async () => {
  const h = host()
  let issued = 0
  globalThis.window.crossPlatformAPI = {
    setLan: async () => { throw new Error('lan toggle rejected') },
    issuePairing: async () => { issued++ }
  }
  await h.enableLanForWizard()
  assert.deepEqual(toasts, [['error', 'lan toggle rejected']])
  assert.equal(h.busy, false)
  assert.equal(issued, 0)
})

test('onToggleLocalOnly: the switch is inverted into setLan; failures toast and clear busy', async () => {
  const h = host()
  const calls = []
  globalThis.window.crossPlatformAPI = {
    setLan: async on => { calls.push(on); return { running: on, lan: on } }
  }
  await h.onToggleLocalOnly(true)
  assert.deepEqual(calls, [false], 'local-only ON disables LAN discovery')
  assert.deepEqual(h.crossStatus, { running: false, lan: false })
  await h.onToggleLocalOnly(false)
  assert.deepEqual(calls, [false, true])
  assert.equal(h.busy, false)

  toasts.length = 0
  globalThis.window.crossPlatformAPI.setLan = async () => { throw new Error('toggle down') }
  await h.onToggleLocalOnly(true)
  assert.deepEqual(toasts, [['error', 'toggle down']])
  assert.equal(h.busy, false, 'the busy latch clears on failure too')

  toasts.length = 0
  delete globalThis.window.crossPlatformAPI
  await h.onToggleLocalOnly(true)
  assert.deepEqual(toasts, [], 'no bridge: silent no-op')
  assert.equal(h.busy, false)
})

/* ---------- device pill resolvers ---------- */

test('crossDeviceFresh reads lastSeenAt within the 15-minute window (string stamps coerced)', () => {
  const h = host()
  assert.equal(h.crossDeviceFresh({ lastSeenAt: Date.now() - 60 * 1000 }), true)
  assert.equal(h.crossDeviceFresh({ lastSeenAt: String(Date.now() - 60 * 1000) }), true, 'numeric strings are coerced')
  assert.equal(h.crossDeviceFresh({ lastSeenAt: Date.now() - 15 * 60 * 1000 - 1000 }), false, 'past the window = offline')
  assert.equal(h.crossDeviceFresh({ lastSeenAt: Date.now() - 15 * 60 * 1000 + 1000 }), true, 'just inside the window')
  assert.equal(h.crossDeviceFresh({}), false, 'no stamp = offline')
  assert.equal(h.crossDeviceFresh(null), false, 'a null device is offline, never a crash')
})

test('crossDeviceKind resolves the localized wizard presets, then the untranslated CLI presets, then companion', () => {
  const h = host()
  assert.equal(h.crossDeviceKind({ label: 'Web Browser' }), 'web', 'the localized web preset')
  assert.equal(h.crossDeviceKind({ label: '  Web Browser  ' }), 'web', 'labels are trimmed before matching')
  assert.equal(h.crossDeviceKind({ label: 'My Phone' }), 'phone', 'the localized phone preset')
  assert.equal(h.crossDeviceKind({ label: 'My Tablet' }), 'phone', 'the localized tablet preset reads as phone')
  assert.equal(h.crossDeviceKind({ label: 'web' }), 'web', 'untranslated preset from an older build')
  assert.equal(h.crossDeviceKind({ label: 'web companion' }), 'web')
  assert.equal(h.crossDeviceKind({ label: 'phone' }), 'phone')
  assert.equal(h.crossDeviceKind({ label: 'tablet' }), 'phone')
  assert.equal(h.crossDeviceKind({ label: 'mobile' }), 'phone')
  assert.equal(h.crossDeviceKind({ label: 'Lab Laptop' }), 'companion', 'a custom alias is a generic companion')
  assert.equal(h.crossDeviceKind(null), 'companion', 'no device at all is still a safe companion pill')
  assert.equal(h.crossDeviceKind({ label: '   ' }), 'companion', 'a blank label never matches a preset')
})

test('crossDeviceTypeLabel and dotTipForCross ride the kind + freshness resolvers', () => {
  const h = host()
  assert.equal(h.crossDeviceTypeLabel({ label: 'Web Browser' }), 'Web device')
  assert.equal(h.crossDeviceTypeLabel({ label: 'My Phone' }), 'Phone device')
  assert.equal(h.crossDeviceTypeLabel({ label: 'Lab Laptop' }), 'Companion device')
  assert.equal(h.dotTipForCross({ lastSeenAt: Date.now() - 1000 }), 'online now')
  assert.equal(h.dotTipForCross({ lastSeenAt: Date.now() - 3600 * 1000 }), 'offline now')
  assert.equal(h.dotTipForCross(null), 'offline now')
})

/* ---------- alias editing ---------- */

test('startCrossAlias guards the input and seeds the draft; saveCrossAlias cancels empty or unchanged drafts', async () => {
  const h = host()
  h.startCrossAlias(null)
  h.startCrossAlias({ label: 'x' })
  assert.equal(h.aliasEditingId, null, 'no device id: nothing to edit')
  h.startCrossAlias({ deviceId: 'dev-5', label: 'Desk' })
  assert.equal(h.aliasEditingId, 'cp:dev-5')
  assert.equal(h.aliasDraft, 'Desk')
  assert.equal(focusCalls.length, 1, 'the input takes focus')

  h.aliasDraft = '   '
  await h.saveCrossAlias({ deviceId: 'dev-5' })
  assert.equal(h.aliasEditingId, null, 'an EMPTY input cancels the edit')
  assert.deepEqual(toasts, [], 'cancelling is silent')

  globalThis.window.crossPlatformAPI = { setLabel: async () => { throw new Error('should not be called') } }
  h.aliasEditingId = 'cp:dev-5'
  h.aliasDraft = 'Desk'
  await h.saveCrossAlias({ deviceId: 'dev-5', label: 'Desk' })
  assert.equal(h.aliasEditingId, null, 'an unchanged draft is a silent no-op')
  assert.deepEqual(toasts, [])
})

test('saveCrossAlias: a real rename goes through setLabel with a success toast; failures toast localized', async () => {
  const h = host()
  const labels = []
  globalThis.window.crossPlatformAPI = {
    setLabel: async (deviceId, alias) => { labels.push([deviceId, alias]); return { running: true, devices: [] } }
  }
  h.aliasEditingId = 'cp:dev-5'
  h.aliasDraft = 'Desk Alias'
  await h.saveCrossAlias({ deviceId: 'dev-5', label: 'Desk' })
  assert.deepEqual(labels, [['dev-5', 'Desk Alias']])
  assert.deepEqual(h.crossStatus, { running: true, devices: [] }, 'the refreshed status payload lands')
  assert.deepEqual(toasts, [['success', 'alias saved']])

  toasts.length = 0
  globalThis.window.crossPlatformAPI.setLabel = async () => { throw new Error('rename rejected') }
  h.aliasEditingId = 'cp:dev-6'
  h.aliasDraft = 'Other'
  await h.saveCrossAlias({ deviceId: 'dev-6', label: '' })
  assert.deepEqual(toasts, [['error', 'alias save failed']])
  assert.equal(h.busy, false, 'the alias flow never touches the busy latch')

  toasts.length = 0
  delete globalThis.window.crossPlatformAPI
  h.aliasEditingId = 'cp:dev-7'
  h.aliasDraft = 'Third'
  await h.saveCrossAlias({ deviceId: 'dev-7', label: 'old' })
  assert.deepEqual(toasts, [], 'a missing bridge is a silent no-op (the edit id is still released)')
  assert.equal(h.aliasEditingId, null)

  // a stale editing id (user moved on to another row) never saves
  globalThis.window.crossPlatformAPI = { setLabel: async () => { throw new Error('should not be called') } }
  h.aliasEditingId = 'cp:dev-8'
  h.aliasDraft = 'New'
  await h.saveCrossAlias({ deviceId: 'dev-9', label: 'old' })
  assert.deepEqual(toasts, [])
})

/* ---------- extensions section plumbing ---------- */

test('refreshExtStatus: payload lands, a null payload falls back to the closed-door default, failures are silent', async () => {
  const h = host()
  const sentinel = { door: { enabled: true } }
  h.extConn = sentinel
  await h.refreshExtStatus()
  assert.equal(h.extConn, sentinel, 'no bridge API: untouched')
  globalThis.window.extensionConnectAPI = { status: async () => ({ door: { enabled: true, port: 7791 }, listening: true }) }
  await h.refreshExtStatus()
  assert.deepEqual(h.extConn, { door: { enabled: true, port: 7791 }, listening: true })
  globalThis.window.extensionConnectAPI.status = async () => null
  await h.refreshExtStatus()
  assert.deepEqual(h.extConn, { door: { enabled: false, endpoint: null, port: null }, lastAuthAt: 0, listening: false, bindError: null },
    'a null payload reads as the fully closed door')
  globalThis.window.extensionConnectAPI.status = async () => { throw new Error('bridge gone') }
  await h.refreshExtStatus()
  assert.deepEqual(h.extConn.door, { enabled: false, endpoint: null, port: null }, 'the previous status survives a failed read')
})

test('refreshEmbeddedCapture pushes a refresh into the embedded capture tab when present', () => {
  const h = host()
  h.refreshEmbeddedCapture() // no ref: silent
  const refreshed = []
  h.$refs.captureTab = { refresh: () => refreshed.push(1) }
  h.refreshEmbeddedCapture()
  assert.deepEqual(refreshed, [1])
  h.$refs.captureTab = {} // a ref without the door: silent too
  h.refreshEmbeddedCapture()
  assert.equal(refreshed.length, 1)
})

test('openExtensionsFromWizard closes the wizard and scrolls to the extensions section', async () => {
  const h = host()
  h.wizardStep = 'mobile'
  h.crossPairing = { deviceId: 'dev-1' }
  h._crossCountdownTimer = 55
  const scrolls = []
  h.$refs.extensionsSection = { scrollIntoView: opts => scrolls.push(opts) }
  h.openExtensionsFromWizard()
  await new Promise(r => setTimeout(r, 5))
  assert.equal(h.wizardStep, null, 'the wizard is closed first (it is a plain link, not a device tile)')
  assert.equal(h.crossPairing, null)
  assert.equal(h._crossCountdownTimer, null, 'the wizard teardown includes the timers')
  assert.deepEqual(scrolls, [{ behavior: 'smooth', block: 'start' }], 'the page lands on the extensions section')

  h.$refs.extensionsSection = {} // a ref without scrollIntoView: silent
  h.openExtensionsFromWizard()
  await new Promise(r => setTimeout(r, 5))
  assert.equal(scrolls.length, 1)
})

test('toggleExtDoor: delegates to the capture tab under the busy latch and always refreshes the status', async () => {
  const h = host()
  h.extConnBusy = true
  h.$refs.captureTab = { toggleCapture: async () => { throw new Error('should not run while busy') } }
  await h.toggleExtDoor(true)
  h.extConnBusy = false

  let busyInFlight = null
  const toggles = []
  h.$refs.captureTab = { toggleCapture: async v => { busyInFlight = h.extConnBusy; toggles.push(v) } }
  await h.toggleExtDoor(true)
  assert.deepEqual(toggles, [true])
  assert.equal(busyInFlight, true, 'the latch is engaged while the tab toggles')
  assert.equal(h.extConnBusy, false, 'the latch always clears')
  assert.deepEqual(h.extConn, null, 'the trailing refreshExtStatus ran (no bridge: left as-is)')

  h.$refs.captureTab = { toggleCapture: async () => { throw new Error('capture tab broken') } }
  await assert.rejects(() => h.toggleExtDoor(false), /capture tab broken/,
    'the rejection propagates after the finally bookkeeping')
  assert.equal(h.extConnBusy, false, 'even a failing toggle clears the latch')
})

/* ---------- wizard entry flows ---------- */

test('startPcWizard: an already-enabled host just opens the pc step; a disabled one is enabled first', async () => {
  const dbCalls = []
  globalThis.window.todoAPI = { dbCall: (op, params) => { dbCalls.push([op, params]); return Promise.resolve({}) } }
  const h = host()
  await h.startPcWizard()
  assert.equal(h.wizardStep, 'pc')
  assert.deepEqual(dbCalls, [], 'enabled: no enable round-trip')
  assert.equal(refreshes.length, 0)

  h.enabled = false
  await h.startPcWizard()
  assert.deepEqual(dbCalls, [['syncSetEnabled', { enabled: true }]])
  assert.equal(refreshes.length, 1, 'the tab re-reads its status after enabling')
})

test('startPcWizard: a failing enable is swallowed and the wizard still opens', async () => {
  globalThis.window.todoAPI = { dbCall: () => Promise.reject(new Error('sync node refused')) }
  const h = host()
  h.enabled = false
  await h.startPcWizard()
  assert.equal(h.wizardStep, 'pc')
  assert.equal(refreshes.length, 0)
})

test('startMobileWizard: web kind presets the label, enables the bridge when idle, issues a pairing and arms the poll', async () => {
  const h = host()
  const setEnabledCalls = []
  const st = { running: true, lan: true }
  globalThis.window.crossPlatformAPI = {
    setEnabled: async (on, opts) => { setEnabledCalls.push([on, opts]); return st },
    issuePairing: async (label, scope) => ({ challengeId: 'ch-m', code: '246800', expiresAt: Date.now() + 60000, scope })
  }
  await h.startMobileWizard('web')
  assert.equal(h.wizardKind, 'web')
  assert.equal(h.pairLabel, 'Web Browser')
  assert.equal(h.pairScope, 'WRITE', 'pairing is always WRITE since the scope UI left')
  assert.equal(h.wizardStep, 'mobile')
  assert.deepEqual(setEnabledCalls, [[true, { lan: true }]])
  assert.equal(h.crossStatus, st)
  assert.notEqual(h.crossPairing, null, 'a pairing was issued')
  assert.notEqual(h._wizardPollTimer, null, 'the 2s status poll is armed')
  assert.equal(h.wizardPairedSuccess, false)
  assert.equal(h.crossPairingExpired, false)
})

test('startMobileWizard: an already-running bridge is not re-enabled; a failing enable still pairs', async () => {
  const h = host()
  let setEnabledCalls = 0
  globalThis.window.crossPlatformAPI = {
    setEnabled: async () => { setEnabledCalls++; return { running: true } },
    issuePairing: async () => ({ challengeId: 'ch-n', code: '135790', expiresAt: Date.now() + 60000, scope: 'WRITE' })
  }
  h.crossStatus = { running: true }
  await h.startMobileWizard()
  assert.equal(h.wizardKind, 'phone', 'the default kind is phone')
  assert.equal(h.pairLabel, 'My Phone')
  assert.equal(setEnabledCalls, 0, 'a running bridge is left alone')
  assert.notEqual(h.crossPairing, null)

  toasts.length = 0
  globalThis.window.crossPlatformAPI.setEnabled = async () => { throw new Error('enable refused') }
  h.crossStatus = { running: false }
  await h.startMobileWizard('tablet-not-a-kind')
  assert.equal(h.wizardKind, 'phone', 'any non-web kind lands on phone')
  assert.deepEqual(toasts, [], 'a refused enable is swallowed silently')
  assert.notEqual(h.crossPairing, null, 'the pairing is still issued')
})

/* ---------- issueCrossPairing / countdown ---------- */

test('issueCrossPairing: guards leave the pending pairing untouched', async () => {
  const h = host()
  h.pairLabel = 'My Phone'
  await h.issueCrossPairing()
  assert.equal(h.crossPairing, null, 'no bridge API')
  globalThis.window.crossPlatformAPI = {}
  await h.issueCrossPairing()
  assert.equal(h.crossPairing, null, 'the issuePairing door is missing')
  h.busy = true
  globalThis.window.crossPlatformAPI = { issuePairing: async () => ({}) }
  await h.issueCrossPairing()
  assert.equal(h.crossPairing, null, 'a busy host never re-issues')
})

test('issueCrossPairing: the issued challenge shapes the pairing card and starts the countdown', async () => {
  const h = host()
  const expiresAt = Date.now() + 60000
  globalThis.window.crossPlatformAPI = {
    issuePairing: async (label, scope) => ({ challengeId: 'ch-9', code: '246810', deviceId: 'dev-3', expiresAt, scope })
  }
  h.pairLabel = '  Desk Phone  '
  h.pairScope = 'WRITE'
  await h.issueCrossPairing()
  assert.deepEqual(h.crossPairing, {
    challengeId: 'ch-9',
    code: '246810',
    deviceId: 'dev-3',
    endpoint: 'http://192.0.2.10:58471',
    expiresAt,
    scope: 'WRITE'
  })
  assert.ok(h.crossPairSecondsLeft > 55 && h.crossPairSecondsLeft <= 60, 'the countdown starts near the full window')
  assert.notEqual(h._crossCountdownTimer, null, 'the countdown timer is armed')
  assert.equal(h.busy, false)
})

test('issueCrossPairing: without a device id the trimmed label stands in; without a label the preset does', async () => {
  const h = host()
  globalThis.window.crossPlatformAPI = {
    issuePairing: async () => ({ challengeId: 'ch-10', code: '111222', expiresAt: Date.now() + 60000, scope: 'WRITE' })
  }
  h.pairLabel = '  Desk Phone  '
  await h.issueCrossPairing()
  assert.equal(h.crossPairing.deviceId, 'Desk Phone', 'the label is the stand-in id')

  h.pairLabel = '   '
  await h.issueCrossPairing()
  assert.equal(h.crossPairing.deviceId, 'My Phone', 'a blank label falls back to the phone preset')
})

test('issueCrossPairing: a rejected issue toasts the message and releases the busy latch', async () => {
  const h = host()
  globalThis.window.crossPlatformAPI = {
    issuePairing: async () => { throw new Error('pairing door closed') }
  }
  h.pairLabel = 'My Phone'
  await h.issueCrossPairing()
  assert.deepEqual(toasts, [['error', 'pairing door closed']])
  assert.equal(h.crossPairing, null)
  assert.equal(h.busy, false, 'the latch clears in the finally')
  assert.equal(h.crossPairingExpired, false, 'the expiry flag was reset before the attempt')
})

test('startCrossCountdown: a future expiry arms the timer; a past one flags the expiry at zero', () => {
  const h = host()
  h.startCrossCountdown(Date.now() + 30 * 1000)
  assert.ok(h.crossPairSecondsLeft > 28 && h.crossPairSecondsLeft <= 30)
  assert.notEqual(h._crossCountdownTimer, null)
  assert.equal(h.crossPairingExpired, false)
  realClearInterval(h._crossCountdownTimer)

  h.startCrossCountdown(Date.now() - 5000)
  assert.equal(h.crossPairSecondsLeft, 0, 'a past expiry clamps to zero')
  assert.equal(h.crossPairingExpired, true, 'the expiry flag is raised by the first tick')
  realClearInterval(h._crossCountdownTimer)

  h._crossCountdownTimer = 77
  const cleared = []
  const realClear = globalThis.clearInterval
  globalThis.clearInterval = id => { cleared.push(id); return realClear(id) }
  h.startCrossCountdown(Date.now() + 30000)
  globalThis.clearInterval = realClear
  assert.deepEqual(cleared, [77], 're-arming stops the previous timer first')
  realClearInterval(h._crossCountdownTimer)
})

/* ---------- copyText ---------- */

test('copyText: a truthy text is written to the clipboard with a success toast; failures toast localized', async () => {
  const h = host()
  await h.copyText('')
  assert.deepEqual(toasts, [], 'an empty text never touches the clipboard')

  const written = []
  await withClipboard({ writeText: async s => { written.push(s) } }, () => h.copyText('246810'))
  assert.deepEqual(written, ['246810'])
  assert.deepEqual(toasts, [['success', 'copied to clipboard']])

  toasts.length = 0
  await withClipboard({ writeText: async () => { throw new Error('clipboard blocked') } }, () => h.copyText('246810'))
  assert.deepEqual(toasts, [['error', 'copy failed']])
})

/* ---------- askRevokeCross ---------- */

test('askRevokeCross: guards skip the dialog; the confirmed flow revokes and toasts the device name', async () => {
  const h = host()
  h.askRevokeCross(null)
  h.askRevokeCross({ label: 'x' })
  h.busy = true
  h.askRevokeCross({ deviceId: 'dev-4', label: 'Desk' })
  assert.deepEqual(confirms, [], 'no dialog while busy or without a device id')
  h.busy = false

  globalThis.window.crossPlatformAPI = {
    revoke: async deviceId => ({ running: true, devices: [] })
  }
  h.askRevokeCross({ deviceId: 'dev-4', label: 'Desk' })
  assert.deepEqual(confirms, [['sync.disconnectConfirmTitle', 'sync.disconnectConfirmBody', { name: 'Desk' }]],
    'the confirm names the device label')
  await new Promise(r => setTimeout(r, 5))
  assert.deepEqual(h.crossStatus, { running: true, devices: [] })
  assert.deepEqual(toasts, [['success', 'unpaired Desk']])
  assert.equal(h.busy, false)

  toasts.length = 0
  globalThis.window.crossPlatformAPI.revoke = async () => { throw new Error('revoke rejected') }
  h.askRevokeCross({ deviceId: 'dev-5', label: '' })
  await new Promise(r => setTimeout(r, 5))
  assert.deepEqual(toasts, [['error', 'revoke rejected']], 'an unlabeled device falls back to its id in the copy')
  assert.equal(h.busy, false)
})

test('askRevokeCross: a bridge without the revoke door makes the confirmed flow a silent no-op', async () => {
  const h = host()
  globalThis.window.crossPlatformAPI = {}
  h.askRevokeCross({ deviceId: 'dev-6', label: 'Desk' })
  assert.deepEqual(confirms.length, 1)
  await new Promise(r => setTimeout(r, 5))
  assert.deepEqual(toasts, [])
  assert.equal(h.busy, false)
})
