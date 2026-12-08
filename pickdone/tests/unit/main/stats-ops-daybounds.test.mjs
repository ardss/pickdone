/*
 * Unit tests for src/main/db/stats-ops.js — the day-bounds conversion and the per-day stats
 * aggregations. Pins: the YYYYMMDD/epoch-ms/12-digit-band date conversion disambiguation, the
 * refusal of non-date band values and of non-existent calendar dates (silently wrong stats are
 * worse than a loud error), the NaN BETWEEN refusal, the DST-safe day-end bound, the null-bound
 * sentinels, the planned-day bucketing that includes pure-todoTime rows and completion-day
 * bucketing in machine-local days. The db handle is a fake capturing bound params.
 * Run: node --test tests/unit/main/stats-ops-daybounds.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const statsOps = require('../../../src/main/db/stats-ops.js')

test('_dayBounds converts YYYYMMDD integers to a local-day millisecond range ending at day end', () => {
  const [f, t] = statsOps._dayBounds({ from: 20260301, to: 20260302 })
  assert.equal(f, new Date(2026, 2, 1).getTime(), 'from = local midnight')
  assert.equal(t, new Date(2026, 2, 3).getTime() - 1, 'to = the NEXT local midnight minus 1ms (23:59:59.999)')
})

test('epoch-ms bounds: from passes through verbatim; to normalizes to the end of its own day', () => {
  const ms = Date.now()
  const [f, t] = statsOps._dayBounds({ from: ms, to: ms + 5000 })
  assert.equal(f, ms, 'from is returned untouched')
  const d = new Date(ms + 5000)
  const dayEnd = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999).getTime()
  assert.equal(t, dayEnd, 'the upper bound is always day-end, even for an epoch-ms caller (to-day inclusive)')
})

test('a 12-digit YYYYMMDDHHmm calendar stamp in the epoch-ms band is treated as a DATE', () => {
  // 202611140930 ≈ 2.03e11 sits in the 1e11 band but is a calendar stamp: the old ms shortcut
  // bounded it to 1973 and produced silently empty stats.
  const [f] = statsOps._dayBounds({ from: 202611140930, to: 20261115 })
  assert.equal(f, new Date(2026, 10, 14).getTime())
  // A genuinely non-date-shaped band value keeps the ms shortcut as FROM (1973-1976 epoch-ms
  // stamps are unaffected); as TO it still normalizes to the end of the day it falls in.
  const ms = 150000000000
  assert.deepEqual(statsOps._dayBounds({ from: ms, to: ms }), [ms, 150047999999])
})

test('values that slice to impossible calendar shapes are a loud usage error, never a silent empty range', () => {
  assert.throws(() => statsOps._dayBounds({ from: 1758000000, to: 1758000001 }), /not a parseable date/,
    'F2/H2: a 9-11 digit unix-seconds value slices to month 00 -> refuse')
  assert.throws(() => statsOps._dayBounds({ from: 20260231, to: 20260301 }), /does not exist/,
    'W8: 20260231 rolls over to March 3 via new Date() -> refuse')
  assert.throws(() => statsOps._dayBounds({ from: 20261301, to: 20261310 }), /not a parseable date/)
})

test('unparseable bounds are a usage error before any SQL runs (SQL BETWEEN NaN binds NULL)', () => {
  assert.throws(() => statsOps._dayBounds({ from: 'garbage', to: 20260301 }), /garbage is not a parseable date/)
  assert.throws(() => statsOps._dayBounds({ from: 20260301, to: 'garbage' }), /garbage is not a parseable date/)
})

test('null bounds stay null (the callers substitute open-ended sentinels)', () => {
  const [f, t] = statsOps._dayBounds({})
  assert.equal(f, null)
  assert.equal(t, null)
  const [f2] = statsOps._dayBounds({ from: 20260301 })
  assert.equal(f2, new Date(2026, 2, 1).getTime())
})

/** Fake db: routes prepare(sql) by table/shape and captures the bound params per query. */
function fakeDb ({ plannedRows = [], doneRows = [], tomatoRows = [] } = {}) {
  const calls = []
  return {
    calls,
    prepare (sql) {
      return {
        all (...args) {
          calls.push({ sql, args })
          if (sql.includes('scheduledDay dsRaw')) return plannedRows
          if (sql.includes('COALESCE(NULLIF(completedAt,0)')) return doneRows
          if (sql.includes('tomato_records')) return tomatoRows
          throw new Error('unexpected sql ' + sql.slice(0, 40))
        }
      }
    }
  }
}

