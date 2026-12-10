/**
 * Pins that the lunar yearly repeat branch of expandRepeatDates (shared/repeat-core.mjs) aligns each
 * generated instance to the base moment's hour / minute exactly like the gregorian branch: a timed
 * lunar-year repeat never pre-generates as all-day instances.
 * Lunar conversion is injected as a stub: the point under test is time-of-day preservation, not the
 * lunar arithmetic (solarlunar's contract).
 * Run: node --test tests/unit/shared/repeat-lunar-year-keeps-base-time.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { expandRepeatDates } from '../../../shared/repeat-core.mjs'

const dayjs = globalThis.window.dayjs
const BASE = dayjs('2026-06-10T14:30:00').valueOf()
// Lunar conversion injected as a stub: the point under test is time-of-day preservation, not
// the lunar arithmetic (which is solarlunar's contract).
const lunarStub = (y, m, d) => dayjs(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`)

test('lunar yearly repeat keeps the base hour/minute on every pre-generated instance', () => {
  const out = expandRepeatDates(BASE, {
    repeatType: 'year', repeatYearType: 'lunar', repeatYearCount: 3, repeatInterval: 1,
    repeatYearMonth: 7, repeatYearMonthDay: 15
  }, [], { dayjs, lunarToSolar: lunarStub })
  assert.equal(out.length, 3)
  for (const d of out) {
    assert.equal(d.hour(), 14, 'instance ' + d.format() + ' must keep base hour')
    assert.equal(d.minute(), 30, 'instance ' + d.format() + ' must keep base minute')
  }
})

test('gregorian yearly repeat keeps the base hour/minute (same-branch sanity)', () => {
  const out = expandRepeatDates(BASE, {
    repeatType: 'year', repeatYearType: 'gregorian', repeatYearCount: 2, repeatInterval: 1,
    repeatYearMonth: 6, repeatYearMonthDay: 10
  }, [], { dayjs, lunarToSolar: lunarStub })
  assert.equal(out.length, 2)
  for (const d of out) {
    assert.equal(d.hour(), 14)
    assert.equal(d.minute(), 30)
  }
})
