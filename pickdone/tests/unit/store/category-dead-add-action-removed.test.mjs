/**
 * W84-F1 P3 regression: the category store's dead `add` action is gone. It always returned
 * true (swallowing the persist result — W50/W57 family) and had zero callers; all call sites
 * use the awaited `addCategory` channel, which must remain intact.
 * Run: node --test tests/unit/store/category-dead-add-action-removed.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

import category from '../../../renderer/js/store/category.js'

test('category store no longer exposes the always-true `add` action', () => {
  assert.equal(category.actions.add, undefined, 'dead always-true action removed')
  assert.equal(typeof category.actions.addCategory, 'function', 'awaited addCategory channel intact')
})

test('addCategory still routes through the real doAddCategory body (duplicate-name guard)', async () => {
  // behavior probe: the unique-name guard throws a coded error BEFORE any persist — proving the
  // channel runs the hoisted body, not a stub that unconditionally returns true.
  const state = { list: [{ categoryId: 'c1', categoryName: 'Work', categoryColor: '#123456', delete: false }] }
  await assert.rejects(
    () => category.actions.addCategory({ state }, { categoryName: 'work' }),
    e => e.code === 'CATEGORY_EXISTS'
  )
  assert.equal(state.list.length, 1, 'no row added for the rejected duplicate')
})
