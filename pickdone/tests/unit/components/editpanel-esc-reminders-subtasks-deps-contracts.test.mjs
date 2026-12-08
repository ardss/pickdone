/**
 * Pins EditPanel family seam contracts (node:test, no Vue mount): source anchors over
 * EditPanel.vue, edit-panel/Ep*.vue and the extracted editpanel/hydrate.js + panelSetup.js helpers,
 * plus pure blocks marked "[h7-fixes] pure-start ... pure-end" in the sources.
 * - EpReminders resets on a cross-task switch (reset() collapses the popover and clears rows; the
 *   watcher keys off task.taskId and EditPanel hydrate() replaces the task object). removeRemindRow
 *   undo captures the taskId and bails on mismatch; rows splice via indexOf (rapid-click safe).
 * - EpSubtasks rows key off the stable _key minted on hydrate and addSub; subtasks serialize with
 *   _key stripped.
 * - EpDependencies: addPred / rmPred keep the popover open; the popover is a group whose rows do
 *   not masquerade as listbox options.
 * - Esc closes the inner popovers first, then the image preview, then the panel; EditPanel holds refs
 *   for the reminder / dependency children.
 * Run: node --test tests/unit/components/editpanel-esc-reminders-subtasks-deps-contracts.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')

const PARENT = read('renderer/js/components/EditPanel.vue')
// [re-anchor] the panel shell helpers were extracted (structure-size ratchet)
const HYDRATE = read('renderer/js/components/editpanel/hydrate.js')
const PANEL_SETUP = read('renderer/js/components/editpanel/panelSetup.js')
const REMINDERS = read('renderer/js/components/edit-panel/EpReminders.vue')
const SUBTASKS = read('renderer/js/components/edit-panel/EpSubtasks.vue')
const DEPS = read('renderer/js/components/edit-panel/EpDependencies.vue')

/** Extract the "[h7-fixes] pure-start ... pure-end" block from a source file and evaluate it. */
function extractPure (src, file) {
  const s = src.indexOf('[h7-fixes] pure-start')
  assert.ok(s >= 0, `pure block not found in ${file}`)
  const codeStart = src.indexOf('*/', s) + 2
  const codeEnd = src.indexOf('[h7-fixes] pure-end')
  const exports = {}
  // eslint-disable-next-line no-new-func
  new Function('exports', src.slice(codeStart, codeEnd) + '\nObject.assign(exports, { sameTask })')(exports)
  return exports
}

/* ---------------- 1. [P1] EpReminders resets on cross-task switch ---------------- */

