/** Regression: the three row-granular remove paths (tomato ledger, plan chips, work episodes)
 *  resolved their fallback stamps with `opts.deletedAt || now` — the sync channel's STRING "0"
 *  is truthy, passed through verbatim, and tombstone.js's positiveMs("0") then reduced it to
 *  null, so deletedAt AND updatedAt both bound NULL into the v5 migration's
 *  `deletedAt INTEGER NOT NULL` column: SQLITE_CONSTRAINT and the whole delete transaction
 *  rolled back. Parity with filterDelete (see filter-delete-tombstone-stamps.test.mjs): a
 *  tombstone stamp is a POSITIVE epoch-ms or it is absent — junk opts fall back to local now.
 *
 *  Run: node --test tests/unit/main/remove-ids-junk-stamp-tombstone.test.mjs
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
const tomatoOps = require_('../../../src/main/db/tomato-ops.js')
const plans = require_('../../../src/main/db/plans.js')
const episodes = require_('../../../src/main/db/episodes.cjs')

function makeDb () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remove-ids-junk-'))
  const db = new Database(path.join(dir, 't.db'))
  db.exec(dbSchema)
  return db
}

const seeders = {
  tomato: (db, id) => db.prepare(
    'INSERT INTO tomato_records (tomatoId, endTime, dateKey) VALUES (?, ?, ?)'
  ).run(id, 1000, '2026-11-25'),
  plan: (db, id) => db.prepare(
    'INSERT INTO plan_chips (id, taskId, day, mm) VALUES (?, ?, ?, ?)'
  ).run(id, 'task-' + id, '2026-11-25', '09:00'),
  episode: (db, id) => db.prepare(
    'INSERT INTO work_episodes (id, taskId) VALUES (?, ?)'
  ).run(id, 'task-' + id)
}

const cases = [
  { name: 'tomatoRemoveByIds', fn: tomatoOps.tomatoRemoveByIds, seed: seeders.tomato, table: 'tomato_records', key: 'tomatoId' },
  { name: 'planRemoveIds', fn: plans.planRemoveIds, seed: seeders.plan, table: 'plan_chips', key: 'id' },
  { name: 'episodeRemoveIds', fn: episodes.episodeRemoveIds, seed: seeders.episode, table: 'work_episodes', key: 'id' }
]

for (const c of cases) {
  test(c.name + ': junk stamps from the sync channel (string "0") fall back to a positive local tombstone, no rollback', () => {
    const db = makeDb()
    const before = Date.now() - 1
    c.seed(db, 'j1')
    c.seed(db, 'j2')
    // Mixed input shape: one plain id (uses the opts fallback), one object stamp whose
    // deletedAt/updatedAt are both the junk string "0" (the historical poison payload).
    const removed = c.fn(db, ['j1', { [c.key]: 'j2', deletedAt: '0', updatedAt: '0' }], { deletedAt: '0', updatedAt: '0' })
    assert.deepEqual(removed.sort(), ['j1', 'j2'])
    for (const id of ['j1', 'j2']) {
      const row = db.prepare('SELECT deleted, deletedAt, updatedAt FROM ' + c.table + ' WHERE ' + c.key + ' = ?').get(id)
      assert.equal(row.deleted, 1)
      assert.ok(Number(row.deletedAt) >= before, c.name + ' junk deletedAt falls back to local now (' + id + ')')
      assert.ok(Number(row.updatedAt) >= before, c.name + ' junk updatedAt never NULL/' + id)
    }
  })

  test(c.name + ': valid peer stamps are preserved (sync winner wins)', () => {
    const db = makeDb()
    c.seed(db, 'v1')
    const removed = c.fn(db, ['v1'], { deletedAt: 5000, updatedAt: 7000 })
    assert.deepEqual(removed, ['v1'])
    const row = db.prepare('SELECT deletedAt, updatedAt FROM ' + c.table + ' WHERE ' + c.key + ' = ?').get('v1')
    assert.equal(Number(row.deletedAt), 5000)
    assert.equal(Number(row.updatedAt), 7000)
  })

  test(c.name + ': no opts at all stamps local now (legacy local-delete path unchanged)', () => {
    const db = makeDb()
    c.seed(db, 'l1')
    const before = Date.now() - 1
    assert.deepEqual(c.fn(db, ['l1']), ['l1'])
    const row = db.prepare('SELECT deletedAt FROM ' + c.table + ' WHERE ' + c.key + ' = ?').get('l1')
    assert.ok(Number(row.deletedAt) >= before)
  })
}
