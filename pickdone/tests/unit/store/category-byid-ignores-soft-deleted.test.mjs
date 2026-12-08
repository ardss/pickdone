/*
 * A task's categoryId falls back to "uncategorized" in views once its category is soft-deleted:
 * the views' name/color lookups all go through the category/byId getter, which returns null for a
 * soft-deleted category (CLI contract: tasks keep categoryId and fall back to the default in views).
 * byId answers again once the category is restored. No electron required.
 * Run: node --test tests/unit/store/category-byid-ignores-soft-deleted.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
globalThis.window = { location: { hash: '' }, todoAPI: { dbCall: async () => null } }

const mod = await import('../../../renderer/js/store/category.js')
const store = mod.default

function makeState (list) {
  return { list, projectIds: [], projectMeta: {} }
}

test('byId returns null for a soft-deleted category (uncategorized fallback)', () => {
  const state = makeState([
    { categoryId: 1, categoryName: 'Work', categoryColor: '#0f9d8f', delete: false },
    { categoryId: 2, categoryName: 'Gone', categoryColor: '#f76e6e', delete: true }
  ])
  assert.equal(store.getters.byId(state)(2), null, 'deleted category must not answer byId')
  assert.equal(store.getters.byId(state)(1)?.categoryName, 'Work', 'live category still resolves')
  assert.equal(store.getters.byId(state)(999), null, 'missing id still resolves to null')
})

test('byId answers again after the category is restored (delete flag cleared)', () => {
  const state = makeState([{ categoryId: 2, categoryName: 'Gone', categoryColor: '#f76e6e', delete: false }])
  assert.equal(store.getters.byId(state)(2)?.categoryName, 'Gone')
})
