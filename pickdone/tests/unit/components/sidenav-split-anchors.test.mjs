/**
 * SideNav split anchors (source-level assertions): the manage modals and the tag panel live in
 * components/side-nav/ (SnManageCategoriesModal.vue with the mgrDrag* sort state machine,
 * SnManageTagsModal.vue with the tagMgr* rename / delete rewrite, SnTagPanel.vue) with the behaviour
 * unchanged.
 * - The parent registers the three children and delegates via open prop / close emit; the dialogs
 *   stay mounted (open prop) so el-dialog's transition is kept, and the parent renders no el-dialog
 *   itself. The '+N more' row of SnTagPanel opens the manage-tags modal.
 * - SnManageCategoriesModal owns the mgrDrag* state machine verbatim and deletes through the shared
 *   undoable categoryDelete.
 * - SnManageTagsModal owns tagMgr* verbatim.
 * - SnTagPanel is a multi-root fragment (rows stay direct children of the sn-tags section), reads
 *   tags from the single todo/tagCounts getter and navigates with the same contract as SideNav.go.
 * - Lifecycle side effects (dbCall userTags, _narrowMql cleanup) stay in the parent; the sidebar
 *   category drag state machine (catDrag*) stays in the parent untouched.
 * - i18n keys stay in their original shards; cat-mgr styles moved to the modal components while the
 *   parent keeps the sn- styles.
 * Run: node --test tests/unit/components/sidenav-split-anchors.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')

const sideNav = read('renderer/js/components/SideNav.vue')
const catModal = read('renderer/js/components/side-nav/SnManageCategoriesModal.vue')
const tagModal = read('renderer/js/components/side-nav/SnManageTagsModal.vue')
const tagPanel = read('renderer/js/components/side-nav/SnTagPanel.vue')

test('SideNav split: parent registers the three side-nav children', () => {
  assert.match(sideNav, /import SnTagPanel from '\.\/side-nav\/SnTagPanel\.vue'/)
  assert.match(sideNav, /import SnManageCategoriesModal from '\.\/side-nav\/SnManageCategoriesModal\.vue'/)
  assert.match(sideNav, /import SnManageTagsModal from '\.\/side-nav\/SnManageTagsModal\.vue'/)
  assert.match(sideNav, /components: \{ WeatherWidget, SnTagPanel, SnManageCategoriesModal, SnManageTagsModal,/)
})

test('SideNav split: parent delegates to the children via open prop / close emit', () => {
  assert.match(sideNav, /<sn-manage-categories-modal :open="manageVisible" @close="manageVisible=false"\/>/)
  assert.match(sideNav, /<sn-manage-tags-modal :open="tagMgrVisible" @close="tagMgrVisible=false"\/>/)
  // [R12] the '+N more' overflow row emits 'more'; SideNav opens the manage-tags modal with it
  assert.match(sideNav, /<sn-tag-panel v-if="showTagPanel" @more="tagMgrVisible = true"\/>/)
  // dialogs stay mounted (open prop), keeping el-dialog's native open/close transition
  assert.ok(!sideNav.includes('<el-dialog'), 'parent must no longer render any el-dialog directly')
})

test('SnManageCategoriesModal: owns the mgrDrag* sort state machine verbatim', () => {
  for (const name of ['mgrDragId', 'mgrDragOverId', 'mgrDragPos', 'mgrExpanded', 'mgrEditing', 'mgrName']) {
    assert.match(catModal, new RegExp('\\b' + name + '\\b'), name + ' moved with the modal')
    assert.ok(!new RegExp('data \\(\\)[\\s\\S]*?\\b' + name + '\\b').test(sideNav.replace(/\/\/[^\n]*/g, '')),
      name + ' must not remain in the parent data')
  }
  for (const fn of ['dragMgrStart', 'dragMgrOver', 'dropMgrOn', 'startMgrEdit', 'saveMgrEdit', 'previewOf', 'toggleMgrPreview', 'toggleProject', 'removeMgrCat']) {
    assert.match(catModal, new RegExp(fn + ' \\('), fn + ' lives in the modal')
  }
  assert.ok(!/dragMgrStart/.test(sideNav), 'mgr drag handlers must not remain in the parent')
  assert.match(catModal, /emits: \['close'\]/)
  // [contract update] drag sort now goes through reorderWithRollback (W57 F1): awaited persist
  // dispatch category/reorderCategories + in-memory rollback commit on failure, instead of the
  // old fire-and-forget category/reorder commit.
  assert.match(catModal, /reorderWithRollback\(this, ids/, 'drag sort routes through the rollback-safe reorder')
  assert.match(read('renderer/js/components/side-nav/sideNavHandlers.js'), /dispatch\('category\/reorderCategories', ids\)/, 'reorder persists via reorderCategories')
  assert.match(read('renderer/js/components/side-nav/sideNavHandlers.js'), /commit\('category\/reorder', prevIds\)/, 'rollback restores the previous order in memory')
})

test('SnManageCategoriesModal: delete delegates to the shared undoable categoryDelete', () => {
  // D6: delCat moved to side-nav/categoryDelete.js — busy-row guard, failure-isolated
  // reassignment, and the undo-toast doctrine (categories/tasks/filters/settings recoverable)
  assert.match(catModal, /deleteCategoryWithUndo/, 'modal delegates to the shared module')
  const shared = read('renderer/js/components/side-nav/categoryDelete.js')
  assert.match(shared, /category\/softDelete/, 'soft delete happens in the shared path')
  // Wave-D P1-2: the cleanup now tests the FULL cascade victim set (folder descendants too),
  // not just the root categoryId
  assert.match(shared, /victimKey\.has\(String\(st\.todoBoxCategoryId\)\)/, 'todoBox cleanup kept')
  assert.match(catModal, /isProject \(id\)/, 'project guard stays in the modal (set/cancel project button)')
  assert.match(shared, /filters\/save/, 'cascaded saved filters are restored on undo')
})

