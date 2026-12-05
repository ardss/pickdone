/** Regression: filterDelete used to persist the raw opts.deletedAt into the integer tombstone
 *  column — the string '0', negative or garbage values landed verbatim (truthy in the
 *  `|| now` guard) and the row then read as epoch-old, losing LWW against every peer live
 *  row. Deletes must go through the one tombstone rule in src/main/tombstone.js: a stamp is
 *  a POSITIVE epoch-ms or it is absent (then local now wins), same as plan chips and the
 *  tomato ledger.
 *
 *  Run: node --test tests/unit/main/filter-delete-tombstone-stamps.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const Database = require_('../../../vendor/better-sqlite3-multiple-ciphers')
const { SCHEMA: dbSchema } = require_('../../../src/main/db-schema.js')
const filters = require_('../../../src/main/db/filters.js')

function makeDb () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'filter-del-'))
  const db = new Database(path.join(dir, 't.db'))
  db.exec(dbSchema)
  return db
}

function seedFilter (db, id) {
  db.prepare('INSERT INTO filters (id, name, conds, sort, createdAt, updatedAt) VALUES (?, ?, ?, 0, ?, ?)')
    .run(id, 'smart list', '{}', 1000, 1000)
}

test('filterDelete: a valid numeric deletedAt stamp is preserved (peer stamp wins)', () => {
  const db = makeDb()
  seedFilter(db, 1)
  assert.equal(filters.filterDelete(db, 1, { deletedAt: 5000, updatedAt: 7000 }), true)
  const row = db.prepare('SELECT * FROM filters WHERE id = ?').get(1)
  assert.equal(row.deleted, 1)
  assert.equal(row.deletedAt, 5000)
  assert.equal(row.updatedAt, 7000)
})

test('filterDelete: junk stamps (string "0", negative, garbage) never reach the tombstone column', () => {
  const before = Date.now() - 1
  for (const [i, junk] of ['0', 0, -5, '-5', 'garbage'].entries()) {
    const db = makeDb()
    const id = 10 + i
    seedFilter(db, id)
    filters.filterDelete(db, id, { deletedAt: junk, updatedAt: junk })
    const row = db.prepare('SELECT * FROM filters WHERE id = ?').get(id)
    assert.equal(row.deleted, 1)
    assert.ok(Number(row.deletedAt) >= before, 'junk deletedAt ' + JSON.stringify(junk) + ' falls back to a fresh local stamp')
    assert.ok(Number(row.updatedAt) >= before, 'junk updatedAt falls back too')
  }
})

test('filterDelete: a numeric-string stamp is still a stamp', () => {
  const db = makeDb()
  seedFilter(db, 20)
  filters.filterDelete(db, 20, { deletedAt: '9000' })
  const row = db.prepare('SELECT * FROM filters WHERE id = ?').get(20)
  assert.equal(Number(row.deletedAt), 9000)
  assert.equal(Number(row.updatedAt), 9000, 'age follows the deletion when no updatedAt')
})

test('filterDelete: no opts at all stamps now (legacy local-delete path unchanged)', () => {
  const db = makeDb()
  seedFilter(db, 30)
  const before = Date.now() - 1
  assert.equal(filters.filterDelete(db, 30), true)
  const row = db.prepare('SELECT * FROM filters WHERE id = ?').get(30)
  assert.ok(Number(row.deletedAt) >= before)
  assert.equal(row.updatedAt, row.deletedAt)
})
