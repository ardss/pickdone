/** Contract tests for the shared tomato/format/repeatSettings modules:
 *  - renderer/js/utils/tomatoShared.js (the shared tomato countdown/format/dedupe trio, covered
 *    directly here so a refactor cannot silently drop it);
 *  - shared/sanitize-text.mjs (both exports incl. stripDangerous);
 *  - renderer/js/store/repeatSettings.js (mutations + LS write-through + blob adoption).
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'

import {
  remainSecOf, focusedElapsedSec, phaseToken, dedupeById, formatMMSS, mmToHHmm,
  secToHHmmss, isStaleTomatoCmd, expiredTomatoReceipt, TOMATO_CMD_TTL_MS,
} from '../../../renderer/js/utils/tomatoShared.js'
import { sanitizeText, stripDangerous } from '../../../shared/sanitize-text.mjs'
import repeatSettings from '../../../renderer/js/store/repeatSettings.js'
import { REPEAT_DEFAULTS } from '../../../renderer/js/utils/repeat.js'

/* ---------- tomatoShared.js ---------- */

test('remainSecOf: null when not running or startedAt missing', () => {
  assert.equal(remainSecOf('default', Date.now(), 25, 5), null)
  assert.equal(remainSecOf('startRestTime', null, 25, 5), null)
  assert.equal(remainSecOf('startTomatoTime', undefined, 25, 5), null)
})

test('remainSecOf: focus countdown floors and clamps to 0', () => {
  const now = 1_000_000_000_000
  const startedAt = now - 60_000 // 1min elapsed of a 25min focus
  assert.equal(remainSecOf('startTomatoTime', startedAt, 25, 5, now), 24 * 60)
  // clock skew: startedAt in the future must not go negative-elapsed (clamp to 0 first)
  assert.equal(remainSecOf('startTomatoTime', now + 30_000, 25, 5, now), 25 * 60)
  // past the end: clamped to 0
  assert.equal(remainSecOf('startTomatoTime', now - 26 * 60_000, 25, 5, now), 0)
})

test('remainSecOf: rest countdown defaults to 5min when restTime missing', () => {
  const now = 1_000_000_000_000
  assert.equal(remainSecOf('startRestTime', now, null, null, now), 5 * 60)
  assert.equal(remainSecOf('startRestTime', now, 25, 10, now), 10 * 60)
})

test('focusedElapsedSec: null/absent startedAt → 0, floored elapsed, negative clamped', () => {
  const now = 1_000_000_000_000
  assert.equal(focusedElapsedSec(null, now), 0)
  assert.equal(focusedElapsedSec(undefined, now), 0)
  assert.equal(focusedElapsedSec(now - 90_500, now), 90)
  assert.equal(focusedElapsedSec(now + 5_000, now), 0)
})

test('phaseToken: identity is status:startedAt', () => {
  assert.equal(phaseToken('startTomatoTime', 123), 'startTomatoTime:123')
  assert.notEqual(phaseToken('startRestTime', 123), phaseToken('startTomatoTime', 123))
})

test('dedupeById: keeps first per tomatoId, keeps id-less rows, tolerates null list', () => {
  const a = { tomatoId: 't1', v: 1 }
  const b = { tomatoId: 't1', v: 2 }
  const c = { v: 3 }
  assert.deepEqual(dedupeById([a, b, c, null]), [a, c, null])
  assert.deepEqual(dedupeById(null), [])
  assert.deepEqual(dedupeById(undefined), [])
})

test('formatMMSS: floors, pads, clamps negatives to 0', () => {
  assert.equal(formatMMSS(0), '00:00')
  assert.equal(formatMMSS(65), '01:05')
  assert.equal(formatMMSS(61.9), '01:01')
  assert.equal(formatMMSS(-3), '00:00')
  assert.equal(formatMMSS(NaN), '00:00')
  assert.equal(formatMMSS(3600), '60:00')
})

test('mmToHHmm: rounds and clamps to 0..1439', () => {
  assert.equal(mmToHHmm(0), '00:00')
  assert.equal(mmToHHmm(90), '01:30')
  assert.equal(mmToHHmm(1439), '23:59')
  assert.equal(mmToHHmm(1500), '23:59')
  assert.equal(mmToHHmm(-5), '00:00')
  assert.equal(mmToHHmm('x'), '00:00')
  assert.equal(mmToHHmm(90.4), '01:30')
})

