/**
 * Pins the Settings data tab and settings store contracts for backup / restore (node:test,
 * source anchors plus the imported settings store). Pins span SettingsDataTab.vue and
 * settingsDataRestore.js together, so they survive the tab being split.
 * - restoreFromBackup awaits todo/writeEventBackup before applying the dump: the event snapshot's
 *   dump builder reads live state only after an internal IPC await, and an un-awaited dispatch
 *   races the applyRestoreDump commits (the rollback snapshot would capture mid-restore state). The
 *   boolean return is checked at the import / restore call sites.
 * - writeBackupNow verdict (verifySnapshotWritten): a readable snapshot after the poll window is a
 *   success ("already up to date"), because the main process rewrites the snapshot unconditionally
 *   and the store's 5s debounce can land past the window. Only an unreadable snapshot (null) is a
 *   failure. The poll window is wider than 5s.
 * - The xlsx export row carries the view/archive-only hint (no CSV round-trip; import accepts only
 *   the three vendor CSVs); the key exists in both locales.
 * - settings/restore hot-applies a changed appLocale on the renderer side: localStorage 'appLocale'
 *   write-through plus the live i18n locale, so a restored backup switches the UI language without a
 *   restart. The tomato mirror is not duplicated into restore (store/index.js subscribe owns it).
 * - The auto-backup select refreshes on visible-change only, not on focus.
 * Run: node --test tests/unit/components/settings-restore-backup-locale-contracts.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')
const importSrc = p => import(pathToFileURL(path.join(ROOT, p)).href)

// stamping helpers moved to settingsDataRestore.js (2026-12-04 size split); pins span both
const dataTab = read('renderer/js/components/settings/SettingsDataTab.vue') + '\n' +
  read('renderer/js/components/settings/settingsDataRestore.js')
const settingsStoreSrc = read('renderer/js/store/settings.js')
const zhE = read('renderer/js/i18n/locales/zh-CN-E.js')
const enE = read('renderer/js/i18n/locales/en-US-E.js')

test('the pre-restore event snapshot dispatch is awaited (no race with applyRestoreDump)', () => {
  // the exact call site must carry await, matching restoreFromAutoBackup's contract
  assert.match(dataTab, /await this\.\$store\.dispatch\('todo\/writeEventBackup', 'restore'\)/)
  // and it lives inside restoreFromBackup (not just the auto-backup path)
  const fn = dataTab.match(/restoreFromBackup \(\) \{[\s\S]*?\n {4}\},/)
  assert.ok(fn, 'restoreFromBackup found')
  assert.match(fn[0], /await this\.\$store\.dispatch\('todo\/writeEventBackup', 'restore'\)/)
})

test('verifySnapshotWritten exists and only an unreadable snapshot verdicts failure', () => {
  assert.match(dataTab, /async verifySnapshotWritten \(\) \{/)
  // writeBackupNow delegates to the helper (no inline poll loop left in the confirm callback)
  const wbn = dataTab.match(/async writeBackupNow \(\) \{[\s\S]*?\n {4}\},/)
  assert.ok(wbn, 'writeBackupNow found')
  assert.match(wbn[0], /await this\.verifySnapshotWritten\(\)/)
  assert.ok(!/while \(Date\.now\(\) < deadline\)/.test(wbn[0]), 'poll loop moved out of writeBackupNow')
  // verdict: unchanged-but-readable content = success (up-to-date toast); only null verdicts failure
  assert.match(dataTab, /if \(txt && txt === before\) return \{ ok: true, unchanged: true \}/)
  assert.match(dataTab, /return \{ ok: false \}/)
  assert.match(dataTab, /snapshotUpToDateMsg/)
  // review 2026-09-24: unchanged is a NEUTRAL info toast — writeCriticalBackupCore swallows write
  // errors, so identical content can be a real silent failure and must never read as success
  assert.match(wbn[0], /\$message\.info\(this\.\$t\('statsE\.SettingsModal\.snapshotUpToDateMsg'\)\)/)
  assert.ok(!/success\(this\.\$t\('statsE\.SettingsModal\.snapshotUpToDateMsg'\)\)/.test(wbn[0]), 'unchanged must not be a success toast')
})

test('the writeEventBackup boolean return is checked at the import/restore call sites', () => {
  // domain 1 landed the boolean (todoBackup.js F3): pre-import / pre-restore snapshots that fail
  // to write must warn (no rollback point) instead of carrying on silently
  const sites = dataTab.match(/\$store\.dispatch\('todo\/writeEventBackup'[^)]*\)/g) || []
  assert.ok(sites.length >= 3, 'three snapshot call sites present (import / auto-restore / restore)')
  assert.match(dataTab, /if \(!\(await this\.\$store\.dispatch\('todo\/writeEventBackup', 'restore'\)\)\) this\.\$message\.warning\(this\.\$t\('statsE\.SettingsModal\.snapshotFailWarnMsg'\)\)/)
  assert.match(dataTab, /if \(!\(await this\.\$store\.dispatch\('todo\/writeEventBackup', 'import'\)\)\) this\.\$message\.warning\(this\.\$t\('statsE\.SettingsModal\.snapshotFailWarnMsg'\)\)/)
  for (const [name, src] of [['zh-CN', zhE], ['en-US', enE]]) {
    assert.match(src, /"snapshotFailWarnMsg": "(?!")/, `${name} locale has snapshotFailWarnMsg`)
  }
})

test('poll window covers the store-side 5s debounce (widened past 5s)', () => {
  assert.match(dataTab, /Date\.now\(\) \+ 7[0-9]00/)
})

test('export row carries the view/archive-only hint; key exists in both locales', () => {
  const row = dataTab.match(/exportExcelLabel[\s\S]*?<\/div>\s*<\/div>/)
  assert.ok(row, 'export row found')
  assert.match(row[0], /exportXlsxTip/)
  for (const [name, src] of [['zh-CN', zhE], ['en-US', enE]]) {
    assert.match(src, /"exportXlsxTip": "(?!")/, `${name} locale has exportXlsxTip`)
  }
})

test('settings/restore mutation hot-applies a changed appLocale (LS write-through)', async () => {
  const mod = await importSrc('renderer/js/store/settings.js')
  const restore = mod.default.mutations.restore
  const { DEFAULT_SETTINGS } = mod
  const mkState = () => ({ ...DEFAULT_SETTINGS, appLocale: 'zh-CN', shortcutKeySettings: { ...DEFAULT_SETTINGS.shortcutKeySettings } })

  // changed locale: LS boot cache is written synchronously (UI language no longer waits for restart)
  globalThis.localStorage.setItem('appLocale', 'zh-CN')
  const st = mkState()
  restore(st, { appLocale: 'en-US' })
  assert.equal(st.appLocale, 'en-US', 'restored blob wins in live state')
  assert.equal(globalThis.localStorage.getItem('appLocale'), 'en-US', 'LS boot cache write-through')

  // unchanged locale: no LS write-through churn (sentinel value survives)
  globalThis.localStorage.setItem('appLocale', 'zh-CN-sentinel')
  const st2 = mkState()
  restore(st2, {})
  assert.equal(globalThis.localStorage.getItem('appLocale'), 'zh-CN-sentinel', 'no locale churn when the blob does not change the locale')

  // source pin: the mutation (not only the update action) carries the locale path
  const mut = settingsStoreSrc.match(/ {4}restore \(state, saved\) \{[\s\S]*?\n {4}\}/)
  assert.ok(mut, 'restore mutation found')
  assert.match(mut[0], /localStorage\.setItem\('appLocale', loc\)/)
  assert.match(mut[0], /import\('\.\.\/i18n\/index\.js'\)/)
})

test('the tomato mirror is NOT duplicated into restore (already covered by store/index.js subscribe)', () => {
  const mut = settingsStoreSrc.match(/ {4}restore \(state, saved\) \{[\s\S]*?\n {4}\}/)
  assert.ok(mut, 'restore mutation found')
  assert.ok(!/mirrorTomatoLedger/.test(mut[0]), 'no redundant tomato ledger mirror in restore')
})

// round3-ux-perf-11: the auto-backup el-select refreshed loadAutoBackupList on BOTH @focus and
// @visible-change(true) — Element Plus fires focus then visible-change on a normal click-open,
// so every dropdown open issued the listAutoBackups IPC twice. visible-change(true) alone covers
// every moment the list actually renders; focus-without-open never showed the list.
test('auto-backup select refreshes on visible-change only, not on focus', () => {
  assert.match(dataTab, /@visible-change="v => v && loadAutoBackupList\(\)"/, 'visible-change refresh kept')
  assert.doesNotMatch(dataTab, /@focus="loadAutoBackupList"/, 'duplicate @focus refresh removed')
})
