/**
 * SettingsModal split-by-tab anchors (source-level assertions): Shortcuts and Data tabs live in
 * components/settings/SettingsShortcutsTab.vue + SettingsDataTab.vue, with the pure cross-tab search
 * core in components/settings/settingsSearch.js.
 * - The parent imports and registers its tab children (byte-exact registration set: SettingsShortcutsTab,
 *   SettingsDataTab, SettingsSyncTab, SettingsAiTab) and keeps the v-show visibility contract.
 * - The shortcut capture suite and its loading placeholder live in the shortcuts child; the
 *   data-management suite (backup / restore / purge) lives in the data child, not the parent.
 * - close() delegates the dirty contract to the shortcuts child via ref.
 * - Side-effect lifecycles (updater subscription, mask timer, cleanup) stay in the parent.
 * - The search core is a pure exported function (no document / window) consumed by the parent.
 * - The parent is slimmed and keeps the styles.
 * Run: node --test tests/unit/components/settings-modal-split-anchors.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')

const parent = read('renderer/js/components/SettingsModal.vue')
const shortcutsTab = read('renderer/js/components/settings/SettingsShortcutsTab.vue')
const dataTab = read('renderer/js/components/settings/SettingsDataTab.vue')
const searchJs = read('renderer/js/components/settings/settingsSearch.js')

test('SettingsModal split: parent imports and registers both tab children', () => {
  assert.match(parent, /import SettingsShortcutsTab from '\.\/settings\/SettingsShortcutsTab\.vue'/)
  assert.match(parent, /import SettingsDataTab from '\.\/settings\/SettingsDataTab\.vue'/)
  // S4 (2026-11-03): the registration set grew by SettingsCaptureTab (local capture endpoint
  // tab) — anchor updated BYTE-EXACT to the new set so it keeps pinning the real state.
  // Lane A (2026-11-07): the mobile/web sync bridge tab (SettingsCrossTab) never actually joined
  // this anchor — its duties moved into the unified SettingsSyncTab hub, and the orphan file was
  // DELETED (2026-12-03). The byte-exact anchor below also proves it: the registration set must
  // not grow again without updating this pin.
  // 2026-12-04 settings regroup: the standalone Capture tab merged INTO the sync tab as its
  // extensions section, so SettingsCaptureTab left the modal's registration set (it is now
  // registered by SettingsSyncTab.vue — pinned by tests/unit/renderer/settings/capture-tab.test.mjs).
  assert.match(parent, /components: \{ SettingsShortcutsTab, SettingsDataTab, SettingsSyncTab, SettingsAiTab \}/)
  assert.ok(!parent.includes('SettingsCrossTab'), 'the orphan SettingsCrossTab stays deleted (replaced by the unified sync hub)')
  assert.ok(!parent.includes('<settings-capture-tab'), 'no standalone capture panel in the modal (merged into the sync tab)')
  assert.match(parent, /<settings-shortcuts-tab v-show="searching \|\| tab==='shortcuts'" ref="shortcutsTab"\/>/)
  assert.match(parent, /<settings-data-tab v-show="searching \|\| tab==='data'"\/>/)
})

test('SettingsModal split: shortcuts capture suite lives in the child, not the parent', () => {
  for (const fn of ['startCapture', 'stopCapture', 'handleCaptureKey', 'hasConflict', 'formatShortcut', 'resetShortcuts', 'saveShortcuts']) {
    assert.match(shortcutsTab, new RegExp('\\b' + fn + ' \\('), `child missing ${fn}`)
    assert.ok(!new RegExp('\\b' + fn + ' \\(').test(parent), `parent still carries ${fn}`)
  }
  // conflict detection preserved verbatim; save ledger goes through the settings/update action
  // (H7: a bare todoAPI.updateSettings left the store stale and dbMirror wrote old shortcuts back)
  assert.match(shortcutsTab, /shortcutDefs\.some\(d => d\.key !== key && this\.shortcutForm\[d\.key\] === combo\)/)
  assert.match(shortcutsTab, /this\.\$store\.dispatch\('settings\/update', \{ shortcutKeySettings: snap \}\)/)
  assert.ok(!/window\.todoAPI\.updateSettings\(\{ shortcutKeySettings/.test(shortcutsTab), 'child must not bypass the store action')
})

test('SettingsModal split: loading-placeholder logic preserved in the shortcuts child', () => {
  assert.match(shortcutsTab, /shortcutsLoaded \? formatShortcut\(shortcutForm\[sc\.key\]\) : \$t\('statsE\.SettingsModal\.loadingPlaceholder'\)/)
  assert.match(shortcutsTab, /window\.todoAPI\.getSettings\(\)\.then\(c =>/)
  assert.match(shortcutsTab, /beforeUnmount[\s\S]*?this\.stopCapture\(\)/)
})

test('SettingsModal split: data-management suite lives in the data child, not the parent', () => {
  for (const fn of ['writeBackupNow', 'restoreFromBackup', 'restoreFromAutoBackup', 'parseTodoState', 'restoreTomatoLedger', 'purgeRecycle', 'purgeSeed', 'exportXlsx', 'importFromCsv', 'loadBackupDirDisplay']) {
    assert.match(dataTab, new RegExp('\\b' + fn + ' \\('), `data child missing ${fn}`)
    assert.ok(!new RegExp('\\b' + fn + ' \\(').test(parent), `parent still carries ${fn}`)
  }
  // schemaV guard (B13 2026-09-26: guard is against the shared SCHEMA_V constant, no '> 1' literal) + write-through set() preserved
  assert.match(dataTab, /Number\(td\.schemaV\) > SCHEMA_V/)
  assert.match(dataTab, /this\.\$store\.dispatch\('settings\/update', patch\)/)
})

test('SettingsModal split: close() dirty contract delegated to the shortcuts child via ref', () => {
  assert.match(parent, /const sc = this\.\$refs\.shortcutsTab/)
  assert.match(parent, /if \(sc && sc\.isDirty\(\)\)/)
  assert.match(parent, /sc\.discard\(\)/)
  assert.match(parent, /this\.\$store\.commit\('ui\/toggleSettings', false\)/)
  assert.match(shortcutsTab, /isDirty \(\) \{ return this\.shortcutDirty \}/)
  assert.match(shortcutsTab, /discard \(\) \{[\s\S]*?if \(this\._shortcutSnapshot === undefined\) return[\s\S]*?JSON\.parse\(this\._shortcutSnapshot\)/)
})

test('SettingsModal split: side-effect lifecycles stay in the parent', () => {
  // updater subscription + teardown, delayed mask binding, beforeUnmount cleanup
  assert.match(parent, /this\._updUn = window\.todoAPI\.onUpdaterEvent/)
  assert.match(parent, /if \(this\._updUn\) \{ this\._updUn\(\); this\._updUn = null \}/)
  assert.match(parent, /bindMaskOnce \(\) \{ this\._maskTimer = setTimeout/)
  assert.match(parent, /beforeUnmount[\s\S]*?if \(this\._maskTimer\) clearTimeout\(this\._maskTimer\)/)
  // store write ledger stays unified on the parent's set(patch)
  assert.match(parent, /set \(patch\) \{\s*\n\s*this\.\$store\.dispatch\('settings\/update', patch\)/)
})

test('SettingsModal split: cross-tab search core is a pure exported function consumed by the parent', () => {
  assert.match(searchJs, /export function filterSettingsPanels \(panels, q\)/)
  assert.match(searchJs, /return totalHits/)
  assert.match(parent, /import \{ filterSettingsPanels \} from '\.\/settings\/settingsSearch\.js'/)
  assert.match(parent, /const totalHits = filterSettingsPanels\(panels, q\)/)
  // no DOM mutation inside the module beyond the panel elements passed in (no document/window access)
  assert.ok(!/document\.|window\./.test(searchJs), 'settingsSearch.js must stay pure (no document/window)')
})

test('SettingsModal split: parent slimmed and styles retained in the parent', () => {
  const parentLines = parent.split('\n').length
  assert.ok(parentLines < 800, `SettingsModal.vue should be ~750 lines after wave 1, got ${parentLines}`)
  // [re-anchor] the generic form-control + sc-capture styles were extracted verbatim to
  // settings/settingsModal.css (structure-size ratchet) and stay GLOBAL via the parent's
  // unscoped <style> block @import — same cross-tab sharing, one indirection added.
  const css = read('renderer/js/components/settings/settingsModal.css')
  assert.match(css, /\.sc-capture \{/)
  assert.match(css, /\.form-item \{/)
  assert.match(parent, /@import "\.\/settings\/settingsModal\.css";/)
  // settings-ux lane B (2026-12-04): the children may carry SMALL local fallback blocks for
  // their own fix-specific styles, but never the generic grammar (that stays in the css file).
  assert.ok(!shortcutsTab.includes('.form-item {'), 'shortcuts child must not re-declare the generic form grammar')
  assert.match(shortcutsTab, /\.sc-capture\.is-unset/, 'shortcuts child pins its unset-keycap fallback locally')
  assert.ok(!dataTab.includes('.form-item__control {'), 'data child must not re-declare the generic form grammar')
  assert.match(dataTab, /\.form--danger[\s\S]*?\.form-label--danger/, 'data child pins its danger-card hierarchy locally')
})
