import test from 'node:test'
import assert from 'node:assert/strict'
import { formatLocalDay, suggestDay, suggestSchedule, formatScheduleNote } from '../shared/suggest-schedule.js'

// Table-driven 20:00 local boundary: 19:59 -> today, 20:00 -> tomorrow, just after
// midnight -> today again. '2026-12-03T19:59:00' (no offset) parses as LOCAL time.
const boundaryCases = [
  ['2026-12-03T00:00:00', '2026-12-03', 'today'],
  ['2026-12-03T19:59:00', '2026-12-03', 'today'],
  ['2026-12-03T20:00:00', '2026-12-04', 'tomorrow'],
  ['2026-12-03T23:59:00', '2026-12-04', 'tomorrow'],
  ['2026-12-31T21:30:00', '2027-01-01', 'tomorrow'], // year rollover
  ['2026-02-28T20:15:00', '2026-03-01', 'tomorrow'], // non-leap February rollover
  ['2027-03-01T00:05:00', '2027-03-01', 'today']
]

test('suggestDay table: the 20:00 local boundary picks today vs tomorrow across rollovers', () => {
  for (const [at, day, boundary] of boundaryCases) {
    const got = suggestDay(new Date(at))
    assert.equal(got.day, day, `day for ${at}`)
    assert.equal(got.boundary, boundary, `boundary for ${at}`)
  }
})

test('formatLocalDay pads month and day', () => {
  assert.equal(formatLocalDay(new Date(2026, 0, 5)), '2026-01-05')
  assert.equal(formatLocalDay(new Date(2026, 11, 25)), '2026-12-25')
})

// Table-driven minute estimates: ceil(seconds/60), min 1; page-kind and unknown -> null
const minuteCases = [
  { kind: 'video', durationSeconds: 1500, expect: 25 },
  { kind: 'video', durationSeconds: 90, expect: 2 },
  { kind: 'video', durationSeconds: 59, expect: 1 },
  { kind: 'video', durationSeconds: 3600, expect: 60 },
  { kind: 'video', durationSeconds: 3661, expect: 62 },
  { kind: 'note', durationSeconds: 1500, expect: 25 }, // douyin note behaves like a video
  { kind: 'video', durationSeconds: null, expect: null }, // missing duration -> user types
  { kind: 'video', durationSeconds: undefined, expect: null },
  { kind: 'video', durationSeconds: 0, expect: null },
  { kind: 'video', durationSeconds: -5, expect: null },
  { kind: 'page', durationSeconds: 1500, expect: null } // generic pages are never estimated
]

test('suggestSchedule table: minutes are ceil(duration/60) for video/note, null otherwise', () => {
  const now = new Date('2026-12-03T15:00:00')
  for (const c of minuteCases) {
    const got = suggestSchedule({
      site: 'youtube',
      kind: c.kind,
      durationSeconds: c.durationSeconds,
      now
    })
    assert.equal(got.suggestedMinutes, c.expect, `minutes for kind=${c.kind} seconds=${c.durationSeconds}`)
    assert.equal(got.suggestedDay, '2026-12-03', `day for kind=${c.kind} seconds=${c.durationSeconds}`)
    assert.equal(typeof got.reason, 'string')
    assert.ok(got.reason.length > 0)
  }
})

test('suggestSchedule reason mentions today before 20:00 and tomorrow after', () => {
  const before = suggestSchedule({ site: 'bilibili', kind: 'video', durationSeconds: 600, now: new Date('2026-12-03T19:59:00') })
  const after = suggestSchedule({ site: 'bilibili', kind: 'video', durationSeconds: 600, now: new Date('2026-12-03T20:01:00') })
  assert.match(before.reason, /today/)
  assert.match(after.reason, /tomorrow/)
})

test('suggestSchedule reason is honest when no duration is found on the page', () => {
  const got = suggestSchedule({ site: 'douyin', kind: 'video', durationSeconds: null, now: new Date('2026-12-03T21:00:00') })
  assert.equal(got.suggestedMinutes, null)
  assert.equal(got.suggestedDay, '2026-12-04')
  assert.match(got.reason, /No duration/i)
  assert.match(got.reason, /tomorrow/)
})

test('formatScheduleNote emits the stable note line the desktop side can parse', () => {
  assert.equal(formatScheduleNote({ minutes: 25, day: '2026-12-04' }), 'Suggested: 25 min · due 2026-12-04')
  assert.equal(formatScheduleNote({ minutes: 2, day: '2026-12-03' }), 'Suggested: 2 min · due 2026-12-03')
  assert.equal(formatScheduleNote({ minutes: null, day: '2026-12-04' }), 'Suggested: due 2026-12-04')
  assert.equal(formatScheduleNote({ day: '2026-12-04' }), 'Suggested: due 2026-12-04')
})

test('formatScheduleNote rejects a malformed day instead of emitting garbage', () => {
  assert.throws(() => formatScheduleNote({ minutes: 25, day: '12/04/2026' }), TypeError)
  assert.throws(() => formatScheduleNote({ minutes: 25, day: '' }), TypeError)
  assert.throws(() => formatScheduleNote({ minutes: 25 }), TypeError)
})
