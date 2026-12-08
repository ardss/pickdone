/**
 * Pins that the feedback dialog is reachable (source-level assertions).
 * FeedbackModal is mounted from layout.vue on ui.showFeedbackModal and store/ui.js owns the
 * openFeedback / closeFeedback mutations.
 * - The Settings "feedback channels" button opens the in-app dialog through ui/openFeedback and never
 *   bypasses it with a bare openExternal link.
 * - The dialog is mounted on $store.state.ui.showFeedbackModal; submit builds the issue URL
 *   (buildFeedbackIssueUrl) and opens exactly that URL.
 * Run: node --test tests/unit/components/feedback-dialog-reachable.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')
const settings = read('renderer/js/components/SettingsModal.vue')

test('Settings feedback button opens the in-app dialog through ui/openFeedback (not a bare external link)', () => {
  const fn = settings.match(/\n {4}feedback \(\) \{[\s\S]*?\n {4}\},/)
  assert.ok(fn, 'feedback() method present in SettingsModal')
  assert.match(fn[0], /commit\('ui\/openFeedback'\)/, 'the button must open the dialog')
  assert.doesNotMatch(fn[0], /openExternal\(/, 'must not bypass the dialog with a bare external link')
  // the template wires the button to that method
  assert.match(settings, /@click="feedback"/)
})

test('the dialog is mounted on ui.showFeedbackModal and the mutation flips it', () => {
  const layout = read('renderer/js/layout.vue')
  assert.match(layout, /<feedback-modal v-if="\$store\.state\.ui\.showFeedbackModal"\/>/)
  const ui = read('renderer/js/store/ui.js')
  assert.match(ui, /showFeedbackModal: false/)
  assert.match(ui, /openFeedback \(s\) \{ s\.showFeedbackModal = true \}/)
  assert.match(ui, /closeFeedback \(s\) \{ s\.showFeedbackModal = false \}/)
  const modal = read('renderer/js/components/FeedbackModal.vue')
  assert.match(modal, /buildFeedbackIssueUrl\(/, 'submit builds the issue URL')
  assert.match(modal, /window\.todoAPI\.openExternal\(url\)/, 'and opens exactly that URL')
})
