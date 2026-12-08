/* Natural-language date parsing: Chinese numerals and 12-hour validation (shared/nl-date-core.mjs):
 *  - NUM_RE matches Chinese numerals such as 二 in relative and absolute dates;
 *  - peelEnglishTime rejects out-of-range 12h hours and minutes;
 *  - valid 12h and 24h times still parse.
 * Pure functions, no harness.
 * Run: node --test tests/unit/main/nl-date-core-chinese-numerals-12h-validation.test.mjs
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import dayjs from 'dayjs'
import isoWeek from 'dayjs/plugin/isoWeek.js'
import { parseDateCore, parseChineseNaturalDate, peelEnglishTime } from '../../../shared/nl-date-core.mjs'

dayjs.extend(isoWeek)
const base = dayjs('2026-11-01T10:00:00')

test('nl-date-core: NUM_RE matches Chinese numeral 二 in relative and absolute dates', () => {
  const r1 = parseDateCore('十二天后开会', base)
  assert.equal(r1.date?.format('YYYY-MM-DD'), '2026-11-13')

  const r2 = parseDateCore('二十天后交付', base)
  assert.equal(r2.date?.format('YYYY-MM-DD'), '2026-11-21')

  const r3 = parseDateCore('二周后复盘', base)
  assert.equal(r3.date?.format('YYYY-MM-DD'), '2026-11-15')

  const r4 = parseChineseNaturalDate('十二月二十日总结', base)
  assert.equal(r4.date?.format('YYYY-MM-DD'), '2026-12-20')
})

test('nl-date-core: peelEnglishTime rejects out-of-range 12h hours and minutes', () => {
  for (const input of ['25am standup', '3:75pm call', '0am midnight', '13pm lunch', '13:30pm sync']) {
    const res = peelEnglishTime(input)
    assert.equal(res.hasTime, false, `expected hasTime=false for "${input}"`)
    assert.equal(res.text, input, `expected unchanged text for "${input}"`)
  }
})

test('nl-date-core: peelEnglishTime preserves valid 12h and 24h parsing', () => {
  assert.deepEqual(peelEnglishTime('12am task'), { h: 0, min: 0, hasTime: true, text: 'task' })
  assert.deepEqual(peelEnglishTime('12pm task'), { h: 12, min: 0, hasTime: true, text: 'task' })
  assert.deepEqual(peelEnglishTime('3:30pm review'), { h: 15, min: 30, hasTime: true, text: 'review' })
  // W94 F3: the bare H:MM branch now carries the merged W88 F1 conservative guard — a bare
  // H:MM without a time-context keyword or date word is a measurement, not a clock time,
  // so a CONTEXT anchor is required for the 24h case (the 12h am/pm branch keeps matching
  // bare, its phrase is self-identifying)
  assert.deepEqual(peelEnglishTime('明天 15:45 deploy'), { h: 15, min: 45, hasTime: true, text: '明天  deploy' })
  assert.equal(peelEnglishTime('15:45 deploy').hasTime, false, 'a bare context-free H:MM stays unconsumed (W88 guard)')
})
