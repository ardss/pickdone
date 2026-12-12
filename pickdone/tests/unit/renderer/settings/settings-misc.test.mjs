/**
 * Executed coverage for renderer/js/components/settings/settingsMisc.js — the SettingsModal
 * helper module. The two pure helpers (restoreSettingsTab / customAudioLabel) already run in
 * tests/unit/components/components.shims.test.mjs; this file covers the REST:
 *   - replayOnboarding — the fire-and-forget dynamic import means no other suite executes it:
 *     it must clear the tour LEDGER (localStorage key + the synced-blob mirror commit), close
 *     the settings modal, route to the today list, and schedule the hands-on journey 600ms out;
 *   - a rejected $router.push is swallowed by the module's own .catch (the journey still arms);
 *   - restoreSettingsTab's privacy-mode catch: a THROWING localStorage falls back to 'general'
 *     (the existing suite only covers the unknown-key fallback, never the throw), plus the
 *     full whitelist round-trip.
 *
 * runJourney(true) is scheduled but never fired here: in this host window.driver is absent,
 * so the real callback would no-op anyway — the test cancels the timer instead of sleeping.
 *
 * Run: node node_modules/vitest/vitest.mjs run tests/unit/renderer/settings/settings-misc.test.mjs
 */
import '../../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { restoreSettingsTab, replayOnboarding } from '../../../../renderer/js/components/settings/settingsMisc.js'
// Pre-warm the module replayOnboarding dynamic-imports, so its `import(...)` resolves from the
// cache on the next microtask instead of loading the tour/i18n chain mid-test.
import '../../../../renderer/js/utils/onboardingTours.js'

/** Settle the fire-and-forget dynamic import chain (module resolution + .then callback).
 *  Uses the raw setTimeout captured at load, so the settle wait itself never lands in a
 *  test's recorded-timer list. */
const rawSetTimeout = globalThis.setTimeout
const settle = () => new Promise(r => rawSetTimeout(r, 30))

test('replayOnboarding clears the tour ledger, closes settings, routes to today and schedules the journey', async () => {
  const appCommits = []
  const ctxCommits = []
  const pushes = []
  let scheduled = []
  const realSetTimeout = globalThis.setTimeout
  globalThis.setTimeout = (fn, ms, ...a) => {
    const id = realSetTimeout(fn, ms, ...a)
    scheduled.push([id, ms, fn])
    return id
  }
  const realClearTimeout = globalThis.clearTimeout
  globalThis.clearTimeout = id => { scheduled = scheduled.filter(x => x[0] !== id); return realClearTimeout(id) }
  // the ledger rides both the localStorage cache and the synced settings blob (window.appUI.$store)
  globalThis.localStorage.setItem('onboardingToursSeen', JSON.stringify({ journey: 1700000000000 }))
  globalThis.window.appUI = { $store: { commit: (t, p) => appCommits.push([t, p]) } }

  const ctx = {
    $store: { commit: (t, p) => ctxCommits.push([t, p]) },
    $router: { push: url => { pushes.push(url); return Promise.resolve() } }
  }
  try {
    replayOnboarding(ctx)
    await settle()
    assert.equal(globalThis.localStorage.getItem('onboardingToursSeen'), null,
      'the seen-ledger cache is cleared so the journey can run again')
    assert.deepEqual(appCommits, [['settings/updateSettings', { onboardingToursSeen: {} }]],
      'the blob mirror is cleared wholesale (merge-max only guards INBOUND patches)')
    assert.deepEqual(ctxCommits, [['ui/toggleSettings', false]], 'the settings modal closes first')
    assert.deepEqual(pushes, ['/todo-list/today'], 'the journey lives on the today list')
    assert.equal(scheduled.length, 1, 'exactly one delayed call is scheduled')
    assert.equal(scheduled[0][1], 600, 'the journey starts 600ms out (after the route settles)')
    assert.equal(typeof scheduled[0][2], 'function')
  } finally {
    globalThis.setTimeout = realSetTimeout
    globalThis.clearTimeout = realClearTimeout
    for (const [id] of scheduled) realClearTimeout(id)
    delete globalThis.window.appUI
  }
})

test('replayOnboarding: a rejected navigation is swallowed and the journey is still scheduled', async () => {
  const pushes = []
  const scheduled = []
  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  globalThis.setTimeout = (fn, ms, ...a) => {
    const id = realSetTimeout(fn, ms, ...a)
    scheduled.push([id, ms, fn])
    return id
  }
  globalThis.localStorage.setItem('onboardingToursSeen', '{"journey":1}')
  const ctx = {
    $store: { commit: () => {} },
    $router: { push: url => { pushes.push(url); return Promise.reject(new Error('route guard refused')) } }
  }
  try {
    replayOnboarding(ctx)
    await settle()
    assert.deepEqual(pushes, ['/todo-list/today'])
    assert.equal(scheduled.length, 1, 'a failed navigation must not kill the replay flow')
    assert.equal(globalThis.localStorage.getItem('onboardingToursSeen'), null,
      'the ledger is cleared regardless of the navigation outcome')
  } finally {
    globalThis.setTimeout = realSetTimeout
    for (const [id] of scheduled) realClearTimeout(id)
  }
})

test('restoreSettingsTab: a THROWING localStorage (privacy mode) falls back to general', () => {
  const realGet = globalThis.localStorage.getItem
  globalThis.localStorage.getItem = () => { throw new Error('storage blocked') }
  try {
    assert.equal(restoreSettingsTab(), 'general')
  } finally {
    globalThis.localStorage.getItem = realGet
  }
  // the fallback does not wedge the storage: a later read works again
  globalThis.localStorage.setItem('settingsTab', 'sync')
  assert.equal(restoreSettingsTab(), 'sync')
})

test('restoreSettingsTab: every whitelisted tab key round-trips; anything else lands on general', () => {
  const whitelist = ['general', 'appearance', 'calendar', 'shortcuts', 'tomato', 'ai', 'sync', 'cross', 'capture', 'data', 'about']
  for (const tab of whitelist) {
    globalThis.localStorage.setItem('settingsTab', tab)
    assert.equal(restoreSettingsTab(), tab, tab + ' must restore verbatim')
  }
  for (const junk of ['no-such-tab', '', 'GENERAL', 'general extra']) {
    globalThis.localStorage.setItem('settingsTab', junk)
    assert.equal(restoreSettingsTab(), 'general', JSON.stringify(junk) + ' is not a tab key')
  }
  globalThis.localStorage.removeItem('settingsTab')
})
