/**
 * settings-schema pure helpers, driven through their real exports (the store re-exports these
 * names unchanged; here they are imported from the schema module itself):
 *   - coerceNumericSettings: declaration-driven numeric-string coercion, never a blanket cast
 *   - sanitizeSettingsPatch: unknown junk dropped, secrets stripped, null tombstones revert to
 *     defaults, enum membership enforced, shortcut maps merge over the CURRENT state, array
 *     entries filtered, workEpisode legacy shape collapsed — and the result range-clamped
 *   - isLegalAppLocale: the single locale gate over the manifest enum
 *   - clampNumericSettings: the shared manifest ranges (min/max) as the last gate
 *   - mergeTourMap / canonicalJson / mainConsumedSettingsDiff / tomatoLedgerPatch
 * Run: node --test tests/unit/renderer/settings-schema-pure-helpers.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import {
  DEFAULT_SETTINGS,
  SETTING_RANGES,
  coerceNumericSettings,
  sanitizeSettingsPatch,
  isLegalAppLocale,
  clampNumericSettings,
  mergeTourMap,
  canonicalJson,
  mainConsumedSettingsDiff,
  tomatoLedgerPatch
} from '../../../renderer/js/store/settings-schema.js'

/* ---------- coerceNumericSettings ---------- */

test('coerceNumericSettings coerces numeric strings ONLY where the default declares a number', () => {
  const out = coerceNumericSettings({
    dailyTomatoTarget: '8',        // declared number → coerced
    todoBoxCategoryId: '-1',       // declared number → coerced
    appLocale: '2',                // declared string → untouched (a locale that looks numeric stays a string)
    tomatoTime: 'abc',             // non-numeric string → untouched
    foldedTodoList: ['today-done'], // declared array → untouched
    unknownKey: '5'                // not declared → untouched
  })
  assert.equal(out.dailyTomatoTarget, 8)
  assert.equal(out.todoBoxCategoryId, -1)
  assert.equal(out.appLocale, '2')
  assert.equal(out.tomatoTime, 'abc')
  assert.deepEqual(out.foldedTodoList, ['today-done'])
  assert.equal(out.unknownKey, '5')
  // an empty/whitespace string is NOT coerced (Number('') is 0 — the historic foot-gun)
  const blank = coerceNumericSettings({ autoBackupKeep: '  ' })
  assert.equal(blank.autoBackupKeep, '  ')
})

/* ---------- sanitizeSettingsPatch ---------- */

test('sanitizeSettingsPatch drops unknown keys and strips secret keys regardless of value', () => {
  const out = sanitizeSettingsPatch({ sortMode: 'created', rogueKey: { x: 1 }, securityLockPassword: 'h4x', securityLockQuestion: 'q' })
  assert.deepEqual(out, { sortMode: 'created' }, 'only the declared, non-secret key survives')
})

test('sanitizeSettingsPatch: a null tombstone reverts the key to its declared default (cloned for objects)', () => {
  const out = sanitizeSettingsPatch({ weekStartDay: null, foldedTodoList: null, showNoDate: null })
  assert.equal(out.weekStartDay, 'mon', 'scalar default restored')
  assert.equal(out.showNoDate, true)
  assert.deepEqual(out.foldedTodoList, ['today-done', 'day-done'], 'array default restored')
  assert.notEqual(out.foldedTodoList, DEFAULT_SETTINGS.foldedTodoList, 'the default array is CLONED, not shared')
  out.foldedTodoList.push('mutated')
  assert.deepEqual(DEFAULT_SETTINGS.foldedTodoList, ['today-done', 'day-done'], 'the module default never mutates')
})

test('sanitizeSettingsPatch: type mismatches are dropped, numeric strings coerced', () => {
  const out = sanitizeSettingsPatch({ showNoDate: 'yes', tomatoTime: '30', restTime: 'junk' })
  assert.equal(out.showNoDate, undefined, 'a string over a boolean default is dropped')
  assert.equal(out.tomatoTime, 30, 'numeric-string over a number default is coerced')
  assert.equal(out.restTime, undefined, 'non-numeric junk is dropped, not coerced')
})

test('sanitizeSettingsPatch: enum membership enforced against the shared manifest', () => {
  const out = sanitizeSettingsPatch({ weekStartDay: 'monday', appLocale: 'fr-FR', appLocale2: undefined, calendarBackground: 'theme' })
  assert.equal(out.weekStartDay, undefined, "'monday' is not a legal enum value → dropped")
  assert.equal(out.appLocale, undefined, "'fr-FR' is not in the manifest enum → dropped")
  assert.equal(out.calendarBackground, 'theme', 'a legal enum value passes')
  const legal = sanitizeSettingsPatch({ appLocale: 'en-US' })
  assert.equal(legal.appLocale, 'en-US')
})

