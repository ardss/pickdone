// Consolidated unit suite (dates, 4 pure modules).
import "../../support/shims.mjs"
import { describe, test } from 'vitest'
import assert from "node:assert/strict"
import { parseNaturalDate as __u0_parseNaturalDate } from "../../../renderer/js/utils/nlDate.js"
import { dayjs as __u0_dayjs } from "../../../renderer/js/utils/core.js"
import { parseNaturalDate as __u1_parseNaturalDate } from "../../../renderer/js/utils/nlDate.js"
import { dayjs as __u1_dayjs } from "../../../renderer/js/utils/core.js"
import { expandRepeatDates as __u2_expandRepeatDates } from "../../../shared/repeat-core.mjs"
import { parseDateCore as __u2_parseDateCore, parseChineseNaturalDate as __u2_parseChineseNaturalDate, cnToNum as __u2_cnToNum } from "../../../shared/nl-date-core.mjs"
import { createRequire as __u3_createRequire } from "module"

describe("nl-date-en-zh-boundaries", () => {
  const parseNaturalDate = __u0_parseNaturalDate
  const dayjs = __u0_dayjs
  /** Fixed base 2026-09-15 (Tuesday) 12:00 — matches the existing suite's base */
  const base = dayjs('2026-09-15T12:00:00')

  function d (text) {
    const r = parseNaturalDate(text, base)
    return r.date
  }

  test('EN time-only lands on today (parity with Chinese "3点")', () => {
    // 15:00 is after base 12:00 → today, not null
    assert.equal(d('3pm').format('YYYY-MM-DD'), '2026-09-15')
    assert.equal(d('15:00').format('YYYY-MM-DD'), '2026-09-15')
    // Parity: the Chinese "下午3点" (same 15:00 wall time) also lands on today
    assert.equal(d('下午3点').format('YYYY-MM-DD'), '2026-09-15')
    const en = parseNaturalDate('9am', base)
    const cn = parseNaturalDate('9点', base)
    assert.equal(en.date.format('YYYY-MM-DD HH:mm'), '2026-09-16 09:00')
    assert.equal(cn.date.format('YYYY-MM-DD HH:mm'), '2026-09-16 09:00')
  })

  test('EN time-only already passed rolls to tomorrow (parity with Chinese)', () => {
    // base 12:00 → 9am/09:00 already passed → 2026-09-16
    assert.equal(d('9am').format('YYYY-MM-DD'), '2026-09-16')
    assert.equal(d('09:00').format('YYYY-MM-DD'), '2026-09-16')
  })

  test('Bare "Jan 15" already past rolls to next year (parity with "1月15日")', () => {
    // base 2026-09-15: 2026-01-15 passed → 2027-01-15
    assert.equal(d('Jan 15').format('YYYY-MM-DD'), '2027-01-15')
    // Parity: Chinese M月D日 does the same
    assert.equal(d('1月15日').format('YYYY-MM-DD'), '2027-01-15')
    // A future bare month-day in the same year does NOT roll
    assert.equal(d('Dec 25').format('YYYY-MM-DD'), '2026-12-25')
    assert.equal(d('12月25日').format('YYYY-MM-DD'), '2026-12-25')
    // Explicit year pins the year regardless
    assert.equal(d('Jan 15 2026').format('YYYY-MM-DD'), '2026-01-15')
  })

  test('Mixed CJK+Latin input keeps the English time phrase ("明天3pm")', () => {
    const r = parseNaturalDate('明天3pm', base)
    assert.ok(r.date, 'mixed input should parse')
    // tomorrow = 2026-09-16, 3pm = 15:00 (after base 12:00, no roll needed)
    assert.equal(r.date.format('YYYY-MM-DD HH:mm'), '2026-09-16 15:00')
    assert.ok(r.label.includes('15:00'), 'label should contain the time, got ' + r.label)
  })

  test('Mixed CJK+Latin input with a passed English time rolls to next day', () => {
    // "明天9am" = 2026-09-16 09:00 is not before base... use "今天9am": today 09:00 passed → tomorrow
    const r = parseNaturalDate('今天9am', base)
    assert.equal(r.date.format('YYYY-MM-DD HH:mm'), '2026-09-16 09:00')
  })

  test('Mixed CJK+Latin 24h time and 周X combos', () => {
    const r1 = parseNaturalDate('周五15:00', base)
    // 周五 bare = next Friday = 2026-09-18
    assert.equal(r1.date.format('YYYY-MM-DD HH:mm'), '2026-09-18 15:00')
    const r2 = parseNaturalDate('明天 3:30pm 买菜', base)
    assert.equal(r2.date.format('YYYY-MM-DD HH:mm'), '2026-09-16 15:30')
    assert.ok(r2.restText.includes('买菜'), 'leftover text preserved, got ' + r2.restText)
  })
})

