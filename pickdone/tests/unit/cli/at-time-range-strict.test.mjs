/* W85-F2: the CLI --at validators accepted out-of-range clock times ('24:30', '99:70') because the
 * pattern only checked digit counts. dayjs hour()/minute() setters then OVERFLOWED (hour(24) rolls
 * into the next day), so a backfill meant for one day silently landed ±days away with a matching
 * wrong dateKey. Both write paths (backfillRecord, recordFix) now use the strict 00:00-23:59 form
 * (lib-tomato.cjs precedent) and reject out-of-range values as USAGE.
 * Run: node --test tests/unit/cli/at-time-range-strict.test.mjs */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import { isolatedTmpDir } from '../../lib/tmp-dir.mjs'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-cli-atrange-')
const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
const lib = require_('../../../cli/lib.js')

db.init(process.env.TODO_DB_DIR)

test('backfill: out-of-range --at (24:30 / 99:70) is a USAGE error, no row written', () => {
  const before = lib.tomatoRecords().length
  for (const bad of ['24:30', '99:70', '24:00', '12:60']) {
    assert.throws(
      () => lib.backfillRecord({ date: '2026-11-20', at: bad, minutes: 25 }),
      e => e.code === 'USAGE',
      'expected USAGE for --at ' + bad
    )
  }
  assert.equal(lib.tomatoRecords().length, before, 'no ledger row was written')
})

test('backfill: in-range --at still works (single-digit hour and 23:59)', () => {
  const r1 = lib.backfillRecord({ date: '2026-11-20', at: '9:05', minutes: 25 })
  assert.equal(r1.dateKey, '2026-11-20')
  const r2 = lib.backfillRecord({ date: '2026-11-20', at: '23:59', minutes: 25 })
  assert.equal(r2.dateKey, '2026-11-20')
})

test('recordFix: out-of-range --at is a USAGE error, record not repositioned', () => {
  const rec = lib.backfillRecord({ date: '2026-11-20', at: '10:00', minutes: 25 })
  assert.throws(
    () => lib.recordFix(rec.tomatoId, { date: '2026-11-20', at: '24:30' }),
    e => e.code === 'USAGE'
  )
  // the record kept its original placement (not overflowed to 2026-11-21)
  const after = lib.tomatoRecords().find(r => r.tomatoId === rec.tomatoId)
  assert.equal(after.dateKey, '2026-11-20')
})
