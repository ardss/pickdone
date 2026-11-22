/**
 * Domain: renderer date-parsing utilities — nlDate.parseNaturalDate and
 * milestones.parseMilestoneDate.
 *
 * Merged from the former `d7-utils-fixes.test.mjs` (milestones + nlDate halves) and
 * `w29-nldate-explicit-year.test.mjs` (w29 P3: explicit-year roll-forward bug).
 *
 * Contracts locked here:
 *  - bare 'M-D' milestone input resolves to the CURRENT year (V8's fallback Date parse turns
 *    '9-22' into 2001-09-22 and used to short-circuit the year-completion branch);
 *  - an out-of-range time (3:99pm) gives up wholesale — no date chip while the raw text
 *    stays in the body;
 *  - an explicit year (YYYY-MM-DD numeric or "Mon D YYYY") is NEVER rolled forward even when
 *    the combined datetime is in the past; implicit dates keep a single corrective roll.
 * Run: node --test tests/unit/utils/date-parsing.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { parseNaturalDate } = await import('../../../renderer/js/utils/nlDate.js')
const { parseMilestoneDate } = await import('../../../renderer/js/utils/milestones.js')
const { dayjs } = await import('../../../renderer/js/utils/core.js')

// base = 2026-03-10 10:00 local — "3pm" alone would be future, "9am" past
const base = dayjs('2026-03-10 10:00:00')

// ---------------------------- milestones (former d7 half) ----------------------------

test('milestones: bare M-D input resolves to the current year, not V8\'s 2001 fallback', () => {
  const y = dayjs().year()
  const expected = +dayjs(`${y}-09-22`).startOf('day')
  assert.equal(parseMilestoneDate('9-22'), expected, '9-22 lands on this year Sep 22')
  assert.equal(parseMilestoneDate('09-22'), expected, 'zero-padded M-D too')
  // Full dates, keywords and relative offsets keep working
  assert.equal(parseMilestoneDate(`${y}-01-15`), +dayjs(`${y}-01-15`).startOf('day'))
  assert.equal(parseMilestoneDate('today'), +dayjs().startOf('day'))
  assert.equal(parseMilestoneDate('+3d'), +dayjs().add(3, 'day').startOf('day'))
  assert.equal(parseMilestoneDate('not a date'), null)
})

// ------------------------------ nlDate (former d7 half) -------------------------------

test('nlDate: out-of-range time gives up wholesale — no chip while the raw text stays in the body', () => {
  const r = parseNaturalDate('tomorrow 3:99pm', dayjs('2026-03-10T10:00'))
  assert.equal(r.date, null, 'invalid time -> no date at all (QuickAdd renders no chip)')
  assert.equal(r.label, '')
  assert.equal(r.restText, 'tomorrow 3:99pm', 'body keeps the full raw text')
  // A valid time still parses
  const ok = parseNaturalDate('tomorrow 3pm', dayjs('2026-03-10T10:00'))
  assert.ok(ok.date, 'valid time still yields a date')
})

// ------------------- explicit-year roll-forward (former w29 half) ---------------------

test('"Jan 15 2020 3pm" keeps the user\'s literal date (no roll-forward despite being past)', () => {
  const r = parseNaturalDate('Jan 15 2020 3pm', base)
  assert.ok(r.date, 'date parses')
  assert.equal(r.date.year(), 2020, 'explicit year preserved')
  assert.equal(r.date.month(), 0, 'January preserved')
  assert.equal(r.date.date(), 15, 'the 15th is NOT nudged to the 16th')
  assert.equal(r.date.hour(), 15, 'explicit time applied')
})

test('numeric explicit year "2020-01-15 3pm" is likewise not re-dated', () => {
  const r = parseNaturalDate('2020-01-15 3pm', base)
  assert.ok(r.date, 'date parses')
  assert.equal(r.date.year(), 2020)
  assert.equal(r.date.month(), 0)
  assert.equal(r.date.date(), 15, 'explicit YYYY-MM-DD date word semantics untouched')
  assert.equal(r.date.hour(), 15)
})

test('implicit date + past explicit time still rolls forward (e.g. "today 9am" typed at 10am)', () => {
  const r = parseNaturalDate('today 9am', base)
  assert.ok(r.date, 'date parses')
  assert.equal(r.date.date(), 11, 'rolls to tomorrow 9am')
  assert.equal(r.date.hour(), 9)
  assert.ok(!r.date.isBefore(base), 'implicit roll never lands in the past')
})

test('bare "Jan 15 3pm" (no year) still year-rolls, then applies time without further nudging', () => {
  const r = parseNaturalDate('Jan 15 3pm', base)
  assert.ok(r.date, 'date parses')
  assert.equal(r.date.year(), 2027, 'bare Jan 15 already past in 2026 rolls to 2027 (existing rule)')
  assert.equal(r.date.month(), 0)
  assert.equal(r.date.date(), 15)
  assert.equal(r.date.hour(), 15)
})

test('"tomorrow 3pm" (future date, future time) is untouched by the roll logic', () => {
  const r = parseNaturalDate('tomorrow 3pm', base)
  assert.equal(r.date.date(), 11)
  assert.equal(r.date.hour(), 15)
})
