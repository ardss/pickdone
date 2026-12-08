/**
 * Unit tests for shared/category-structure.mjs, the single-source category structure guards enforced at
 * the DB write bottleneck and reused by the CLI and the renderer store: CATEGORY_CYCLE, CATEGORY_NOT_FOLDER,
 * CATEGORY_NESTED_FOLDER, CATEGORY_NOT_FOUND, and the documented leniency for a parent id with no row at
 * all (sync snapshots are not order-guaranteed).
 * Run: node --test tests/unit/shared/category-structure-guards.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateCategoryStructure } from '../../../shared/category-structure.mjs'

/** findRow over a small id -> row map (rows carry the normalized view shape). */
const finderOf = rows => id => rows.find(r => r.id === id) || null

const FOLDERS = [
  { id: 'f1', isFolder: true, deleted: false, parentId: null },
  { id: 'f2', isFolder: true, deleted: false, parentId: 'f1' }
]

test('a top-level category or a category under a live folder is legal (null)', () => {
  assert.equal(validateCategoryStructure({ id: 'c1', isFolder: false, parentId: null }, finderOf(FOLDERS)), null)
  assert.equal(validateCategoryStructure({ id: 'c1', isFolder: false, parentId: 'f1' }, finderOf(FOLDERS)), null)
  assert.equal(validateCategoryStructure({ id: 'c1', isFolder: false }, null), null, 'no parentId at all')
})

test('no parent id (null / empty string / 0) short-circuits to legal', () => {
  assert.equal(validateCategoryStructure({ id: 'c1', isFolder: false, parentId: null }, () => null), null)
  assert.equal(validateCategoryStructure({ id: 'c1', isFolder: false, parentId: '' }, () => null), null)
  assert.equal(validateCategoryStructure({ id: 'c1', isFolder: false, parentId: 0 }, () => null), null, '0 is "no parent"')
})

test('self-parent is the simplest cycle', () => {
  const e = validateCategoryStructure({ id: 'c1', isFolder: false, parentId: 'c1' }, finderOf(FOLDERS))
  assert.equal(e.code, 'CATEGORY_CYCLE')
  assert.ok(e.message.length > 0, 'a structured message rides the code')
})

test('a cycle through the ancestor chain is detected by the upward walk', () => {
  // c1 -> f2 -> f1 -> c1: the cycle is behind the direct parent, not the parent itself.
  const rows = [
    { id: 'c1', isFolder: false, deleted: false, parentId: 'f2' },
    { id: 'f2', isFolder: true, deleted: false, parentId: 'f1' },
    { id: 'f1', isFolder: true, deleted: false, parentId: 'c1' }
  ]
  const e = validateCategoryStructure({ id: 'c1', isFolder: false, parentId: 'f2' }, finderOf(rows))
  assert.equal(e.code, 'CATEGORY_CYCLE', 'the cycle is the more specific error (CLI move order)')
})

test('a parent id with no row at all is deliberately allowed through (buffered sync children)', () => {
  assert.equal(validateCategoryStructure({ id: 'c1', isFolder: false, parentId: 'ghost' }, finderOf(FOLDERS)), null)
  assert.equal(validateCategoryStructure({ id: 'c1', isFolder: false, parentId: 'ghost' }, null), null, 'no finder at all too')
})

test('a tombstoned parent row is refused (the dangling-reference bug this module exists to stop)', () => {
  const rows = [{ id: 'f1', isFolder: true, deleted: true, parentId: null }]
  const e = validateCategoryStructure({ id: 'c1', isFolder: false, parentId: 'f1' }, finderOf(rows))
  assert.equal(e.code, 'CATEGORY_NOT_FOUND')
})

test('a category may only nest inside a folder', () => {
  const rows = [{ id: 'c0', isFolder: false, deleted: false, parentId: null }]
  const e = validateCategoryStructure({ id: 'c1', isFolder: false, parentId: 'c0' }, finderOf(rows))
  assert.equal(e.code, 'CATEGORY_NOT_FOLDER')
})

test('folders are roots only: a nested folder is refused', () => {
  const e = validateCategoryStructure({ id: 'f3', isFolder: true, parentId: 'f1' }, finderOf(FOLDERS))
  assert.equal(e.code, 'CATEGORY_NESTED_FOLDER')
})

test('ids are compared string-wise so number/string shapes never false-positive', () => {
  // Row ids as numbers (app shape), parentId as string (JSON shape) — and vice versa.
  const rows = [{ id: 42, isFolder: true, deleted: false, parentId: null }]
  assert.equal(validateCategoryStructure({ id: 'c1', isFolder: false, parentId: 42 }, finderOf(rows)), null)
  const e = validateCategoryStructure({ id: 'c1', isFolder: false, parentId: 'c1' }, finderOf([{ id: 'c1', isFolder: true, deleted: false, parentId: null }]))
  assert.equal(e.code, 'CATEGORY_CYCLE', 'self-cycle via number/string id equality')
})

test('a deleted row deeper in the ancestor chain stops the cycle walk safely', () => {
  // The walk breaks on a deleted ancestor instead of looping forever on a malformed chain.
  const rows = [
    { id: 'a', isFolder: true, deleted: true, parentId: 'a' } // malformed: deleted self-parent
  ]
  const e = validateCategoryStructure({ id: 'c1', isFolder: false, parentId: 'a' }, finderOf(rows))
  assert.equal(e.code, 'CATEGORY_NOT_FOUND', 'the deleted direct parent is refused')
})
