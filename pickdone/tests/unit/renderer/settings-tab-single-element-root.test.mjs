/**
 * Settings tab components (shortcuts / data / sync) keep a single-element root: explanatory
 * comments live inside the root div, never before it. The dev compiler keeps comments, so a
 * leading comment makes the component root a Fragment — and Vue cannot apply the parent's v-show
 * directive to a Fragment root (contents render on every tab).
 * Run: node --test tests/unit/renderer/settings-tab-single-element-root.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

const TABS = [
  'renderer/js/components/settings/SettingsShortcutsTab.vue',
  'renderer/js/components/settings/SettingsDataTab.vue',
  'renderer/js/components/settings/SettingsSyncTab.vue'
]

test('settings tab components keep a single-element root (no comment before the root div)', () => {
  for (const p of TABS) {
    const src = read(p)
    // The first node inside <template> must be the root element — a leading comment makes the
    // root a Fragment and parent v-show silently stops applying in dev builds.
    const first = src.replace(/<template>\s*/, '').trimStart()
    assert.ok(first.startsWith('<div'), `${p}: root must be a plain <div>, not a comment`)
  }
})
