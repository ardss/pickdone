/** W95 FC — filterUpsertMany must classify guard refusals by introspecting
 *  filters.js exports.lastFilterGuardError (the W42-F2 lastCategoryGuardError rule), not by
 *  hand-mirroring db-filter-ops' refusal predicates. The hand copy only knew the two refusal
 *  shapes that existed at W41-F2/W51-F2; a third refusal shape added inside the filter guard
 *  would silently fold into an identical-content no-op ack (permanent two-end divergence).
 *  Behavior for the existing two shapes stays byte-identical (same reason strings), and the
 *  identical-content no-op suppression still carries no rejection.
 * Run: node --test tests/unit/main/filter-upsert-many-guard-introspection.test.mjs */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'module'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const require_ = createRequire(import.meta.url)
const Database = require_(path.join(ROOT, 'vendor/better-sqlite3-multiple-ciphers'))
const filterOps = require_(path.join(ROOT, 'src/main/db/filters.js'))
const makeBulkOps = require_(path.join(ROOT, 'src/main/db/bulk-ops.js'))

const tmpDb = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w95-fum-guard-'))
  const db = new Database(path.join(dir, 'todos.db'))
  db.exec(`CREATE TABLE filters (id TEXT PRIMARY KEY, name TEXT, conds TEXT, sort INTEGER,
    createdAt INTEGER, updatedAt INTEGER, deleted INTEGER DEFAULT 0, deletedAt INTEGER DEFAULT 0)`)
  return { db, dir }
}

const makeWrapper = (db, filterUpsert) => makeBulkOps(() => db, () => ({ filterUpsert })).filterUpsertMany

const rejectedOf = r => (Object.getOwnPropertyDescriptor(r, 'rejected') || { value: [] }).value

test('shape 1 unchanged: no-id blank-name INSERT is a structured FILTER_BLANK_NAME rejection', () => {
  const { db, dir } = tmpDb()
  try {
    const r = makeWrapper(db, (...a) => filterOps.filterUpsert(db, ...a))([{ name: '   ' }])
    assert.deepEqual(r, [], 'the refused row must not be accepted')
    const rej = rejectedOf(r)
    assert.equal(rej.length, 1)
    assert.equal(rej[0].reason, 'FILTER_BLANK_NAME: a new filter row refuses a blank/whitespace-only name')
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }) }
})

test('shape 2 unchanged: explicit-id INSERT fallback (absent row, blank name) is a rejection', () => {
  const { db, dir } = tmpDb()
  try {
    const r = makeWrapper(db, (...a) => filterOps.filterUpsert(db, ...a))([{ id: 'absent_1', name: '' }])
    const rej = rejectedOf(r)
    assert.equal(rej.length, 1)
    assert.equal(rej[0].id, 'absent_1')
    assert.equal(rej[0].reason, 'FILTER_BLANK_NAME: an absent filter row refuses a blank/whitespace-only name (explicit-id INSERT fallback)')
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }) }
})

test('identical-content no-op suppression on an EXISTING row with a blank-name echo carries NO rejection', () => {
  const { db, dir } = tmpDb()
  try {
    const up = makeWrapper(db, (...a) => filterOps.filterUpsert(db, ...a))
    assert.ok(up([{ id: 'f_exist', name: 'Real', conds: {}, sort: 0 }]).includes('f_exist'))
    const r = up([{ id: 'f_exist', name: '   ', conds: {}, sort: 0 }]) // blank echo of identical content: guard keeps cur.name, content identical -> suppression
    assert.deepEqual(r, [], 'suppressed, not accepted')
    assert.deepEqual(rejectedOf(r), [], 'the UPDATE path never refuses blank names — suppression must not fold into a rejection')
    assert.equal(filterOps.lastFilterGuardError, null)
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }) }
})

test('a THIRD refusal shape introduced by the filter guard is classified, not silently acked', () => {
  const { db, dir } = tmpDb()
  try {
    // Simulate a future guard refusal inside db-filter-ops: the op returns the house `false`
    // and leaves its structured refusal on the module exports — exactly the surface the guard
    // already uses for both existing shapes.
    const fakeUpsert = f => {
      filterOps.lastFilterGuardError = { code: 'FILTER_FUTURE_SHAPE', message: 'FILTER_FUTURE_SHAPE: hypothetical third refusal' }
      return false
    }
    const r = makeWrapper(db, fakeUpsert)([{ id: 'f_x', name: 'ok' }])
    assert.deepEqual(r, [], 'the refused row must not be accepted')
    const rej = rejectedOf(r)
    assert.equal(rej.length, 1, 'red before the fix: the hand-mirrored predicates ignored any shape they did not know')
    assert.equal(rej[0].reason, 'FILTER_FUTURE_SHAPE: hypothetical third refusal')
    assert.equal(rej[0].id, 'f_x')
  } finally { filterOps.lastFilterGuardError = null; db.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }) }
})
