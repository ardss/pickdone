/**
 * Pins the Chinese hour word 凌晨12点 in the shared NL date core (shared/nl-date-core.mjs): by Chinese
 * convention 凌晨12点(半) is midnight 00:00 (00:30), not noon 12:00; 凌晨1..11点 stay early-morning hours, and
 * the 晚上12点 midnight rule is untouched.
 * Run: node --test tests/unit/shared/nl-date-core-lingchen-midnight.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import dayjs from 'dayjs'
import { parseChineseNaturalDate } from '../../../shared/nl-date-core.mjs'

const base = dayjs('2026-11-26T10:00:00')

test('凌晨12点 maps to 00:00 of the anchored day', () => {
  const r = parseChineseNaturalDate('11月26日凌晨12点提交', base)
  assert.equal(r.date.format('YYYY-MM-DD HH:mm'), '2026-11-26 00:00', '凌晨12点 = midnight, not noon')
})

test('凌晨12点半 maps to 00:30', () => {
  const r = parseChineseNaturalDate('11月26日凌晨12点半', base)
  assert.equal(r.date.format('YYYY-MM-DD HH:mm'), '2026-11-26 00:30')
})

test('凌晨1..11点 keep their early-morning hours (no regression)', () => {
  const r1 = parseChineseNaturalDate('11月26日凌晨1点', base)
  assert.equal(r1.date.format('YYYY-MM-DD HH:mm'), '2026-11-26 01:00')
  const r7 = parseChineseNaturalDate('11月26日凌晨7点半', base)
  assert.equal(r7.date.format('YYYY-MM-DD HH:mm'), '2026-11-26 07:30')
  const r11 = parseChineseNaturalDate('11月26日凌晨11点', base)
  assert.equal(r11.date.format('YYYY-MM-DD HH:mm'), '2026-11-26 11:00')
})

test('晚上12点 midnight rule is untouched', () => {
  const r = parseChineseNaturalDate('11月26日晚上12点', base)
  assert.equal(r.date.format('YYYY-MM-DD HH:mm'), '2026-11-26 00:00')
})