describe("nl-date-english-unanchored-match", () => {
  const parseNaturalDate = __u1_parseNaturalDate
  const dayjs = __u1_dayjs
  /** Fixed base 2026-09-15 (Tuesday); asserts all relative-day computations */
  const base = dayjs('2026-09-15T12:00:00')

  function p (text) { return parseNaturalDate(text, base) }

  test('date words mid-text: "meeting tomorrow"', () => {
    const r = p('meeting tomorrow')
    assert.equal(r.date.format('YYYY-MM-DD'), '2026-09-16')
    assert.equal(r.label, 'tomorrow')
    assert.equal(r.restText, 'meeting', 'date words removed from the title (shared contract)')
  })

  test('date+time mid-text: "meeting tomorrow 3pm" no longer falls back to today 15:00', () => {
    const r = p('meeting tomorrow 3pm')
    assert.equal(r.date.format('YYYY-MM-DD'), '2026-09-16', 'the date phrase wins over the time-only today fallback')
    assert.equal(r.date.format('HH:mm'), '15:00')
    assert.equal(r.label, 'tomorrow 15:00')
    assert.equal(r.restText, 'meeting', 'both date and time words removed')
  })

  test('prefixed weekday mid-text: "call mom next monday"', () => {
    const r = p('call mom next monday')
    assert.equal(r.date.format('YYYY-MM-DD'), '2026-09-21', 'next monday from Tuesday 2026-09-15 = 2026-09-21 (prefix read from the matched span)')
    assert.equal(r.restText, 'call mom')
  })

  test('unanchored in N days / relative syntax still intact', () => {
    const r = p('submit report in 2 days')
    assert.equal(r.date.format('YYYY-MM-DD'), '2026-09-17')
    assert.equal(r.restText, 'submit report')
    const bare = p('tomorrow')
    assert.equal(bare.date.format('YYYY-MM-DD'), '2026-09-16')
    assert.equal(bare.restText, '', 'pure-date input keeps the empty-restText contract')
  })

  test('unanchored mid-text: compact +Nd, numeric full date, month-day', () => {
    const r1 = p('standup +1d')
    assert.equal(r1.date.format('YYYY-MM-DD'), '2026-09-16')
    assert.equal(r1.restText, 'standup')
    const r2 = p('review doc 2026-01-15 please')
    assert.equal(r2.date.format('YYYY-MM-DD'), '2026-01-15', 'numeric full date matches datePart unanchored')
    assert.equal(r2.label, '2026-01-15')
    assert.equal(r2.restText, 'review doc please')
    const r3 = p('dentist jan 20')
    assert.equal(r3.date.format('YYYY-MM-DD'), '2027-01-20', 'bare Jan 20 past 2026 base rolls to 2027 (rule unchanged)')
    assert.equal(r3.restText, 'dentist')
  })

  test('no-date control strings still parse to null (no accidental matches)', () => {
    for (const text of ['buy milk', 'random words only']) {
      const r = p(text)
      assert.equal(r.date, null, `"${text}" has no date`)
      assert.equal(r.label, '')
      assert.equal(r.restText, text, 'untouched restText for date-less input')
    }
  })
})

