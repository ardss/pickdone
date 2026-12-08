/**
 * Pins Settings-center UX contracts (source-level assertions, no Vue mount; the data tab pins
 * span SettingsDataTab.vue and settingsDataRestore.js together).
 * 1. set() in both SettingsModal.vue and SettingsDataTab.vue honors the {ok:false} result of
 *    settings/update (config.json IPC write failure) with an error toast (settingsSaveFailed).
 * 2. Enabling the security lock with no password set is blocked with a warning: without a stored
 *    password the lock accepts any input, so the toggle stays off (lockNeedsPassword).
 * 3. Shortcuts tab: a getSettings IPC rejection keeps shortcutsLoaded false (never an empty
 *    skeleton form that Save would persist); Save is disabled until loaded.
 * 4. The preview button always plays the selected completion sound (no white-noise override).
 * 5. The degraded-segments restore warning comes from an i18n key (backupDegradedWarn).
 * 6. An auto-backup list IPC rejection shows an error toast instead of silently emptying the list.
 * 7. The global Space handler covers role="link".
 * 8. The search-clear chip has a dedicated aria-label (clearSearch), not "Close".
 * 9. The lock password input binds a local draft, never the stored ciphertext; an untouched empty
 *    draft never overwrites the stored password (saveLockPassword guards empty).
 * Run: node --test tests/unit/components/settings-center-ux-contracts.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')

const modal = read('renderer/js/components/SettingsModal.vue')
// stamping helpers moved to settingsDataRestore.js (2026-12-04 size split); pins span both
const dataTab = read('renderer/js/components/settings/SettingsDataTab.vue') + '\n' +
  read('renderer/js/components/settings/settingsDataRestore.js')
const scTab = read('renderer/js/components/settings/SettingsShortcutsTab.vue')
const mainJs = read('renderer/js/main.js')
const zhE = read('renderer/js/i18n/locales/zh-CN-E.js')
const enE = read('renderer/js/i18n/locales/en-US-E.js')
const bothE = [['zh-CN', zhE], ['en-US', enE]]

test('set() reports {ok:false} from settings/update with settingsSaveFailed (modal + data tab)', () => {
  for (const [name, src] of [['SettingsModal', modal], ['SettingsDataTab', dataTab]]) {
    const fn = src.match(/set \(patch\) \{[\s\S]*?\n {4}\},/)
    assert.ok(fn, `${name}.set() found`)
    assert.match(fn[0], /dispatch\('settings\/update', patch\)/)
    assert.match(fn[0], /ok === false/)
    assert.match(fn[0], /settingsSaveFailed/)
    for (const [loc, lsrc] of bothE) assert.match(lsrc, /"settingsSaveFailed": "(?!")/, `${loc} has settingsSaveFailed`)
  }
})

test('enabling the security lock without a stored password is blocked with a warning', () => {
  const fn = modal.match(/onLockToggle \(v\) \{[\s\S]*?\n {4}\},/)
  assert.ok(fn, 'onLockToggle found')
  assert.match(fn[0], /if \(v && !this\.st\.securityLockPassword\)/)
  assert.match(fn[0], /lockNeedsPassword/)
  assert.match(fn[0], /return/)
  // the switch template routes through the guard, not a bare set()
  assert.match(modal, /:model-value="st\.enableSecurityLock" @change="onLockToggle"/)
  for (const [loc, lsrc] of bothE) assert.match(lsrc, /"lockNeedsPassword": "(?!")/, `${loc} has lockNeedsPassword`)
})

test('shortcuts tab: getSettings rejection keeps shortcutsLoaded false; Save disabled until loaded', () => {
  const created = scTab.match(/created \(\) \{[\s\S]*?\r?\n {2}\},/)
  assert.ok(created, 'created() found')
  const catchLine = created[0].match(/\.catch\(([^\r\n]*)/)
  assert.ok(catchLine, 'getSettings catch found')
  assert.ok(!/shortcutsLoaded\s*=\s*true/.test(catchLine[1]), 'catch must NOT set shortcutsLoaded = true')
  // save button is disabled while the snapshot has not loaded
  assert.match(scTab, /:disabled="!shortcutsLoaded" @click="saveShortcuts"/)
})

test('preview plays the selected completion sound (no white-noise override)', () => {
  const fn = modal.match(/previewCompleteSound \(\) \{[\s\S]*?\n {4}\},/)
  assert.ok(fn, 'previewCompleteSound found')
  assert.match(fn[0], /confirmUrl\(st\.completeSound\)/)
  assert.ok(!/whiteNoiseAudio/.test(fn[0]), 'white-noise override removed from the preview path')
})

test('degraded-segments warning is i18n (backupDegradedWarn), not hardcoded English', () => {
  assert.match(dataTab, /\$t\('statsE\.SettingsModal\.backupDegradedWarn', \{ s: degraded \}\)/)
  assert.ok(!/'Backup missing segments/.test(dataTab), 'hardcoded English warning removed')
  for (const [loc, lsrc] of bothE) {
    assert.match(lsrc, /"backupDegradedWarn": "[^"]*\{s\}"/, `${loc} backupDegradedWarn interpolates {s}`)
  }
})

test('auto-backup list IPC rejection shows an error toast instead of silently emptying', () => {
  const fn = dataTab.match(/async loadAutoBackupList \(\) \{[\s\S]*?\n {4}\},/)
  assert.ok(fn, 'loadAutoBackupList found')
  assert.match(fn[0], /catch \(e\) \{ this\.autoBackupFiles = \[\]; this\.\$message\.error\(/)
  assert.match(fn[0], /backupFailed/)
})

test('global Space activation covers role="link"', () => {
  const handler = mainJs.match(/if \(role === 'button'[^\r\n]*/)
  assert.ok(handler, 'role branch found')
  assert.match(handler[0], /role === 'link'/)
})

test('search-clear chip uses a dedicated clearSearch aria-label (not Close)', () => {
  const chip = modal.match(/settings-search__clear[^>]*>/)
  assert.ok(chip, 'clear chip found')
  assert.match(chip[0], /clearSearch/)
  assert.ok(!/closeBtn/.test(chip[0]), 'must not reuse the closeBtn label')
  assert.match(zhE, /"clearSearch": "清除搜索"/)
  assert.match(enE, /"clearSearch": "Clear search"/)
})

test('lock password input binds a local draft; empty input never overwrites the stored ciphertext', () => {
  // the input must NOT bind the stored ciphertext
  const input = modal.match(/<el-input[^>]*lockPasswordLabel[^>]*>/)
  assert.ok(input, 'lock password input found')
  assert.match(input[0], /:model-value="lockPwDraft"/)
  assert.ok(!/:model-value="st\.securityLockPassword"/.test(input[0]), 'ciphertext must not be bound into the input')
  // the change handler guards the empty write
  const fn = modal.match(/async saveLockPassword \(v\) \{[\s\S]*?\n {4}\},/)
  assert.ok(fn, 'saveLockPassword found')
  assert.match(fn[0], /if \(!v\) return/)
})
