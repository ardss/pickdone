/**
 * Regression test: ProjectDocs undo of document deletion must work for native Project V2
 * projects (catId = 'prj_<uuid>') by checking projectV2/byId instead of category.list,
 * while preserving legacy numeric categoryId behavior.
 *
 * Run: node --test tests/unit/components/project-docs-v2-undo.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const sfc = readFileSync(path.join(ROOT, 'renderer/js/components/ProjectDocs.vue'), 'utf8')

function extractDelDoc () {
  const m = sfc.match(/delDoc \(\) \{[\s\S]*?\n {4}\}/)
  assert.ok(m, 'delDoc method found in ProjectDocs.vue')
  const body = m[0].replace(/^delDoc \(\) \{/, '').replace(/\}$/, '')
  // eslint-disable-next-line no-new-func
  return new Function('removeWithUndo', 'window', 'keyOf', 'commit', body)
}

const keyOf = catId => 'projectDocs:' + catId

test('ProjectDocs delDoc undo restores document for a live native Project V2 project', async () => {
  const delDoc = extractDelDoc()
  let undoFn = null
  const removeWithUndo = (_vm, apply, revert) => { apply(); undoFn = revert }
  let persisted = 0
  const doc = { id: 'doc_1', title: 'PRD', body: 'content', updatedAt: 1 }
  const ctx = {
    catId: 'prj_abc123',
    _docsCatId: 'prj_abc123',
    docs: [doc],
    activeId: 'doc_1',
    get active () { return this.docs.find(d => d.id === this.activeId) || null },
    persist () { persisted++ },
    $store: {
      state: { category: { list: [] } }, // native V2 project is absent from category.list
      getters: {
        'projectV2/byId': id => (id === 'prj_abc123' ? { projectId: 'prj_abc123', name: 'V2' } : null)
      }
    }
  }

  delDoc.call(ctx, removeWithUndo, {}, keyOf, () => Promise.resolve())
  assert.equal(ctx.docs.length, 0, 'doc removed immediately')
  assert.equal(persisted, 1)

  await undoFn()
  assert.equal(ctx.docs.length, 1, 'undo restores doc for native V2 project')
  assert.equal(ctx.docs[0].id, 'doc_1')
  assert.equal(ctx.activeId, 'doc_1')
  assert.equal(persisted, 2)
})

test('ProjectDocs delDoc undo skips restore if the native Project V2 project was deleted', async () => {
  const delDoc = extractDelDoc()
  let undoFn = null
  const removeWithUndo = (_vm, apply, revert) => { apply(); undoFn = revert }
  let persisted = 0
  const doc = { id: 'doc_2', title: 'Notes', body: '', updatedAt: 1 }
  const ctx = {
    catId: 'prj_deleted',
    _docsCatId: 'prj_deleted',
    docs: [doc],
    activeId: 'doc_2',
    get active () { return this.docs.find(d => d.id === this.activeId) || null },
    persist () { persisted++ },
    $store: {
      state: { category: { list: [] } },
      getters: { 'projectV2/byId': () => null }
    }
  }

  delDoc.call(ctx, removeWithUndo, {}, keyOf, () => Promise.resolve())
  await undoFn()
  assert.equal(ctx.docs.length, 0, 'deleted V2 project must not resurrect doc')
  assert.equal(persisted, 1)
})

test('ProjectDocs delDoc undo preserves legacy numeric categoryId check against category.list', async () => {
  const delDoc = extractDelDoc()
  let undoFn = null
  const removeWithUndo = (_vm, apply, revert) => { apply(); undoFn = revert }
  let persisted = 0
  const doc = { id: 'doc_3', title: 'Legacy', body: '', updatedAt: 1 }
  const ctx = {
    catId: 100001,
    _docsCatId: 100001,
    docs: [doc],
    activeId: 'doc_3',
    get active () { return this.docs.find(d => d.id === this.activeId) || null },
    persist () { persisted++ },
    $store: {
      state: { category: { list: [{ categoryId: 100001, delete: false }] } },
      getters: { 'projectV2/byId': () => null }
    }
  }

  delDoc.call(ctx, removeWithUndo, {}, keyOf, () => Promise.resolve())
  await undoFn()
  assert.equal(ctx.docs.length, 1, 'legacy numeric categoryId restores when present in category.list')
  assert.equal(persisted, 2)
})
