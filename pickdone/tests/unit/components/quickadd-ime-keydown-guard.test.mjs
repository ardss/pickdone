/**
 * Pins that QuickAdd's Enter / Esc IME guard listens on keydown.
 * In Chromium an IME Enter is keydown(229) -> compositionend -> keyup with isComposing already false,
 * so a keyup handler cannot tell the IME commit from a real Enter and would create a task out of
 * the text that just landed.
 * - Enter submit binds @keydown.enter with the inline composing / 229 guard; no @keyup.enter.
 * - Esc cancel binds @keydown.esc; onCancel keeps its own composing guard (a composition-committing
 *   Esc must not wipe the draft).
 * Source-level assertions on QuickAdd.vue.
 * Run: node --test tests/unit/components/quickadd-ime-keydown-guard.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const src = fs.readFileSync(path.join(ROOT, 'renderer/js/components/QuickAdd.vue'), 'utf8')
const template = src.match(/<template>[\s\S]*<\/template>/)[0]

test('Enter submit binds keydown (not keyup) with the composing/229 inline guard kept', () => {
  assert.ok(/@keydown\.enter="e => \{ if \(e\.isComposing \|\| e\.keyCode === 229\) return; onEnter\(\) \}"/.test(template),
    'input must bind @keydown.enter with the isComposing/229 guard inline')
  assert.ok(!/@keyup\.enter/.test(template),
    '@keyup.enter must be gone: keyup cannot see the composition flag after compositionend')
})

test('Esc cancel binds keydown too (same keyup blindness); onCancel keeps its guard', () => {
  assert.ok(/@keydown\.esc="onCancel"/.test(template), 'Esc must be handled on keydown')
  assert.ok(!/@keyup\.esc/.test(template), '@keyup.esc must be gone')
  assert.ok(/onCancel \(e\) \{[\s\S]*?e\.isComposing \|\| e\.keyCode === 229/.test(src),
    'onCancel must keep its own IME guard (composition-committing Esc must not wipe the draft)')
})
