/**
 * [W85 F1] DayRail rail segment day boundary must be a real calendar day, not bare 1440*60000 ms.
 *
 * On a DST fall-back day the local day is 25h long, so the old `dayStart + 86400000*1440/60000`
 * day end sat at wall 23:00: a record starting at e.g. 23:30 failed the `rstart >= dayEnd`
 * pre-filter and its focus block vanished from the rail entirely (skipped, not clamped).
 * The test synthesizes a local 25h day by running under a DST timezone and locating its
 * fall-back date, then asserts the late-evening record still renders, clamped at the real
 * day end (minute 1440).
 *
 * Run: node --test tests/unit/renderer/dayrail-segs-dst-day-boundary.test.mjs
 */

// Process-local TZ switch: this file runs in its own node --test process, so setting TZ before
// any Date use gives the whole file a fall-back-capable calendar regardless of the host zone.
process.env.TZ = 'America/New_York'

import { test } from 'node:test'
import assert from 'node:assert/strict'
const { buildRailSegs } = await import('../../../renderer/js/components/day-rail/segs.js')
const { dayStart, dayShift } = await import('../../../renderer/js/utils/todayBounds.js')

// Locate a fall-back day in the current year: the local day whose wall length is 25h.
function findFallbackDay (year) {
  for (let m = 0; m < 12; m++) {
    for (let d = 1; d <= 28; d++) {
      const base = new Date(year, m, d).getTime()
      const next = dayShift(base, 1)
      if (next - base === 25 * 3600000) return base
    }
  }
  return 0
}

const fallbackBase = findFallbackDay(new Date().getFullYear())
const wall = (base, h, min) => { const d = new Date(base); d.setHours(h, min, 0, 0); return d.getTime() }

const noopSegY = m => m
const colorOf = () => '#123456'
const tipOf = () => 'tip'

test('a DST fall-back day is 25h long in this test environment (sanity)', () => {
  assert.ok(fallbackBase, 'no 25h day found — TZ switch failed')
  assert.equal(dayStart(wall(fallbackBase, 23, 30)), fallbackBase, '23:30 wall time is still the same local day')
})

test('a record starting at 23:30 on the fall-back day still renders (previously vanished)', () => {
  // 25min focus ending 23:55, no rest: start 23:30 is after the fake bare-ms "midnight" (23:00)
  const rec = { tomatoId: 'x1', endTime: wall(fallbackBase, 23, 55), focusDuration: 25, restDuration: 0, succeed: true }
  const segs = buildRailSegs({ records: [rec], base: fallbackBase, axisPx: 0, railCollapsed: true, segY: noopSegY, colorOf, tipOf })
  assert.equal(segs.length, 1, 'the 23:30 record must not be skipped by the day-end pre-filter')
  const fromPct = parseFloat(segs[0].style.top)
  assert.ok(fromPct > 1400 / 1440 * 100 - 1, 'segment sits in the late-evening band of the rail')
})

test('the segment tail is clamped to minute 1440 on the 25h day', () => {
  // focus ending 23:50 plus a 15min rest tail crosses the real midnight: blockEnd is minute 1450
  const rec = { tomatoId: 'x2', endTime: wall(fallbackBase, 23, 50), focusDuration: 25, restDuration: 15, succeed: true }
  const segs = buildRailSegs({ records: [rec], base: fallbackBase, axisPx: 0, railCollapsed: true, segY: noopSegY, colorOf, tipOf })
  assert.equal(segs.length, 1)
  // to = top + height in percent-of-day terms
  const to = parseFloat(segs[0].style.top) + parseFloat(segs[0].style.height)
  assert.ok(to <= 100 + 1e-6, `block end must clamp at the day end (got ${to}% of the rail)`)
})

test('a record fully on the NEXT day is still excluded', () => {
  const nextDay = dayShift(fallbackBase, 1)
  const rec = { tomatoId: 'x3', endTime: wall(nextDay, 10, 0), focusDuration: 25, restDuration: 0, succeed: true }
  const segs = buildRailSegs({ records: [rec], base: fallbackBase, axisPx: 0, railCollapsed: true, segY: noopSegY, colorOf, tipOf })
  assert.equal(segs.length, 0, 'next-day record must not bleed into this rail')
})
