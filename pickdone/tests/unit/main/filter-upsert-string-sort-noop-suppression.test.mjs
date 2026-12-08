/** filterUpsert no-op suppression with a string-sort caller: the suppression must normalize
 *  sort once at entry and use that number in BOTH the compare and the write — a string-sort
 *  caller ("5") equals the numeric 5 it has itself written, so an identical re-save is a
 *  no-op (no LWW re-age, no phantom oplog delta) while a REAL sort change still writes the
 *  new numeric sort. The INSERT paths persist the normalized numeric sort too.
 *
 *  Run: node --test tests/unit/main/filter-upsert-string-sort-noop-suppression.test.mjs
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'filter-sort-'))
  const db = new Database(path.join(dir, 't.db'))
  db.exec(dbSchema)
  return db
}

const payload = sort => ({ name: 'today', conds: { priority: 1 }, sort })

test('string-sort caller: identical re-save is suppressed as a no-op (no re-stamp, no phantom delta)', () => {
  const db = makeDb()
  // Caller passes sort as a numeric STRING (e.g. IPC / legacy renderer echo).
  const id = filters.filterUpsert(db, payload('5'))
  const afterInsert = db.prepare('SELECT * FROM filters WHERE id = ?').get(id)
  assert.equal(Number(afterInsert.sort), 5, 'string sort persists as numeric 5')

  const r = filters.filterUpsert(db, { ...payload('5'), id, updatedAt: afterInsert.updatedAt })
  assert.equal(r, false, 'red before the fix: identical re-save must be suppressed, not re-stamped')
  const afterResave = db.prepare('SELECT * FROM filters WHERE id = ?').get(id)
  assert.equal(Number(afterResave.updatedAt), Number(afterInsert.updatedAt), 'LWW stamp must not be re-aged by a no-op re-save')
})

test('string-sort caller: a REAL sort change still writes the new numeric sort', () => {
  const db = makeDb()
  const id = filters.filterUpsert(db, payload('5'))
  const r = filters.filterUpsert(db, { ...payload(9), id })
  assert.notEqual(r, false, 'a genuine change writes')
  assert.equal(Number(db.prepare('SELECT sort FROM filters WHERE id = ?').get(id).sort), 9)
})

test('absent-row INSERT fallback also persists the normalized numeric sort', () => {
  const db = makeDb()
  filters.filterUpsert(db, { ...payload('7'), id: 424242 })
  const row = db.prepare('SELECT * FROM filters WHERE id = ?').get(424242)
  assert.equal(Number(row.sort), 7)
})

test('no-id INSERT path persists the normalized numeric sort', () => {
  const db = makeDb()
  const id = filters.filterUpsert(db, payload('3'))
  assert.equal(Number(db.prepare('SELECT sort FROM filters WHERE id = ?').get(id).sort), 3)
})