test('EpReminders has a reset() that collapses the popover and clears rows', () => {
  assert.match(REMINDERS, /reset \(\) \{[\s\S]*?this\.remindOpen = false[\s\S]*?this\.remindRows = \[\]/)
})

test('EpReminders watches task.taskId to trigger the reset (panel stays open across hydrate)', () => {
  assert.match(REMINDERS, /watch: \{[\s\S]*?'task\.taskId' \(\) \{ this\.reset\(\) \}/)
})

test('EditPanel hydrate() replaces the task object (so the child watcher fires on switch)', () => {
  // 2026-10-02: hydrate snapshots from the LIVE store row when it exists (deep-water J2 fix),
  // so the whole-object assignment now goes through the shaped snapshot — same contract: `this.e`
  // is replaced wholesale, never mutated in place. [re-anchor] snapshot shaping moved to
  // editpanel/hydrate.js; the parent assigns the returned `shaped.snap`.
  assert.match(PARENT, /this\.e = shaped\.snap/)
  assert.match(HYDRATE, /return \{ snap, keySeq \}/)
})

/* ---------------- 2. [P2] undo must not cross tasks ---------------- */

test('pure helpers — sameTask rejects empty/changed task ids', () => {
  const { sameTask } = extractPure(REMINDERS, 'EpReminders.vue')
  assert.equal(sameTask('t1', 't1'), true)
  assert.equal(sameTask('t2', 't1'), false)
  assert.equal(sameTask(null, 't1'), false)
  assert.equal(sameTask(undefined, 't1'), false)
})

test('EpReminders.removeRemindRow undo captures the taskId and bails on mismatch', () => {
  assert.match(REMINDERS, /removeRemindRow \(i\) \{[\s\S]*?const tid = this\.task && this\.task\.taskId/)
  const undo = REMINDERS.slice(REMINDERS.indexOf('removeRemindRow'))
  assert.match(undo, /if \(!sameTask\(this\.task && this\.task\.taskId, tid\)\) return/)
})

/* ---------------- 3. [A7] removal + undo place rows by REFERENCE (stale-index-proof) ---------------- */

test('EpReminders.removeRemindRow splices via indexOf on the row object (rapid-click safe)', () => {
  // [A7 fix] the captured v-for index goes stale when an earlier row is removed first; both the
  // delete and the undo now locate the row by reference (EditPanel.delSub precedent), replacing
  // the old clampInsertIndex band-aid which still re-inserted at a stale position.
  const body = REMINDERS.match(/removeRemindRow \(i\) \{[\s\S]*?\r?\n {4}\},/)[0]
  assert.match(body, /const at = this\.remindRows\.indexOf\(row\)/)
  assert.doesNotMatch(body, /splice\(i, 1\)/)
  assert.doesNotMatch(body, /clampInsertIndex/)
  assert.doesNotMatch(body, /splice\(i, 0, row\)/)
})

/* ---------------- 4. [P2] EpSubtasks stable row keys ---------------- */

test('EpSubtasks rows key off the stable _key (pure, no index fallback), not bare :key="i"', () => {
  // [W26] the text+index fallback key is gone — every row is guaranteed a minted `_key`
  assert.match(SUBTASKS, /:key="s\._key"/)
  assert.doesNotMatch(SUBTASKS, /s\.text \+ '_' \+ i/)
  assert.doesNotMatch(SUBTASKS, /:key="i"/)
})

test('EditPanel mints _key on hydrate and addSub; serializes subtasks with _key stripped', () => {
  // [re-anchor] hydrate-time minting moved to editpanel/hydrate.js (buildPanelSnapshot loops
  // the passed subList and returns the advanced keySeq; the parent stores it back).
  assert.match(HYDRATE, /for \(const sub of subList\) \{ if \(sub && sub\._key == null\) sub\._key = \+\+keySeq \}/)
  assert.match(PARENT, /this\._subKeySeq = shaped\.keySeq/)
  assert.match(PARENT, /this\.subList\.push\(\{ text, checked: false, _key: \+\+this\._subKeySeq \}\)/)
  // _key is render-only: it must never leak into the persisted subtasks JSON
  // (regex window widened: the drain patch now wraps the value in a `subtasks: { ... }` group)
  assert.match(PARENT, /subtasks: JSON\.stringify\(this\.subList\.map\(\(\{ _key, \.\.\.rest \}\) => rest\)\)/)
})

/* ---------------- 5. [P2] EpDependencies stays expanded after addPred ---------------- */

test('addPred no longer force-collapses the popover (symmetric with rmPred)', () => {
  const addPred = DEPS.slice(DEPS.indexOf('addPred (id)'), DEPS.indexOf('rmPred (id)'))
  assert.ok(!addPred.includes('this.depOpen = false'), 'addPred must not close the popover')
})

test('rmPred also keeps the popover open (multi-select symmetry)', () => {
  const rmPred = DEPS.slice(DEPS.indexOf('rmPred (id)'))
  assert.ok(!rmPred.includes('this.depOpen = false'), 'rmPred must not close the popover')
})

/* ---------------- 6. [P2] EpDependencies ARIA: group, not listbox/option ---------------- */

test('deps popover is a group; rows no longer masquerade as listbox options', () => {
  assert.match(DEPS, /class="ep-cat-pop" role="group"/)
  assert.doesNotMatch(DEPS, /role="listbox"/)
  assert.doesNotMatch(DEPS, /role="option"/)
  // candidate rows stay keyboard-operable as buttons
  assert.match(DEPS, /class="ep-cat-opt" role="button"/)
})

/* ---------------- 7. [P2] EditPanel Esc priority: inner popovers -> preview -> panel ---------------- */

test('Esc closes the inner popovers first, then the image preview, then the panel', () => {
  // [re-anchor] the Esc routing moved verbatim to editpanel/panelSetup.js (escKeydownGuard);
  // the parent mounts it. Same ordering contract.
  const start = PANEL_SETUP.indexOf('export function escKeydownGuard')
  const handler = PANEL_SETUP.slice(start)
  const idxCat = handler.indexOf('ctx.catOpen = false')
  const idxRemind = handler.indexOf('rem.remindOpen = false')
  const idxDep = handler.indexOf('dep.depOpen = false')
  const idxPreview = handler.indexOf('ctx.previewImg = null')
  // D6-F1: panel close now routes through closeEditCleanup (empty inline-created task cleanup)
  const idxPanel = handler.indexOf("dispatch('ui/closeEditCleanup')")
  for (const [name, idx] of [['catOpen', idxCat], ['remindOpen', idxRemind], ['depOpen', idxDep]]) {
    assert.ok(idx >= 0, `Esc handler must close ${name}`)
    assert.ok(idx < idxPreview, `${name} must close before the image preview`)
  }
  assert.ok(idxCat < idxRemind && idxRemind < idxDep, 'inner popovers checked before the preview')
  assert.ok(idxPreview >= 0 && idxPreview < idxPanel, 'preview closes before the panel')
  assert.match(PARENT, /this\._onKeydown = panelSetup\.escKeydownGuard\(this\)/)
})

test('EditPanel holds refs for the reminder/dependency children (Esc + future ref control)', () => {
  assert.match(PARENT, /<ep-reminders ref="remindBlock"/)
  assert.match(PARENT, /<ep-dependencies ref="depBlock"/)
})