test('SnManageTagsModal: owns tagMgr* rename/delete rewrite verbatim', () => {
  assert.match(tagModal, /tagMgrEditing/, 'tagMgrEditing moved with the modal')
  assert.match(tagModal, /tagMgrName/)
  assert.ok(!/tagMgrEditing/.test(sideNav), 'tagMgrEditing must not remain in the parent')
  for (const fn of ['tagTodos', 'renameTag', 'removeTag']) {
    assert.match(tagModal, new RegExp(fn + ' \\('), fn + ' lives in the tag modal')
    assert.ok(!new RegExp(fn + ' \\(').test(sideNav), fn + ' must not remain in the parent')
  }
  assert.match(tagModal, /emits: \['close'\]/)
  assert.match(tagModal, /updateTodoFields/, 'rename/delete still rewrite task content via dispatch')
})

test('SnTagPanel: multi-root fragment (rows stay direct children of the sn-tags section — zero DOM diff)', () => {
  const tpl = tagPanel.match(/<template>([\s\S]*)<\/template>/)[1]
  assert.ok(!/<div>\s*<div v-for/.test(tpl), 'no wrapper div around the v-for rows')
  assert.match(tpl, /<div v-for="t in tags\.slice\(0,10\)"/)
  assert.match(tpl, /class="sn-cat-item" role="link" tabindex="0"/)
  assert.match(tpl, /<em class="sn-badge">\{\{t\.count\}\}<\/em>/)
})

test('SnTagPanel: reads tags from the single todo/tagCounts getter and navigates with the same contract as SideNav.go', () => {
  // Wave-5 dedup update: the tags derivation (previously copied verbatim in SideNav/SnTagPanel/
  // SnManageTagsModal) moved to getters['todo/tagCounts'] (store/todo.js) — see
  // tests/unit/renderer/wave5-view-utils-dedup.test.mjs for the behavior parity of that getter.
  assert.match(tagPanel, /getters\['todo\/tagCounts'\]/)
  assert.ok(!/extractTags/.test(tagPanel), 'the counting loop left the panel')
  assert.match(tagPanel, /navKeyOfRoute\(name\) \|\| \('category:' \+ \(params && params\.id\)\)/)
})

test('SideNav split: lifecycle side effects stay in the parent (dbCall userTags + _narrowMql cleanup)', () => {
  assert.match(sideNav, /dbCall\('getMeta', 'userTags'\)/)
  assert.match(sideNav, /beforeUnmount \(\)/)
  assert.match(sideNav, /removeEventListener\('change', this\._onNarrow\)/)
  assert.ok(!/dbCall|_narrowMql/.test(tagPanel + catModal + tagModal), 'no lifecycle side effects leaked into children')
})

test('SideNav split: i18n keys stay in their original shards (no key moves or renames)', () => {
  for (const src of [sideNav, catModal, tagModal, tagPanel]) {
    const keys = [...src.matchAll(/\$t\('(stats[A-Z]\.[\w.]+)'/g)].map(m => m[1])
    for (const k of keys) {
      // [2026-10-15] statsH.main.actionFailedMsg allowed: the F3 confirmed-write gate reuses the
      // app-wide failure-toast key (same as ProjectView's A4 fix) — not a SideNav shard move
      assert.match(k, /^stats[A-Z]\.SideNav\.|^stats[A-Z]\.(core|tipTitle)|^statsH\.main\.actionFailedMsg$/, k + ' stays in its original i18n shard')
    }
  }
  // expandSidebar was migrated to statsG by G1 — both usages keep pointing at statsG.SideNav.expandSidebar
  assert.match(sideNav, /statsG\.SideNav\.expandSidebar/)
})

test('SideNav split: cat-mgr styles moved to the modal components; parent keeps the sidebar sn- styles', () => {
  assert.ok(!/\.cat-mgr-row \{/.test(sideNav), 'cat-mgr row rules must not remain in the parent')
  assert.match(catModal, /\.cat-mgr-row--dragging/)
  assert.match(catModal, /\.cat-mgr-row--over-before::before/)
  assert.match(catModal, /\.cat-mgr-del--on/)
  assert.match(catModal, /html\[data-theme="dark"\] \.cat-mgr-row/)
  // tag dialog renders cat-mgr rows on its own and can mount alone, so it carries a copy
  assert.match(tagModal, /\.cat-mgr-row \{/)
  // sidebar's own inline-edit input style stays in the always-mounted parent (global CSS)
  assert.match(sideNav, /\.sn-cat-edit \{/)
})

test('SideNav split: the sidebar category drag state machine (catDrag*) stays in the parent untouched', () => {
  for (const fn of ['catDragId', 'dragOverId', 'trashHot', 'dragStartCat', 'dropOnCat', 'dropOnTrash']) {
    assert.match(sideNav, new RegExp('\\b' + fn + '\\b'), fn + ' remains in the parent')
  }
  assert.match(sideNav, /hierarchical \(\) \{ return this\.\$store\.getters\['category\/hierarchical'\] \}/)
})
