/**
 * Month-end anchor regression for the shared NL date core (shared/nl-date-core.mjs).
 *
 * dayjs chained setters keep the CURRENT day-of-month: from a base on the 29th-31st,
 * `.year(yy).month(mm-1)` silently overflows into the NEXT month. The three calendar-date
 * branches (full YYYY-MM-DD / 今年M月D日 / standalone M月D日) used to validate and build
 * against the wrong month — e.g. with today = 2027-01-31, '2月15日' landed on Mar 15 and
 * '2月30日' validated against March's 31 days and was accepted. cli/lib-date.cjs got the
 * `.date(1)` anchor fix in W82; this shared core (CLI NL fallback + renderer nlDate.js)
 * was missed. The base is injected (2027-01-31), so no test depends on today's real date.
 *
 * Run: node --test tests/unit/shared/nl-date-core-month-end-anchor.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const dayjs = require_('dayjs')
const { parseDateCore } = await import('../../../shared/nl-date-core.mjs')

const BASE = dayjs('2027-01-31') // the overflow repro anchor: month setter keeps day=31
const fmt = d => d.format('YYYY-MM-DD')

/* ---------- full numeric date YYYY-MM-DD ---------- */
test('full date 2027-02-15 from a Jan-31 base lands in February (was carried to Mar 15)', () => {
  const r = parseDateCore('2027-02-15', BASE)
  assert.ok(r.date, 'must resolve')
  assert.equal(fmt(r.date), '2027-02-15')
})

test('full date 2027-02-30 from a Jan-31 base is rejected (was validated against March)', () => {
  const r = parseDateCore('2027-02-30', BASE)
  assert.equal(r.date, null, 'Feb 30 must not silently carry into March')
  assert.equal(r.restText, '2027-02-30', 'reject leaves the text unconsumed')
})

test('full date keeps accepting a real month-end from a month-end base (no over-rejection)', () => {
  assert.equal(fmt(parseDateCore('2027-01-31', BASE).date), '2027-01-31')
  assert.equal(fmt(parseDateCore('2027-03-31', BASE).date), '2027-03-31')
  assert.equal(fmt(parseDateCore('2028-02-29', BASE).date), '2028-02-29', 'leap day stays valid')
  assert.equal(parseDateCore('2027-13-01', BASE).date, null, 'month 13 still rejected')
})

/* ---------- 今年M月D日 (year-prefixed) ---------- */
test('今年2月15日 from a Jan-31 base lands on 2027-02-15 (was carried to Mar 15)', () => {
  const r = parseDateCore('今年2月15日', BASE)
  assert.ok(r.date, 'must resolve')
  assert.equal(fmt(r.date), '2027-02-15')
})

test('今年2月30日 from a Jan-31 base is rejected (was validated against March)', () => {
  assert.equal(parseDateCore('今年2月30日', BASE).date, null)
})

/* ---------- standalone M月D日 ---------- */
test('2月15日 from a Jan-31 base lands on 2027-02-15 (was carried to Mar 15)', () => {
  const r = parseDateCore('2月15日', BASE)
  assert.ok(r.date, 'must resolve')
  assert.equal(fmt(r.date), '2027-02-15')
})

test('2月30日 from a Jan-31 base is rejected (validated against March AND built as Mar 30)', () => {
  assert.equal(parseDateCore('2月30日', BASE).date, null)
})

test('standalone M月D日 keeps accepting a legal month-end from a month-end base', () => {
  // today Jan 31 → '3月31日' is legal (31-day March) and must not be over-rejected
  assert.equal(fmt(parseDateCore('3月31日', BASE).date), '2027-03-31')
})
