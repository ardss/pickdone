/**
 * holidayMarkerFor (views/calendarOptions.js) — the pure holiday-badge resolver behind the
 * month-grid 休/班 marker and DayDateStrip's tiny marker. Contract: normal day → null,
 * off-day → { kind:'off', name? }, make-up workday → { kind:'work', name? }; strict
 * 'YYYY-MM-DD' string matching (the FMT.date caliber callers already build with dayjs),
 * tolerant of empty/malformed inputs (absence = no marker, never a crash).
 * Run: node --test tests/unit/renderer/calendar-holiday-marker.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'

const { holidayMarkerFor } = await import('../../../renderer/js/views/calendarOptions.js')
const { getHolidayList } = await import('../../../renderer/js/utils/holidays.js')

test('normal day (not in the statutory table) resolves to null', () => {
  const list = getHolidayList()
  assert.equal(holidayMarkerFor('2025-02-05', list), null, 'gap day between CNY blocks')
  assert.equal(holidayMarkerFor('2025-03-15', list), null, 'plain mid-month day')
  assert.equal(holidayMarkerFor('2026-06-01', list), null, 'day right after a holiday block ends')
})

test('off-day (春节 block, real dataset) → { kind: "off" }; optional name passes through untouched', () => {
  const list = getHolidayList()
  const m = holidayMarkerFor('2026-02-16', list)
  assert.ok(m, 'Spring Festival day resolves')
  assert.equal(m.kind, 'off')
  assert.equal(m.name, undefined, 'current data ships no names — none invented')
  const named = holidayMarkerFor('2026-02-16', [{ dateString: '2026-02-16', holiday: true, name: '春节' }])
  assert.deepEqual(named, { kind: 'off', name: '春节' }, 'name passthrough when the entry carries one')
})

test('make-up workday that falls on a WEEKEND → { kind: "work" }', () => {
  const list = getHolidayList()
  // 2025-02-08 was a Saturday pulled back into a working day (春节 swap); 2025-10-11 a Saturday (National swap)
  for (const d of ['2025-02-08', '2025-10-11']) {
    const m = holidayMarkerFor(d, list)
    assert.ok(m, d + ' resolves')
    assert.equal(m.kind, 'work', d + ' is a make-up workday')
  }
  assert.equal(holidayMarkerFor('2025-01-26', list).kind, 'work', 'Sunday make-up before CNY')
})

test('month-boundary neighbors resolve independently (no off-by-one across the edge)', () => {
  const list = getHolidayList()
  assert.equal(holidayMarkerFor('2025-01-31', list).kind, 'off', 'Jan 31 off')
  assert.equal(holidayMarkerFor('2025-02-01', list).kind, 'off', 'Feb 1 off')
  assert.equal(holidayMarkerFor('2025-01-28', list).kind, 'off', 'first CNY off-day, sits in January')
  assert.equal(holidayMarkerFor('2026-01-03', list).kind, 'off', 'New-year block last day')
  assert.equal(holidayMarkerFor('2026-01-04', list), null, 'first day after the block')
})

test('strict input contract: malformed keys / lists / flags yield null instead of guessing', () => {
  const list = getHolidayList()
  assert.equal(holidayMarkerFor('', list), null)
  assert.equal(holidayMarkerFor(null, list), null)
  assert.equal(holidayMarkerFor(undefined, list), null)
  assert.equal(holidayMarkerFor('2025-1-28', list), null, 'non-padded key: strict match, no normalization')
  assert.equal(holidayMarkerFor('2025-01-28', null), null)
  assert.equal(holidayMarkerFor('2025-01-28', undefined), null)
  assert.equal(holidayMarkerFor('2025-01-28', '2025-01-28'), null, 'string instead of array')
  assert.equal(holidayMarkerFor('2025-01-28', []), null, 'empty list')
  assert.equal(holidayMarkerFor('2025-01-28', [{ dateString: '2025-01-28' }]), null, 'entry without a boolean flag')
  assert.equal(holidayMarkerFor('2025-01-28', [{ dateString: '2025-01-28', holiday: undefined }]), null)
  assert.equal(holidayMarkerFor('2025-01-28', [null, { nope: true }, { dateString: '2025-01-28', holiday: true }]).kind, 'off', 'junk entries skipped, match still found')
})

test('FMT.date caliber compatibility: the exact string dayCellContent builds resolves', async () => {
  const { dayjs, FMT } = await import('../../../renderer/js/utils/core.js')
  const list = getHolidayList()
  const key = dayjs('2025-10-01T00:00:00').format(FMT.date)
  assert.equal(key, '2025-10-01', 'FMT.date produces the YYYY-MM-DD key the table uses')
  assert.equal(holidayMarkerFor(key, list).kind, 'off')
})

test('whole real dataset is well-formed: every entry resolves to off|work with no name invention', () => {
  const list = getHolidayList()
  assert.ok(list.length >= 30, 'dataset present')
  let off = 0
  let work = 0
  for (const h of list) {
    const m = holidayMarkerFor(h.dateString, list)
    assert.ok(m && (m.kind === 'off' || m.kind === 'work'), h.dateString + ' resolves')
    if (m.kind === 'off') off++
    else work++
    assert.equal(m.name, undefined, 'no invented names')
  }
  assert.ok(off > work, 'off-days dominate (make-up workdays are the rare case)')
})
