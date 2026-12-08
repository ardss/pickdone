/**
 * EditPanel decomposition anchors (source-level, node:test, no mount). Locks the architecture:
 * children (EpReminders, EpSubtasks, EpAttachments, EpDependencies) only emit, the parent owns the
 * save pipeline and is the single dispatcher of todo/updateTodoFields in the edit-panel family.
 * - Children never touch the save pipeline (emit-only contract) and declare their change events.
 * - EditPanel owns the unified save pipeline via utils/editSave.js; restoreFromBin drains only
 *   subtasks / imgs / files through takeDirty.
 * - The attachmentUrlPresent pure block and its consumer stay in the edit-panel family.
 * - The parent gates the deps block on the single-switch devMode and composes the children; child
 *   view blocks carry their own styles while the parent keeps the shared selectors.
 * Run: node --test tests/unit/components/editpanel-decomposition-anchors.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')

const PARENT = 'renderer/js/components/EditPanel.vue'
const KIDS = [
  'renderer/js/components/edit-panel/EpReminders.vue',
  'renderer/js/components/edit-panel/EpSubtasks.vue',
  'renderer/js/components/edit-panel/EpAttachments.vue',
  'renderer/js/components/edit-panel/EpDependencies.vue'
]

test('split: the four edit-panel child components exist', () => {
  for (const f of KIDS) assert.ok(read(f).includes('<template>'), `${f} missing`)
})

test('split: children never touch the save pipeline (emit-only contract)', () => {
  for (const f of KIDS) {
    const src = read(f)
    assert.ok(!src.includes('updateTodoFields'), `${f} must not dispatch todo/updateTodoFields`)
    assert.ok(!src.includes('queueSave'), `${f} must not call queueSave`)
    assert.ok(!src.includes('markDirty'), `${f} must not call markDirty`)
  }
})

test('split: children declare their change events', () => {
  assert.match(read(KIDS[0]), /emits: \['commit', 'clear', 'offsets'\]/)
  // [R2] 'rename' joined the contract: EpSubtasks' inline rename editor commits via the emit
  assert.match(read(KIDS[1]), /emits: \['add', 'toggle', 'remove', 'move', 'rename'\]/)
  assert.match(read(KIDS[2]), /emits: \['pick', 'preview', 'remove'\]/)
  assert.match(read(KIDS[3]), /emits: \['patch'\]/)
})

test('split: EditPanel owns the unified save pipeline via utils/editSave.js', () => {
  const src = read(PARENT)
  assert.match(src, /import \{ createSaveQueue, createPersistProbe \} from '\.\.\/utils\/editSave\.js'/) // w30 P0: the enqueue-vs-persisted probe rides the same module
  assert.match(src, /this\._save = createSaveQueue\(this\.\$store, \{/)
  // dirty list-style fields collected at drain time, keyed like the original flags
  for (const k of ['subtasks', 'imgs', 'files', 'preds']) {
    assert.ok(src.includes(`${k}: {`), `dirtyPatchFor missing key ${k}`)
  }
})

test('split: restoreFromBin drains only subtasks/imgs/files through takeDirty (original flag wipe semantics)', () => {
  // [re-anchor] restoreFromBin now delegates to editpanel/binRestore.js (structure-size ratchet);
  // the takeDirty key list lives verbatim there, the parent keeps the one-line delegation.
  const src = read('renderer/js/components/editpanel/binRestore.js')
  assert.match(src, /takeDirty\(\['subtasks', 'imgs', 'files'\]\)/)
  assert.match(read(PARENT), /binRestore\.restoreFromBin\(this\)/)
})

test('split: the attachmentUrlPresent pure block + its consumer stay in the edit-panel family', () => {
  // [re-anchor] the block moved verbatim to utils/attachmentRefs.js (structure-size ratchet) and
  // its consumer (removeFileWithUndo's deleteFromDisk guard) to edit-panel/attachments.js; the
  // parent imports both and delegates.
  const util = read('renderer/js/utils/attachmentRefs.js')
  assert.match(util, /export function attachmentUrlPresent \(row, url\)/)
  const impl = read('renderer/js/components/edit-panel/attachments.js')
  assert.match(impl, /import \{ attachmentUrlPresent \} from '\.\.\/\.\.\/utils\/attachmentRefs\.js'/)
  assert.match(impl, /attachmentUrlPresent\(row, item\.url\)/)
  assert.match(read(PARENT), /attachments\.removeFileWithUndo\(this, arrName, idx\)/)
})

test('split: parent still gates the deps block on the single-switch devMode and composes the children', () => {
  const src = read(PARENT)
  assert.match(src, /devMode \(\) \{ const s = this\.\$store\.state\.settings; return !!s\.showDepsModule \}/)
  assert.ok(src.includes('<div v-if="devMode" class="ep-cat-wrap">'), 'deps block keyed on devMode')
  for (const tag of ['<ep-reminders', '<ep-subtasks', '<ep-attachments', '<ep-dependencies']) {
    assert.ok(src.includes(tag), `parent template missing ${tag}`)
  }
  // components option wires the children (not global registration); EpTomato/EpTags joined in
  // maint/dw-wave2 domain-2
  assert.match(src, /components: \{ EpReminders, EpSubtasks, EpAttachments, EpDependencies, EpTomato, EpTags \}/)
})

test('split: child view blocks carry their own styles; parent keeps the shared selectors', () => {
  assert.match(read(KIDS[0]), /\.ep-remind-pop/)
  assert.match(read(KIDS[1]), /\.ep-sub-move/)
  assert.match(read(KIDS[2]), /\.ep-img-cell/)
  assert.match(read(KIDS[3]), /\.ep-dep-truncated/)
  // shared across parent rows and child DOM (deadline/repeat/done rows); the parent's global
  // styles moved verbatim to edit-panel/editPanel.css (structure-size ratchet)
  const sharedCss = read('renderer/js/components/edit-panel/editPanel.css')
  assert.match(sharedCss, /\.ep-remind-clear \{/)
  assert.match(sharedCss, /\.ep-remind-label \{/)
  assert.match(sharedCss, /\.ep-sub-check \{/)
})
