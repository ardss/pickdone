/** Regression: planRemoveIds and tomatoRemoveByIds built their fallback tombstone stamps as
 *  { deletedAt: positiveMs(...) ?? now, updatedAt: positiveMs(...) ?? null } — a NULL
 *  updatedAt tombstone age, which hydrates as 0 (epoch) and reads epoch-oldest under LWW
 *  replay, so a freshly deleted row could lose last-writer-wins against genuinely older
 *  peer stamps. filterDelete (filters.js) already defaults updatedAt to the RESOLVED
 *  deletedAt; both remove paths are aligned here (explicit stamps still pass VERBATIM —
 *  D20-B12 doctrine untouched).
 * Run: node --test tests/unit/main/remove-fallback-updated-at-defaults-to-deleted-at.test.mjs */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const Database = require_('../../../vendor/better-sqlite3-multiple-ciphers')
const { SCHEMA: dbSchema } = require_('../../../src/main/db-schema.js')
const tomatoOps = require_('../../../src/main/db/tomato-ops.js')
const plans = require_('../../../src/main/db/plans.js')

function makeDb () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remove-updatedat-'))
  const db = new Database(path.join(dir, 't.db'))
  db.exec(dbSchema)
  return db
}

const cases = [
  {
    name: 'planRemoveIds',
    fn: (db, ids, opts) => plans.planRemoveIds(db, ids, opts),
    seed: (db, id) => db.prepare('INSERT INTO plan_chips (id, taskId, day, mm) VALUES (?, ?, ?, ?)').run(id, 'task-' + id, '2026-11-28', '09:00'),
    table: 'plan_chips',
    key: 'id',
  },
  {
    name: 'tomatoRemoveByIds',
    fn: (db, ids, opts) => tomatoOps.tomatoRemoveByIds(db, ids, opts),
    seed: (db, id) => db.prepare('INSERT INTO tomato_records (tomatoId, endTime, dateKey) VALUES (?, ?, ?)').run(id, 1000, '2026-11-28'),
    table: 'tomato_records',
    key: 'tomatoId',
  },
]

for (const c of cases) {
  test(c.name + ': fallback tombstone without opts.updatedAt stamps updatedAt = resolved deletedAt (never NULL)', () => {
    const db = makeDb()
    const before = Date.now() - 1
    c.seed(db, 'a1')
    const removed = c.fn(db, ['a1'])
    assert.deepEqual(removed, ['a1'])
    const row = db.prepare(`SELECT deletedAt, updatedAt FROM ${c.table} WHERE ${c.key} = ?`).get('a1')
    assert.ok(row.updatedAt != null, 'updatedAt must not be NULL (NULL hydrated as epoch 0 broke LWW)')
    assert.ok(row.updatedAt >= before, 'updatedAt is a real local now, not an epoch artifact')
    assert.equal(row.updatedAt, row.deletedAt, 'updatedAt defaults to the RESOLVED deletedAt (filters.js parity)')
  })

  test(c.name + ': junk opts.updatedAt falls back to the resolved deletedAt, not NULL', () => {
    const db = makeDb()
    c.seed(db, 'a2')
    c.fn(db, ['a2'], { deletedAt: 1234567890, updatedAt: '0' })
    const row = db.prepare(`SELECT deletedAt, updatedAt FROM ${c.table} WHERE ${c.key} = ?`).get('a2')
    assert.equal(row.deletedAt, 1234567890, 'valid explicit deletedAt is honored verbatim')
    assert.equal(row.updatedAt, 1234567890, 'junk updatedAt defaults to the resolved deletedAt')
  })

  test(c.name + ': explicit valid updatedAt still passes VERBATIM (D20-B12 doctrine intact)', () => {
    const db = makeDb()
    c.seed(db, 'a3')
    c.fn(db, ['a3'], { deletedAt: 1000, updatedAt: 2000 })
    const row = db.prepare(`SELECT deletedAt, updatedAt FROM ${c.table} WHERE ${c.key} = ?`).get('a3')
    assert.equal(row.deletedAt, 1000)
    assert.equal(row.updatedAt, 2000, 'explicit sync stamps are taken verbatim — never rewritten')
  })

  test(c.name + ': object tombstone stamps (sync apply shape) still pass verbatim', () => {
    const db = makeDb()
    c.seed(db, 'a4')
    const item = { [c.key]: 'a4', deletedAt: 3000, updatedAt: 4000 }
    c.fn(db, [item], { deletedAt: '0', updatedAt: '0' })
    const row = db.prepare(`SELECT deletedAt, updatedAt FROM ${c.table} WHERE ${c.key} = ?`).get('a4')
    assert.equal(row.deletedAt, 3000)
    assert.equal(row.updatedAt, 4000, 'per-item stamps win over opts fallback')
  })
}
