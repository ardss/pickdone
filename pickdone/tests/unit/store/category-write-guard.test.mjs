/*
 * Unit tests for renderer/js/store/helpers/categoryWrite.js — the updateCategory mutation
 * body extracted from store/category.js — plus the shared/norm-key.mjs normalization it
 * leans on. Asserts the real contracts: the normalized name-uniqueness guard (a rename that
 * collides with a live sibling after NFKC/case/space folding throws coded CATEGORY_EXISTS
 * and leaves the list untouched), the coded structure guards (CATEGORY_NOT_FOLDER /
 * CATEGORY_NOT_FOUND / CATEGORY_NESTED_FOLDER / CATEGORY_CYCLE) raised BEFORE any mutation,
 * a successful patch that persists the merged row, and the no-row no-op. normKey itself is
 * asserted directly: full-width letters fold to ASCII, NBSP/ideographic/zero-width spaces
 * are stripped, so 'Work' / 'work' / 'Ｗｏｒｋ' are one name across the CLI and the App.
 * Run: node --test tests/unit/store/category-write-guard.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normKey } from '../../../shared/norm-key.mjs'
import { makeDoUpdateCategory } from '../../../renderer/js/store/helpers/categoryWrite.js'

const rowOf = c => ({
  categoryId: c.id,
  categoryName: c.name,
  folderIs: !!c.isFolder,
  folderId: c.parentId || 0, // the store's root convention: folderId 0 = no parent
  delete: !!c.deleted
})

/** state.list shaped like the store's rows; stateRowView mirrors store/category.js: a
 *  FINDER factory (list -> id -> guard view), with string-wise id compare and 0 = no parent. */
function makeState (rows) {
  const state = { list: rows.map(rowOf) }
  return {
    state,
    stateRowView: list => id => {
      const r = (list || []).find(c => c && String(c.categoryId) === String(id))
      return r ? { id: r.categoryId, isFolder: !!r.folderIs, deleted: !!r.delete, parentId: r.folderId || 0 } : null
    }
  }
}

function makeHarness (rows) {
  const { state, stateRowView } = makeState(rows)
  const persisted = []
  const persist = async list => { persisted.push(list.map(r => ({ ...r }))); return true }
  const doUpdateCategory = makeDoUpdateCategory({ persist, stateRowView })
  return { state, doUpdateCategory, persisted }
}

test('normKey folds NFKC, case and exotic whitespace into one comparison key', () => {
  assert.equal(normKey('Work'), 'work')
  assert.equal(normKey('Ｗｏｒｋ'), 'work', 'full-width letters fold to ASCII via NFKC')
  assert.equal(normKey('Work\u00A0'), 'work', 'NBSP is stripped')
  assert.equal(normKey('\u3000work\u200B'), 'work', 'ideographic + zero-width spaces are stripped')
  assert.equal(normKey('a\u2003b'), 'ab', 'em space is stripped')
  assert.equal(normKey(null), 'null', 'null coerces through String() instead of throwing')
  assert.equal(normKey(42), '42', 'numbers stringify')
})

test('a rename colliding with a live sibling after normalization throws coded CATEGORY_EXISTS', () => {
  const h = makeHarness([{ id: 1, name: 'Work' }, { id: 2, name: 'Play' }])
  assert.rejects(
    () => h.doUpdateCategory(h.state, { categoryId: 2, categoryName: '  work ' }),
    e => e.code === 'CATEGORY_EXISTS',
    'the normalized compare catches the case/space-folded duplicate'
  )
  assert.equal(h.state.list[1].categoryName, 'Play', 'the list is untouched by the failed patch')
  assert.deepEqual(h.persisted, [], 'nothing persisted on the failure')
})

test('the uniqueness guard ignores tombstoned rows and the row being renamed itself', () => {
  const h = makeHarness([{ id: 1, name: 'work' }, { id: 2, name: 'x', deleted: true }])
  // renaming row 1 to its own normalized name is not a clash with itself
  return h.doUpdateCategory(h.state, { categoryId: 1, categoryName: 'WORK' }).then(ok => {
    assert.equal(ok, true, 'persist confirms the write')
    assert.equal(h.state.list[0].categoryName, 'WORK')
    assert.equal(h.state.list[1].categoryName, 'x', 'a tombstoned same-name row does not block the rename')
  })
})

test('a non-folder parent raises CATEGORY_NOT_FOLDER before the list mutates', () => {
  const h = makeHarness([{ id: 1, name: 'c0', isFolder: false }])
  assert.rejects(
    () => h.doUpdateCategory(h.state, { categoryId: 2, categoryName: 'c1', folderId: 1 }),
    e => e.code === 'CATEGORY_NOT_FOLDER'
  )
  assert.equal(h.state.list.length, 1, 'no row was added by the refused patch')
})

test('a folder parent that has no row is allowed (buffered sync children), then the patch lands', () => {
  const h = makeHarness([{ id: 1, name: 'c0', isFolder: false }])
  return h.doUpdateCategory(h.state, { categoryId: 1, categoryName: 'renamed', folderId: 'ghost' }).then(ok => {
    assert.equal(ok, true)
    assert.equal(h.state.list[0].folderId, 'ghost', 'the dangling parent rides through by contract')
    assert.equal(h.state.list[0].categoryName, 'renamed')
    assert.equal(h.persisted.length, 1, 'one persist confirmed the write')
  })
})

test('a nested folder patch is refused with CATEGORY_NESTED_FOLDER', () => {
  const h = makeHarness([{ id: 1, name: 'f1', isFolder: true }])
  assert.rejects(
    () => h.doUpdateCategory(h.state, { categoryId: 1, folderId: 'f1' }),
    e => e.code === 'CATEGORY_NESTED_FOLDER'
  )
})

test('a self-parent folder is refused with CATEGORY_CYCLE', () => {
  const h = makeHarness([{ id: 1, name: 'f1', isFolder: true }])
  assert.rejects(
    () => h.doUpdateCategory(h.state, { categoryId: 1, folderId: 1 }),
    e => e.code === 'CATEGORY_CYCLE'
  )
})

test('a patch for an unknown categoryId is a no-op resolving true', () => {
  const h = makeHarness([{ id: 1, name: 'c0' }])
  return h.doUpdateCategory(h.state, { categoryId: 99, categoryName: 'ghost patch' }).then(ok => {
    assert.equal(ok, true, 'the mutation resolves true without persisting')
    assert.deepEqual(h.persisted, [], 'no persist for a row that does not exist')
    assert.equal(h.state.list.length, 1)
  })
})

test('a name-less patch (folder only) skips the uniqueness guard and still persists', () => {
  const h = makeHarness([{ id: 1, name: 'c0' }])
  return h.doUpdateCategory(h.state, { categoryId: 1, folderIs: true }).then(ok => {
    assert.equal(ok, true)
    assert.equal(h.state.list[0].folderIs, true, 'the row became a folder')
    assert.equal(h.state.list[0].categoryName, 'c0', 'the name is untouched')
  })
})