test('statsByDay buckets planned days, folding pure-todoTime rows into their local day', () => {
  const day1 = new Date(2026, 2, 1).getTime()
  const day2 = new Date(2026, 2, 2).getTime()
  const db = fakeDb({ plannedRows: [
    { dsRaw: day1, scheduledAt: 0, done: 2, total: 5 },
    { dsRaw: day2, scheduledAt: 0, done: 0, total: 1 },
    { dsRaw: 0, scheduledAt: day1 + 3600000 * 10, done: 1, total: 1 }, // no scheduledDay: bucket by scheduledAt's local day
    { dsRaw: 0, scheduledAt: 0, done: 1, total: 1 } // nothing at all: skipped
  ] })
  const res = statsOps.statsByDay(db, { from: 20260301, to: 20260302 })
  assert.deepEqual(res.rows, [
    { ds: day1, done: 3, total: 6 },
    { ds: day2, done: 0, total: 1 }
  ])
  const planned = db.calls[0]
  assert.equal(planned.args[0], day1, 'the planned query binds concrete ms bounds, never NULL')
  assert.equal(planned.args[1], new Date(2026, 2, 3).getTime() - 1)
})

test('statsByDay completion side buckets by machine-local completion day with ms precision', () => {
  const doneAt = new Date(2026, 2, 2, 15, 0, 0, 500).getTime() // sub-second precision must survive (W57 F2)
  const db = fakeDb({ doneRows: [
    { doneS: doneAt / 1000.0, n: 3 },
    { doneS: new Date(2026, 2, 2, 20).getTime() / 1000.0, n: 1 }
  ] })
  const res = statsOps.statsByDay(db, { from: 20260301, to: 20260302 })
  assert.deepEqual(res.doneByCompletionDay, [{ ds: 20260302, n: 4 }], 'both completions land on the same local day key')
  assert.equal(db.calls[1].args[1], new Date(2026, 2, 3).getTime() - 1, 'the completion query shares the planned side bounds (W35)')
})

test('statsByDay with open bounds binds the 0 / 8.64e15 sentinels', () => {
  const db = fakeDb({})
  statsOps.statsByDay(db, {})
  const [planned, done] = db.calls
  assert.equal(planned.args[0], 0)
  assert.equal(planned.args[1], 8640000000000000)
  assert.equal(done.args[0], 0)
  assert.equal(done.args[1], 8640000000000000)
})

test('tomatoByDay aggregates the row table by dateKey with succeed-only semantics and string sentinels', () => {
  const db = fakeDb({ tomatoRows: [{ ds: '2026-03-01', focus: 75 }, { ds: '2026-03-02', focus: null }] })
  const res = statsOps.tomatoByDay(db, { from: 20260301, to: 20260302 })
  assert.deepEqual(res, [{ ds: '2026-03-01', focus: 75 }, { ds: '2026-03-02', focus: 0 }])
  assert.deepEqual(db.calls[0].args, ['2026-03-01', '2026-03-02'], 'dateKey BETWEEN binds YYYY-MM-DD strings')
  const db2 = fakeDb({})
  statsOps.tomatoByDay(db2, {})
  assert.deepEqual(db2.calls[0].args, ['0000-00-00', '9999-99-99'], 'open bounds substitute the sort-safe string sentinels')
})