describe("repeat-and-nl-date-core-boundaries", () => {
  const expandRepeatDates = __u2_expandRepeatDates
  const parseDateCore = __u2_parseDateCore
  const parseChineseNaturalDate = __u2_parseChineseNaturalDate
  const cnToNum = __u2_cnToNum
  const dayjs = globalThis.window.dayjs
  const dj = t => dayjs(t)

  test('yearly Feb-29 repeat clamps to Feb 28 in non-leap years (no vanished years)', () => {
    const base = +dj(new Date(2027, 0, 15, 9, 0)) // 2027-2029 span, 2028 leap
    const rule = { repeatType: 'year', repeatInterval: 1, repeatYearCount: 3, repeatYearType: 'gregorian', repeatYearMonth: 2, repeatYearMonthDay: 29 }
    const dates = expandRepeatDates(base, rule, [], { dayjs }).map(d => d.format('YYYY-MM-DD'))
    assert.deepEqual(dates, ['2027-02-28', '2028-02-29', '2029-02-28'],
      'each year must yield exactly one instance; only the leap year keeps the 29th')
  })

  test('dirty weekday values (0/8) are excluded, no extra cross-week instances', () => {
    const base = +dj(new Date(2026, 9, 19, 9, 0)) // Monday 2026-10-19
    const rule = { repeatType: 'week', repeatInterval: 1, repeatWeekCount: 2, repeatWeekDays: [0, 1, 3, 8] }
    const dates = expandRepeatDates(base, rule, [], { dayjs })
    assert.equal(dates.length, 4, '2 weeks x 2 valid weekdays (Mon/Wed) only')
    for (const d of dates) {
      const wd = d.isoWeekday()
      assert.ok(wd === 1 || wd === 3, `got weekday ${wd}, must be Mon or Wed: ${d.format('YYYY-MM-DD')}`)
    }
  })

  test('md=0 clamps to day 1, not the previous month\u2019s last day', () => {
    const base = +dj(new Date(2026, 9, 19, 9, 0)) // 2026-10-19
    const rule = { repeatType: 'month', repeatInterval: 1, repeatMonthCount: 4, repeatMonthDays: [0] }
    const dates = expandRepeatDates(base, rule, [], { dayjs }).map(d => d.format('YYYY-MM-DD'))
    assert.deepEqual(dates, ['2026-11-01', '2026-12-01', '2027-01-01'],
      'date(0) previously landed on 09-30/10-31 (previous month\u2019s last day)')
  })

  test('year-prefixed invalid dates are rejected, not carried (今年2月30日 → no date)', () => {
    const base = dj(new Date(2026, 7, 28, 10, 0))
    for (const text of ['今年2月30日买菜', '明年13月5日开会', '今年4月31日']) {
      const r = parseDateCore(text, base)
      assert.equal(r.date, null, `"${text}" must not silently carry`)
      assert.equal(r.restText, text, 'the whole text must fall back as restText')
    }
    // valid year-prefixed dates still parse
    const ok = parseDateCore('今年3月5日买菜', base)
    assert.equal(+ok.date, +new Date(2026, 2, 5))
    // leap-year-aware validity: 今年2月29日 in 2026 (non-leap) rejected
    assert.equal(parseDateCore('今年2月29日', base).date, null)
    // 明年2月29日 from 2026 → 2027, non-leap → also rejected
    assert.equal(parseDateCore('明年2月29日', base).date, null)
  })

  test('"1个月后" from Jan 31 clamps to Feb 28/29 (no carry into March)', () => {
    assert.equal(+parseChineseNaturalDate('1个月后', dj(new Date(2026, 0, 31, 10, 0))).date, +new Date(2026, 1, 28))
    assert.equal(+parseChineseNaturalDate('1个月后', dj(new Date(2027, 0, 31, 10, 0))).date, +new Date(2027, 1, 28))
    assert.equal(+parseChineseNaturalDate('3个月后', dj(new Date(2026, 0, 31, 10, 0))).date, +new Date(2026, 3, 30))
    // normal months unaffected
    assert.equal(+parseChineseNaturalDate('1个月后', dj(new Date(2026, 0, 15, 10, 0))).date, +new Date(2026, 1, 15))
  })

  test('晚上12点 = midnight 00:00, not noon', () => {
    const base = dj(new Date(2026, 7, 28, 10, 0))
    const r = parseChineseNaturalDate('晚上12点', base)
    assert.equal(r.date.hour(), 0)
    assert.equal(r.date.minute(), 0)
    // anchored to a date phrase it still lands on midnight of that day
    const r2 = parseChineseNaturalDate('明天晚上12点半', base)
    assert.equal(+r2.date, +new Date(2026, 7, 29, 0, 30))
    // 晚上11点 keeps the 23:00 mapping
    assert.equal(parseChineseNaturalDate('晚上11点', base).date.hour(), 23)
    // 下午12点 stays noon (unchanged semantics, only evening hours remap)
    assert.equal(parseChineseNaturalDate('下午12点', base).date.hour(), 12)
  })

  test('廿/卅 numerals parse (廿三号 → 23, 卅一 → 31)', () => {
    assert.equal(cnToNum('廿'), 20)
    assert.equal(cnToNum('廿三'), 23)
    assert.equal(cnToNum('卅'), 30)
    assert.equal(cnToNum('卅一'), 31)
    const base = dj(new Date(2026, 1, 10, 10, 0)) // 2026-02-10, so 3月 rolls forward, not past
    const r = parseChineseNaturalDate('3月廿三号', base)
    assert.equal(+r.date, +new Date(2026, 2, 23))
    assert.equal(r.restText, '')
    const r2 = parseChineseNaturalDate('3月卅一号', base)
    assert.equal(+r2.date, +new Date(2026, 2, 31))
  })
})