test('sanitizeSettingsPatch: legacy workEpisode {enabled} object collapses to the boolean', () => {
  assert.equal(sanitizeSettingsPatch({ workEpisode: { enabled: false } }).workEpisode, false)
  assert.equal(sanitizeSettingsPatch({ workEpisode: { enabled: true } }).workEpisode, true)
  // anything else object-shaped still falls through the normal gates and is dropped
  assert.equal(sanitizeSettingsPatch({ workEpisode: { on: true } }).workEpisode, undefined)
})

test('sanitizeSettingsPatch: a partial shortcut map merges over the CURRENT live state, not defaults', () => {
  const current = { shortcutKeySettings: { ...DEFAULT_SETTINGS.shortcutKeySettings, switchToDaytodo: 'ctrl+1' } }
  const patch = { shortcutKeySettings: { toggleTomato: 'ctrl+alt+t' } }
  const out = sanitizeSettingsPatch(patch, current)
  assert.equal(out.shortcutKeySettings.toggleTomato, 'ctrl+alt+t', 'the inbound binding lands')
  assert.equal(out.shortcutKeySettings.switchToDaytodo, 'ctrl+1', 'the user customization survives (U3: no defaults-wipe)')
  // without live state the merge base is the declared defaults
  const bare = sanitizeSettingsPatch(patch)
  assert.equal(bare.shortcutKeySettings.switchToDaytodo, DEFAULT_SETTINGS.shortcutKeySettings.switchToDaytodo)
})

test('sanitizeSettingsPatch: array-declared fields only accept arrays with non-empty string entries', () => {
  const out = sanitizeSettingsPatch({ foldedTodoList: ['a', 'b'] })
  assert.deepEqual(out.foldedTodoList, ['a', 'b'])
  const filtered = sanitizeSettingsPatch({ foldedTodoList: ['keep', '', 42, { o: 1 }, '  '] })
  assert.deepEqual(filtered.foldedTodoList, ['keep'], 'non-string / empty entries are filtered out')
  assert.equal(sanitizeSettingsPatch({ foldedTodoList: { not: 'an array' } }).foldedTodoList, undefined,
    'an object over an array default is dropped (wave2 P3 symmetric junk drop)')
})

test('sanitizeSettingsPatch range-clamps its output (tomatoTime 9999 cannot reach the countdown)', () => {
  const out = sanitizeSettingsPatch({ tomatoTime: 9999, restTime: 0, dailyLoadWarnThreshold: -5 })
  assert.equal(out.tomatoTime, SETTING_RANGES.tomatoTime.max, 'the focus length is capped at the shared manifest max')
  assert.equal(out.restTime, SETTING_RANGES.restTime.min, 'rest is raised to the manifest min')
  assert.equal(out.dailyLoadWarnThreshold, SETTING_RANGES.dailyLoadWarnThreshold.min)
  // a non-object patch is an empty patch
  assert.deepEqual(sanitizeSettingsPatch(null), {})
  assert.deepEqual(sanitizeSettingsPatch([1, 2]), {})
})

/* ---------- isLegalAppLocale ---------- */

test('isLegalAppLocale is the single locale gate over the manifest enum', () => {
  assert.equal(isLegalAppLocale('zh-CN'), true)
  assert.equal(isLegalAppLocale('en-US'), true)
  assert.equal(isLegalAppLocale('fr-FR'), false, 'an unlisted locale is illegal')
  assert.equal(isLegalAppLocale(''), false)
  assert.equal(isLegalAppLocale(null), false)
  assert.equal(isLegalAppLocale(7), false, 'non-strings are illegal regardless of value')
})

/* ---------- clampNumericSettings ---------- */

