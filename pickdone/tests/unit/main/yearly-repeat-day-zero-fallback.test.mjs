/* The yearly repeat branch clamps the lower bound of repeatYearMonthDay.
 * A dirty synced blob carrying repeatYearMonthDay=0 falls back to day 1 — the year's
 * occurrence is never silently skipped. A normal yearly day still clamps to the month length
 * (upper bound), mirroring the month branch's `Math.min(Math.max(md, 1), dim)` guard.
 *
 * Run: node --test tests/unit/main/yearly-repeat-day-zero-fallback.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const dayjs = require_('dayjs')
const { expandRepeatDates } = require_('../../../shared/repeat-core.mjs')

test('repeatYearMonthDay=0 falls back to day 1 instead of silently skipping the year', () => {
  const out = expandRepeatDates(
    '2026-02-10T09:00:00',
    { repeatType: 'year', repeatInterval: 1, repeatYearCount: 2, repeatYearType: 'gregorian', repeatYearMonth: 3, repeatYearMonthDay: 0 },
    [],
    { dayjs },
  )
  assert.equal(out.length, 2, 'pre-fix: day 0 made an invalid date and BOTH years were skipped')
  assert.equal(out[0].format('YYYY-MM-DD'), '2026-03-01')
  assert.equal(out[1].format('YYYY-MM-DD'), '2027-03-01')
})

test('a normal yearly day clamps to the month length (upper bound)', () => {
  const out = expandRepeatDates(
    '2026-02-10T09:00:00',
    { repeatType: 'year', repeatInterval: 1, repeatYearCount: 1, repeatYearType: 'gregorian', repeatYearMonth: 2, repeatYearMonthDay: 29 },
    [],
    { dayjs },
  )
  assert.equal(out.length, 1, 'Feb-29 in 2026 (non-leap) clamps to Feb-28 rather than vanishing')
  assert.equal(out[0].format('YYYY-MM-DD'), '2026-02-28')
})
