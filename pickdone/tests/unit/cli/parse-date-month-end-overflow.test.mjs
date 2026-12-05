/**
 * W82 F2 — month-end overflow regression tests (P1 lib-date.cjs, P2 shared/parse-date.mjs).
 *
 * dayjs chained setters keep the CURRENT day-of-month: `.month(mo-1)` on the 29th-31st of a
 * month silently overflows into the NEXT month, so both date parsers used to
 *   - validate an explicit '2-30' against the WRONG month's daysInMonth (March has 31 → accepted),
 *   - construct '2-15' as March 15 (Jan 31 + month(1) → Feb 31 overflow → Mar 2/3...).
 *
 * The current date is injected, not mocked by monkey-patching: lib-date.parseDate takes an
 * optional `nowArg` (2027-01-31 — a month-end anchor), and parseMilestoneDateCore's injected
 * dayjs factory is wrapped so zero-argument calls resolve to the same anchor (the pure core
 * has no other clock surface). No test depends on today's real date.
 *
 * Run: node --test tests/unit/cli/parse-date-month-end-overflow.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const dayjs = require_('dayjs')
const buildParseDate = require_('../../../cli/lib-date.cjs')
const { parseMilestoneDateCore } = await import('../../../shared/parse-date.mjs')

const ANCHOR = '2027-01-31' // Jan 31: the overflow repro date (month setter keeps day=31)
const realCliError = class CliError extends Error { constructor (msg, code) { super(msg); this.code = code } }
const parseDate = (s, now) => buildParseDate({ CliError: realCliError, dayjs, nlDate: null }).parseDate(s, now)

/** A dayjs facade whose CLOCK (zero-arg calls) is pinned to the anchor; explicit-arg calls pass through */
function pinnedDayjs (anchor) {
  const pinned = dayjs(anchor)
  const fn = (...args) => args.length ? dayjs(...args) : pinned
  return fn
}

/* ---------- P1: cli/lib-date.cjs bare M-D validation ---------- */
test('parseDate rejects the impossible 2-30 even when today is the 31st (old code validated against March)', () => {
  assert.throws(() => parseDate('2-30', ANCHOR), /2-30 is not a valid month\/day/,
    'RED before the fix: Jan 31 + month(1) overflowed to March, whose 31 days accepted 2-30')
})

test('parseDate lands 2-15 in FEBRUARY, not March, when today is the 31st', () => {
  const ts = parseDate('2-15', ANCHOR)
  const d = dayjs(ts)
  assert.equal(d.month(), 1, 'month must be February (0-based 1)')
  assert.equal(d.date(), 15)
  assert.equal(d.year(), 2027, 'no year in the input → current year')
})

test('parseDate honors the target month length for a 31-day month from a 30-day-today', () => {
  // today 2027-04-30 (April, 30 days) → '1-31' (January, 31 days) must be VALID...
  const ts = parseDate('1-31', '2027-04-30')
  assert.equal(dayjs(ts).date(), 31)
  assert.equal(dayjs(ts).month(), 0)
  // ...and '4-31' must be REJECTED (April has 30 days — old code validated against May)
  assert.throws(() => parseDate('4-31', '2027-04-30'), /4-31 is not a valid month\/day/)
})

test('parseDate full Y-M-D path rejects 2-30 in a NON-leap year regardless of today', () => {
  assert.throws(() => parseDate('2027-02-30', '2027-01-31'), /2027-2 has only 28 days/,
    'RED before the fix: year(y).month(1) from Jan 31 overflowed to March (31 days) → accepted')
})

test('parseDate full Y-M-D path accepts the real leap-day 2028-02-29 (no over-rejection)', () => {
  const ts = parseDate('2028-02-29', '2027-01-31')
  assert.equal(dayjs(ts).format('YYYY-MM-DD'), '2028-02-29')
})

test('parseDate rejects 2027-02-29 (non-leap) — validation, not carry-over', () => {
  assert.throws(() => parseDate('2027-02-29', '2027-01-31'), /has only 28 days/)
})

test('parseDate without the injected now keeps working (callers pass a single argument)', () => {
  const ts = parseDate('2027-02-15')
  assert.equal(dayjs(ts).format('YYYY-MM-DD'), '2027-02-15')
})

/* ---------- P2: shared/parse-date.mjs (renderer milestones + CLI milestone add share this core) ---------- */
test('parseMilestoneDateCore returns null for 2-30 when the clock is pinned to the 31st', () => {
  assert.equal(parseMilestoneDateCore('2-30', pinnedDayjs(ANCHOR)), null,
    'RED before the fix: the March overflow accepted 2-30 as a milestone date')
})

test('parseMilestoneDateCore lands 2-15 in February (dayjs-facade clock pinned to the 31st)', () => {
  const ts = parseMilestoneDateCore('2-15', pinnedDayjs(ANCHOR))
  assert.ok(ts, 'must resolve, not null')
  const d = dayjs(ts)
  assert.equal(d.month(), 1)
  assert.equal(d.date(), 15)
})

test('parseMilestoneDateCore rejects 4-31 but accepts 4-30 from an April-30-today clock', () => {
  const clock = pinnedDayjs('2027-04-30')
  assert.equal(parseMilestoneDateCore('4-31', clock), null)
  const ts = parseMilestoneDateCore('4-30', clock)
  assert.ok(ts, '4-30 in a 30-day month is legal')
  assert.equal(dayjs(ts).month(), 3)
})
