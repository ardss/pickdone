/**
 * Pins that TomatoPanel's duration steppers (focus / rest minutes) write the settings ledger.
 * - TomatoPanel.commitPatch dispatches settings/update, the canonical writer (the same action
 *   SettingsModal.set uses), never a raw tomato/patch commit (which would update only the transient
 *   tomato runtime blob).
 * - settings/update mirrors the duration keys (TOMATO_LEDGER_KEYS) down into tomato/patch
 *   (mirrorTomatoLedger), so the running countdown and every ledger surface agree: SettingsModal
 *   input, db settings mirror, and the next boot's settings restore.
 * The store family is read through the 'settingsStoreFamily' anchor set.
 * Run: node --test tests/unit/components/tomatopanel-duration-writes-settings-ledger.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readAnchorSet } from '../../lib/source-anchors.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const src = fs.readFileSync(path.join(ROOT, 'renderer/js/components/TomatoPanel.vue'), 'utf8')

test('panel duration steppers write through settings/update (canonical writer), not a raw tomato/patch commit', () => {
  assert.ok(/commitPatch\s*\(p\)\s*\{\s*store\.dispatch\('settings\/update',\s*p\)\s*\}/.test(src),
    'TomatoPanel.commitPatch must dispatch settings/update')
  assert.ok(!/commit\('tomato\/patch',\s*p\)/.test(src),
    'TomatoPanel must not raw-commit tomato/patch for duration keys (settings ledger goes stale)')
})

test('the settings/update action still mirrors duration keys down into the tomato ledger', () => {
  // settings-schema split (2026-10-24): the keys manifest moved to settings-schema.js —
  // the set anchor scans store + schema (mirror call site stays in the store).
  const settings = readAnchorSet('settingsStoreFamily')
  assert.ok(/mirrorTomatoLedger\s*\(commit,\s*patch\)/.test(settings),
    'settings/update must keep mirroring TOMATO_LEDGER_KEYS into tomato/patch')
  assert.ok(/TOMATO_LEDGER_KEYS = \['tomatoTime', 'restTime', 'dailyTomatoTarget'\]/.test(settings),
    'duration keys manifest unchanged')
})