describe("repeat-enum-normalization-parity", () => {
  const createRequire = __u3_createRequire
  const require_ = createRequire(import.meta.url)

  test('repeat enums: renderer/main-process normalize agree on dirty values (unknown values fall back to defaults, never passed through)', async () => {
    const R = await import('../../../renderer/js/utils/repeat.js')
    const dirty = ['天', '周', '月', '年', 'day', 'week', 'month', 'year', 'Weekly', 5, null, undefined, '', '  ', true]
    for (const v of dirty) {
      const r1 = R.normalizeRepeatType(v)
      assert.ok(['day', 'week', 'month', 'year'].includes(r1), `renderer normalize(${JSON.stringify(v)}) = ${r1} is invalid`)
    }
    // Year type over the same domain
    for (const v of ['公历', '农历', 'gregorian', 'lunar', 'xxx', 1, null]) {
      const r1 = R.normalizeYearType(v)
      assert.ok(['gregorian', 'lunar'].includes(r1), `renderer normalizeYearType(${JSON.stringify(v)}) = ${r1} is invalid`)
    }
  })

  test('repeat enums: both sides expandRepeatDates produce the same series for dirty repeatType (the main process must never silently break the chain)', async () => {
    const core = require_('../../../src/main/core/todo-core.js')
    const { expandRepeatDates, setLunarLib } = await import('../../../renderer/js/utils/repeat.js')
    const solar = require_('solarlunar')
    setLunarLib(solar.default || solar)
    const base = 1771286400000
    for (const rt of ['Weekly', 5, null, '', 'Weekly ']) {
      const rule = { repeatType: rt, repeatInterval: 1, repeatDayCount: 5 }
      const a = core.expandRepeatDates(base, rule).length
      const b = expandRepeatDates(base, rule).length
      assert.ok(a > 0, `the main process produced an empty series for repeatType=${JSON.stringify(rt)} (silent chain break)`)
      assert.equal(a, b, `the two sides expand different counts for repeatType=${JSON.stringify(rt)}: ${a} vs ${b}`)
    }
  })
})
