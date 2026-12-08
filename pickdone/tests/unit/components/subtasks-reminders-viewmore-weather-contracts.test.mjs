/**
 * Pins renderer component contracts (node:test, no Vue mount): source anchors plus pure blocks
 * marked "[d12-fixes] pure-start ... pure-end" in the .vue sources.
 * - EpSubtasks declares the rename emit, renders an inline rename editor, commits a trimmed rename
 *   keyed by _key and is re-entrancy safe; EditPanel routes @rename through the unified save pipeline.
 * - EpTags: the tag input commits only on Enter, never on blur.
 * - EpReminders: an all-null commit does not close the editor while rows are still being edited.
 * - TodoGroupBlock: the gear button carries an accessible label; header-append buttons are revealed
 *   on focus-within like on hover.
 * - SnTagPanel renders a +N overflow row past the 10-tag cap and emits more; SideNav wires it to the
 *   manage-tags modal.
 * - ViewMoreMenu: one closeMenu path returns focus to the trigger; the outside-mousedown closer does
 *   not refocus.
 * - WeatherWidget: loadCityShape stamps a sequence token so only the latest load assigns the shape;
 *   the eviction planner keeps the newest `max` entries.
 * Run: node --test tests/unit/components/subtasks-reminders-viewmore-weather-contracts.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')

const PARENT = read('renderer/js/components/EditPanel.vue')
const SUBTASKS = read('renderer/js/components/edit-panel/EpSubtasks.vue')
const REMINDERS = read('renderer/js/components/edit-panel/EpReminders.vue')
const GROUP = read('renderer/js/components/TodoGroupBlock.vue')
const TAGPANEL = read('renderer/js/components/side-nav/SnTagPanel.vue')
const SIDENAV = read('renderer/js/components/SideNav.vue')
const VIEWMORE = read('renderer/js/components/ViewMoreMenu.vue')
const WEATHER = read('renderer/js/components/WeatherWidget.vue')
const TAGS = read('renderer/js/components/edit-panel/EpTags.vue')
const EN_E = read('renderer/js/i18n/locales/en-US-E.js')
const ZH_E = read('renderer/js/i18n/locales/zh-CN-E.js')

/** Extract the "[d12-fixes] pure-start ... pure-end" block from a source file and evaluate it. */
function extractPure (src, file, names) {
  const s = src.indexOf('[d12-fixes] pure-start')
  assert.ok(s >= 0, `pure block not found in ${file}`)
  const codeStart = src.indexOf('*/', s) + 2
  const codeEnd = src.indexOf('[d12-fixes] pure-end')
  const exports = {}
  // eslint-disable-next-line no-new-func
  new Function('exports', src.slice(codeStart, codeEnd) + `\nObject.assign(exports, { ${names.join(', ')} })`)(exports)
  return exports
}

/* ---------------- R2: EpSubtasks inline rename + EditPanel wiring ---------------- */

test('EpSubtasks declares the rename emit and renders an inline rename editor', () => {
  assert.match(SUBTASKS, /emits: \['add', 'toggle', 'remove', 'move', 'rename'\]/)
  // [W26] row ops are identified by the row object / its stable `_key`, no longer an index
  assert.match(SUBTASKS, /@dblclick="startRename\(s\)"/)
  // D4 (17bddc2b) added the IME guard: Enter commits via onRenameEnter (composition-aware),
  // commitRename remains the blur/normal path
  assert.match(SUBTASKS, /@keydown\.enter\.prevent\.stop="onRenameEnter\(s, \$event\)"/)
  assert.match(SUBTASKS, /@blur="commitRename\(s\)"/)
})

test('commitRename emits rename with (row, trimmed text) keyed by _key and is re-entrancy safe', () => {
  const commit = SUBTASKS.slice(SUBTASKS.indexOf('commitRename (s)'))
  assert.match(commit, /if \(!s \|\| this\.renameKey !== s\._key\) return/, 'blur after Enter commit is a no-op')
  assert.match(commit, /this\.\$emit\('rename', s, text\)/)
})

test('EditPanel binds @rename and routes it through the unified save pipeline', () => {
  assert.match(PARENT, /@rename="renameSub"/)
  // [re-anchor] renameSubInList moved to editpanel/subtaskOps.js (structure-size ratchet); the
  // parent's renameSub delegates with the host as vm.
  const fn = read('renderer/js/components/editpanel/subtaskOps.js').slice(read('renderer/js/components/editpanel/subtaskOps.js').indexOf('renameSubInList'))
  assert.match(fn, /_key === sub\._key/, 'the row is resolved by its stable _key')
  assert.match(fn, /sub2\.text = t/)
  assert.match(fn, /markDirty\('subtasks'\); vm\.queueSave\(\{\}\)/)
  assert.match(PARENT, /renameSub \(sub, text\) \{ return subtaskOps\.renameSubInList\(this, sub, text\) \}/)
})

/* ---------------- R15: EpTags Enter-only commit (no @blur commit) ---------------- */

