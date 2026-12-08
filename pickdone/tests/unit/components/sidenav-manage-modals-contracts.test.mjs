/**
 * Pins the side-nav manage modal contracts (source-level assertions).
 * - Categories modal: countOf excludes recycle-bin rows exactly like previewOf.
 * - The count badge (role=button) activates on Enter; Space is left to the global role-element
 *   handler in main.js (a local @keydown.space would double-toggle).
 * - Categories modal rename focus queries at document level, because append-to-body moves the
 *   dialog DOM out of this.$el.
 * - Tags modal: keyboard rename prefills tagMgrName and selects the text through the same entry as
 *   click.
 * Run: node --test tests/unit/components/sidenav-manage-modals-contracts.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')

const catModal = read('renderer/js/components/side-nav/SnManageCategoriesModal.vue')
const tagModal = read('renderer/js/components/side-nav/SnManageTagsModal.vue')

test('categories: countOf excludes recycle-bin rows like previewOf', () => {
  assert.match(catModal, /countOf \(id\) \{[\s\S]*?t\.categoryId === id && !t\.complete && !t\.delete/)
  // preview keeps its own filter (regression guard)
  assert.match(catModal, /previewOf \(id\) \{[\s\S]*?!t\.complete && !t\.delete/)
})

test('categories: count badge activates on Enter (Space via the global role-element handler)', () => {
  const badge = catModal.match(/<em class="cat-mgr-count"[\s\S]*?<\/em>/)[0]
  assert.match(badge, /role="button"/)
  assert.match(badge, /@keydown\.enter\.prevent="toggleMgrPreview\(c\.categoryId\)"/)
  // d4 fix (701b0ba class): NO local @keydown.space — main.js's global Space capture already
  // clicks role-bearing elements, so a local binding double-toggled (open+close)
  assert.ok(!badge.includes('@keydown.space'), 'local Space binding must stay deleted')
})

test('categories: rename focus queries at document level (append-to-body)', () => {
  const fn = catModal.match(/startMgrEdit \(c\) \{([\s\S]*?)\n\s{4}\},/)[1]
  assert.match(fn, /document\.querySelector/)
  assert.ok(!/\$el\.querySelector/.test(fn), 'this.$el.querySelector misses append-to-body dialog DOM')
  assert.match(fn, /inp\.focus\(\); inp\.select\(\)/)
})

test('tags: keyboard rename prefills and selects via the same entry as click', () => {
  const row = tagModal.match(/<span v-else class="cat-mgr-name"[\s\S]*?<\/span>/)[0]
  assert.match(row, /@click="startTagEdit\(t\)"/)
  assert.match(row, /@keydown\.enter\.prevent="startTagEdit\(t\)"/)
  assert.ok(!/tagMgrEditing=t\.name/.test(row), 'inline flag flip without prefill must be gone')
  const fn = tagModal.match(/startTagEdit \(t\) \{([\s\S]*?)\n\s{4}\},/)[1]
  assert.match(fn, /this\.tagMgrName = t\.name/)
  assert.match(fn, /document\.querySelector\('\.tag-mgr-dialog input\.sn-cat-edit'\)/)
  assert.match(fn, /inp\.focus\(\); inp\.select\(\)/)
  // unique dialog marker so the document-level query cannot hit the categories dialog
  assert.match(tagModal, /class="cat-mgr-dialog tag-mgr-dialog"/)
})