test('clampNumericSettings enforces the manifest ranges; junk passes through untouched', () => {
  const out = clampNumericSettings({ tomatoTime: 5000, restTime: 0, whiteNoiseVolume: 1.5, appLocale: 'zh-CN', dailyTomatoTarget: '9' })
  assert.equal(out.tomatoTime, SETTING_RANGES.tomatoTime.max)
  assert.equal(out.restTime, SETTING_RANGES.restTime.min)
  assert.equal(out.whiteNoiseVolume, 1, 'whiteNoiseVolume caps at its max')
  assert.equal(out.appLocale, 'zh-CN', 'non-numeric settings are not touched')
  assert.equal(out.dailyTomatoTarget, '9', 'non-number values are skipped (no string coercion here)')
  assert.equal(clampNumericSettings(null), null, 'a non-patch passes through')
  // an in-range value keeps its identity
  const fine = clampNumericSettings({ tomatoTime: 25 })
  assert.equal(fine.tomatoTime, 25)
})

/* ---------- mergeTourMap ---------- */

test('mergeTourMap unions tour ledgers keeping the max ts per key; junk inputs tolerated', () => {
  const merged = mergeTourMap({ a: 100, b: 200 }, { b: 300, c: 50 })
  assert.deepEqual(merged, { a: 100, b: 300, c: 50 }, 'inbound wins only when strictly newer')
  assert.deepEqual(mergeTourMap(null, { a: 1 }), { a: 1 }, 'a missing local ledger starts empty')
  assert.deepEqual(mergeTourMap({ a: 100 }, null), { a: 100 }, 'a missing inbound leaves local intact')
  assert.deepEqual(mergeTourMap({ a: 100 }, { a: 'nope' }), { a: 100 }, 'a non-numeric inbound ts reads as 0 and never regresses')
  assert.deepEqual(mergeTourMap({ a: 100 }, { a: '150' }), { a: 150 }, 'a numeric string ts is coerced')
})

/* ---------- canonicalJson ---------- */

test('canonicalJson is key-order independent and recursive; arrays stay ordered', () => {
  assert.equal(canonicalJson({ b: 1, a: 2 }), canonicalJson({ a: 2, b: 1 }), 'key order never changes equality')
  assert.equal(canonicalJson({ z: { k: [3, 1, 2], b: 1, a: 2 } }), canonicalJson({ z: { b: 1, a: 2, k: [3, 1, 2] } }),
    'nested objects sort recursively, arrays keep their order')
  assert.equal(canonicalJson({ a: undefined }), '{"a":null}', 'undefined normalizes to null')
  assert.equal(canonicalJson(7), '7')
  assert.equal(canonicalJson('x'), '"x"')
  assert.notEqual(canonicalJson({ a: [1, 2] }), canonicalJson({ a: [2, 1] }), 'array order is significant')
})

/* ---------- mainConsumedSettingsDiff ---------- */

test('mainConsumedSettingsDiff reports only the main-consumed keys that left their defaults', () => {
  const atDefaults = {}
  for (const k of Object.keys(DEFAULT_SETTINGS)) atDefaults[k] = DEFAULT_SETTINGS[k]
  assert.deepEqual(mainConsumedSettingsDiff(atDefaults), {}, 'defaults need no main-process update')
  const changed = { ...atDefaults, appLocale: 'en-US', closeActionMinimize: false, sortMode: 'created' }
  const diff = mainConsumedSettingsDiff(changed)
  assert.deepEqual(diff, { appLocale: 'en-US', closeActionMinimize: false },
    'renderer-only changes (sortMode) are NOT handed to main; main-consumed ones are')
  const deep = { ...atDefaults, shortcutKeySettings: { ...DEFAULT_SETTINGS.shortcutKeySettings, toggleTomato: 'ctrl+alt+t' } }
  assert.deepEqual(mainConsumedSettingsDiff(deep).shortcutKeySettings.toggleTomato, 'ctrl+alt+t',
    'the shortcut map is compared structurally (canonical JSON), not by reference')
})

/* ---------- tomatoLedgerPatch ---------- */

test('tomatoLedgerPatch extracts only the three tomato-ledger keys, skipping nulls', () => {
  assert.deepEqual(tomatoLedgerPatch({ tomatoTime: 30, restTime: 8, dailyTomatoTarget: 12, sortMode: 'created' }),
    { tomatoTime: 30, restTime: 8, dailyTomatoTarget: 12 }, 'the ledger keys are picked')
  assert.deepEqual(tomatoLedgerPatch({ tomatoTime: 30, restTime: null }), { tomatoTime: 30 },
    'a null restTime (nothing to mirror) is skipped')
  assert.deepEqual(tomatoLedgerPatch({ sortMode: 'created' }), {}, 'a patch without ledger keys mirrors nothing')
  assert.deepEqual(tomatoLedgerPatch(null), {})
  assert.deepEqual(tomatoLedgerPatch('nonsense'), {})
})