test('the tag input no longer commits on blur — Enter is the only commit path', () => {
  assert.doesNotMatch(TAGS, /@blur="addTag"/, 'blur must not fire addTag (surprise commit on click-away/IME)')
  assert.match(TAGS, /@keydown\.enter\.prevent="onTagEnter"/)
  // the IME guard stays on the Enter path
  assert.match(TAGS, /onTagEnter \(e\) \{\s*\n\s*if \(e\.isComposing \|\| e\.keyCode === 229\) return/)
})

/* ---------------- R5: EpReminders null-time row retention ---------------- */

test('an all-null commit does not close the editor while rows are still being edited', () => {
  // Without the fix the body is `if (!list.length) { this.clearRemind(); return }` — clearing the
  // time picker on the only row closed the popover and dropped the uncommitted row.
  const commit = REMINDERS.slice(REMINDERS.indexOf('commitReminders ()'))
  assert.match(commit, /if \(!list\.length\) \{\s*\n\s*if \(!this\.remindRows\.length\) this\.clearRemind\(\)/)
  assert.doesNotMatch(commit, /if \(!list\.length\) \{ this\.clearRemind\(\); return \}/)
})

/* ---------------- R7/R8: TodoGroupBlock gear label + focus-within ---------------- */

test('gear button carries an accessible label, not just a hover title', () => {
  assert.match(GROUP, /:aria-label="\$t\('statsE\.TodoGroupBlock\.groupSettingsAria'\)"/)
  // [D18-DOM3] copy made honest: the gear opens the GLOBAL settings modal, so the label no longer claims a group-scoped surface
  assert.match(EN_E, /"groupSettingsAria": "Open view settings"/)
  assert.match(ZH_E, /"groupSettingsAria": "打开视图设置"/)
})

test('header-append buttons are revealed on focus-within, matching hover', () => {
  assert.match(GROUP, /\.todo-list-item-group__header-container:focus-within \.todo-list-item-group__header-append\{opacity:1\}/)
})

/* ---------------- R12: SnTagPanel '+N more' overflow ---------------- */

test('SnTagPanel renders a +N overflow row past the 10-tag cap and emits more', () => {
  assert.match(TAGPANEL, /v-if="tags\.length > 10"/)
  assert.match(TAGPANEL, /tags\.length - 10/)
  assert.match(TAGPANEL, /emits: \['more'\]/)
  assert.match(TAGPANEL, /\$emit\('more'\)/)
  // shard contract (w5-sidenav-split): side-nav keys stay in statsG.SideNav — the row reuses
  // the existing manageTagTitle key instead of minting a new one
  assert.match(TAGPANEL, /\$t\('statsG\.SideNav\.manageTagTitle'\)/)
})

test('SideNav wires the overflow row to the manage-tags modal', () => {
  assert.match(SIDENAV, /<sn-tag-panel v-if="showTagPanel" @more="tagMgrVisible = true"\/>/)
})

/* ---------------- R13: ViewMoreMenu focus return on every close path ---------------- */

test('a single closeMenu path returns focus to the trigger; all close paths use it', () => {
  assert.match(VIEWMORE, /closeMenu \(refocus = true\) \{/)
  const close = VIEWMORE.slice(VIEWMORE.indexOf('closeMenu (refocus = true)'))
  assert.match(close, /const btn = this\.\$el && this\.\$el\.querySelector\('\.view-more-btn'\)/)
  assert.match(close, /if \(btn\) btn\.focus\(\)/)
  // Escape, item click — keyboard-anchored closers refocus the trigger via closeMenu()
  assert.match(VIEWMORE, /e\.key === 'Escape'[\s\S]{0,80}this\.closeMenu\(\)/)
  assert.match(VIEWMORE, /this\.closeMenu\(\)\s*\n\s*\},\s*\n\s*onDocDown/)
  // the trigger-click toggle keeps its own close (focus already sits on the button)
  assert.match(VIEWMORE, /if \(this\.open\) \{ this\.open = false; return \}/)
})

test('the outside-mousedown closer does NOT refocus the trigger (no surprise focus yank)', () => {
  // A mouse user clicking elsewhere on the page deliberately moved focus there; the pre-R13b
  // code refocused the ⋮ button on that path too (surprise focus ring / scroll-into-view).
  assert.match(VIEWMORE, /!e\.target\.closest\('\.view-more-btn'\)\) this\.closeMenu\(false\)/)
  const close = VIEWMORE.slice(VIEWMORE.indexOf('closeMenu (refocus = true)'))
  assert.match(close, /if \(!refocus\) return/, 'closeMenu must skip the focus return when refocus=false')
})

/* ---------------- Fault-4: WeatherWidget shape sequence token ---------------- */

test('loadCityShape stamps a sequence token and only the latest load assigns shape', () => {
  const fn = WEATHER.slice(WEATHER.indexOf('async loadCityShape (city)'))
  assert.match(fn, /const seq = this\._shapeSeq = \(this\._shapeSeq \|\| 0\) \+ 1/)
  assert.match(fn, /if \(seq === this\._shapeSeq\) this\.shape = s/)
  // reset() invalidates in-flight loads too
  const reset = WEATHER.slice(WEATHER.indexOf('reset () {'), WEATHER.indexOf('async loadCityShape'))
  assert.match(reset, /this\._shapeSeq = \(this\._shapeSeq \|\| 0\) \+ 1/)
})

/* ---------------- Fault-16: shape cache eviction ---------------- */

test('eviction planner keeps the newest `max` entries and plans the rest for deletion', () => {
  const { planShapeCacheEviction } = extractPure(WEATHER, 'WeatherWidget.vue', ['planShapeCacheEviction'])
  const entries = Array.from({ length: 45 }, (_, i) => ({ key: 'geoShape-v2-c' + i, at: 1000 + i }))
  const doomed = planShapeCacheEviction(entries, 40)
  assert.equal(doomed.length, 5, 'exactly the overflow is evicted')
  assert.deepEqual([...doomed].sort(), ['geoShape-v2-c0', 'geoShape-v2-c1', 'geoShape-v2-c2', 'geoShape-v2-c3', 'geoShape-v2-c4'],
    'the OLDEST entries (lowest at) are evicted, newest kept')
  assert.deepEqual(planShapeCacheEviction(entries.slice(0, 40), 40), [], 'at the cap nothing is evicted')
  assert.deepEqual(planShapeCacheEviction([{ key: 'k', at: 0 }, null, {}], 40), [], 'malformed entries never crash the planner')
})