test('secToHHmmss: rounds, pads, clamps', () => {
  assert.equal(secToHHmmss(3661), '01:01:01')
  assert.equal(secToHHmmss(59), '00:00:59')
  assert.equal(secToHHmmss(-5), '00:00:00')
  assert.equal(secToHHmmss(3599.6), '01:00:00')
})

test('stale CLI tomato cmd + expired receipt contract', () => {
  assert.equal(TOMATO_CMD_TTL_MS, 60000)
  const now = 1_000_000_000_000
  assert.equal(isStaleTomatoCmd(null, now), true)
  assert.equal(isStaleTomatoCmd({}, now), true)
  assert.equal(isStaleTomatoCmd({ at: now - 1000 }, now), false)
  assert.equal(isStaleTomatoCmd({ at: now - TOMATO_CMD_TTL_MS - 1 }, now), true)
  assert.deepEqual(
    expiredTomatoReceipt({ seq: 7 }, now),
    { seq: 7, status: 'expired', error: 'stale command (>60s)', at: now })
  assert.deepEqual(
    expiredTomatoReceipt(null, now).seq, 0)
})

/* ---------- shared/sanitize-text.mjs ---------- */

test('sanitizeText: strips control/RTL/bidi chars, collapses whitespace, truncates', () => {
  assert.equal(sanitizeText(null), '')
  assert.equal(sanitizeText(undefined), '')
  assert.equal(sanitizeText('ab\u0000\u0007cd'), 'abcd')
  assert.equal(sanitizeText('a\u202eb\u2066c\u2069d'), 'abcd') // RLO + LRI/FSI/PDI
  assert.equal(sanitizeText('a\u200eb\uFEFFc'), 'abc') // LRM + BOM
  assert.equal(sanitizeText('a  b'), 'a b') // whitespace collapse
  assert.equal(sanitizeText('x\ty'), 'xy') // tab is a control char (U+0009): CONTROL_RE strips it before the tab branch
  assert.equal(sanitizeText('x'.repeat(6000)).length, 5000) // default cap
  assert.equal(sanitizeText('abcdef', 3), 'abc') // explicit cap
  assert.equal(stripDangerous('ok 1\u0002'), 'ok 1') // strips dangerous, keeps whitespace, no truncation
  assert.equal(stripDangerous(null), '')
  assert.equal(sanitizeText('keep   spacing'), 'keep spacing')
})

/* ---------- renderer/js/store/repeatSettings.js ---------- */

test('repeatSettings store: defaults seed, updateSettings writes LS + mirrors blob, updateFromBlob adopts', () => {
  const lsRef = globalThis.localStorage
  // fresh LS → state starts as REPEAT_DEFAULTS
  lsRef.removeItem('repeatSettingsV2State')
  // re-import not possible without a loader; emulate load() by checking the module's shape
  assert.equal(typeof repeatSettings.mutations.updateSettings, 'function')
  assert.equal(typeof repeatSettings.mutations.updateFromBlob, 'function')

  const state = { ...REPEAT_DEFAULTS }
  const mirrored = []
  const rootStore = { commit (m, p) { mirrored.push([m, p]) } }
  // W22 P2: probe keys switched to DECLARED REPEAT_DEFAULTS keys (workRest/workFocus were never in
  // the schema — they used to slip in via the bare assign; the key-level whitelist now drops them,
  // see repeat-settings-key-whitelist.test.mjs). updateSettings stays the direct user-change path.
  repeatSettings.mutations.updateSettings.call(rootStore, state, { repeatInterval: 7 })
  assert.equal(state.repeatInterval, 7)
  assert.deepEqual(JSON.parse(lsRef.getItem('repeatSettingsV2State')).repeatInterval, 7)
  assert.deepEqual(mirrored, [['settings/updateSettings', { repeatDefaultSettings: { ...state } }]])

  // inbound blob adoption: object adopted + LS write-through, no re-commit
  mirrored.length = 0
  repeatSettings.mutations.updateFromBlob.call(rootStore, state, { repeatMonthCount: 30 })
  assert.equal(state.repeatMonthCount, 30)
  assert.deepEqual(JSON.parse(lsRef.getItem('repeatSettingsV2State')).repeatMonthCount, 30)
  assert.deepEqual(mirrored, [])

  // invalid blobs ignored
  const before = { ...state }
  repeatSettings.mutations.updateFromBlob.call(rootStore, state, null)
  repeatSettings.mutations.updateFromBlob.call(rootStore, state, [1, 2])
  repeatSettings.mutations.updateFromBlob.call(rootStore, state, 'x')
  assert.deepEqual(state, before)
})
