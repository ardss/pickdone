/**
 * DayRail rail segment day boundary is a real calendar day, not bare 1440*60000 ms.
 *
 * On a DST fall-back day the local day is 25h long, so a `dayStart + 86400000` day end sits at
 * wall 23:00: a record starting at e.g. 23:30 fails the `rstart >= dayEnd` pre-filter and its
 * focus block vanishes from the rail. The test synthesizes a local 25h day by running under a
 * DST timezone and locating its fall-back date, then asserts the late-evening record still
 * renders, clamped at the real day end (minute 1440).
 *
 * Run: node --test tests/unit/renderer/dayrail-segs-dst-day-boundary.test.mjs
 */

// Process-local TZ switch: this file runs in its own node --test process, so setting TZ before
// any Date use gives the whole file a fall-back-capable calendar regardless of the host zone.
process.env.TZ = 'America/New_York'

import { test } from 'vitest'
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

test('a record starting at 23:30 on the fall-back day still renders', () => {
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

/* ---------------- ordinary-day geometry: remaining branches ----------------
 * The DST cases above exercise the 25h-day path; these pin the ordinary 24h-day contract on a
 * fixed non-transition day (minute scale is exactly 1 there, so minute = px-of-day directly). */

const ORDINARY = dayStart(new Date(2026, 8, 15).getTime()) // 2026-09-15 local midnight, no DST edge
const wallAt = (base, h, min) => base + (h * 60 + min) * 60000

test('missing records / missing base degrade to empty output instead of throwing', () => {
  assert.deepEqual(buildRailSegs({ base: ORDINARY, axisPx: 0, railCollapsed: true, segY: noopSegY, colorOf, tipOf }), [])
  assert.deepEqual(buildRailSegs({ records: null, base: ORDINARY, axisPx: 0, railCollapsed: true, segY: noopSegY, colorOf, tipOf }), [])
})

test('records without an endTime or without a focusDuration are skipped, not drawn at zero', () => {
  const noEnd = { tomatoId: 'e1', focusDuration: 25, restDuration: 0, succeed: true }
  const noDur = { tomatoId: 'e2', endTime: wallAt(ORDINARY, 10, 25), restDuration: 0, succeed: true }
  const ok = { tomatoId: 'e3', endTime: wallAt(ORDINARY, 10, 25), focusDuration: 25, restDuration: 0, succeed: true }
  const segs = buildRailSegs({ records: [noEnd, noDur, ok], base: ORDINARY, axisPx: 0, railCollapsed: true, segY: noopSegY, colorOf, tipOf })
  assert.equal(segs.length, 1, 'only the well-formed record renders')
  assert.equal(segs[0].tomatoId, 'e3')
})

test('a record overlapping midnight from the previous day is included and clamps at the rail top', () => {
  // 23:30 -> 00:30 focus crossing INTO the selected day
  const rec = { tomatoId: 'b1', endTime: wallAt(ORDINARY, 0, 30), focusDuration: 60, restDuration: 0, succeed: true }
  const segs = buildRailSegs({ records: [rec], base: ORDINARY, axisPx: 0, railCollapsed: true, segY: noopSegY, colorOf, tipOf })
  assert.equal(segs.length, 1, 'cross-midnight records intersect, not bucket ([2026-09-04 P1])')
  assert.equal(parseFloat(segs[0].style.top), 0, 'the pre-midnight part clamps to the rail top')
  assert.equal(parseFloat(segs[0].style.height), 30 / 1440 * 100)
})

test('an abandoned block ignores its rest: it is shorter than the succeeded twin', () => {
  const mk = succeed => ({ tomatoId: 'a', endTime: wallAt(ORDINARY, 10, 25), focusDuration: 25, restDuration: 5, succeed })
  const segs = buildRailSegs({
    records: [mk(true), mk(false)], base: ORDINARY, axisPx: 0, railCollapsed: true, segY: noopSegY, colorOf, tipOf
  })
  const hSucceeded = parseFloat(segs[0].style.height)
  const hAbandoned = parseFloat(segs[1].style.height)
  assert.ok(hAbandoned < hSucceeded, `abandoned (${hAbandoned}%) must omit the 5min rest tail (${hSucceeded}%)`)
  assert.ok(Math.abs(hSucceeded - 30 / 1440 * 100) < 1e-9, 'succeeded = focus 25 + rest 5 = 30min')
  assert.ok(Math.abs(hAbandoned - 25 / 1440 * 100) < 1e-9, 'abandoned = focus only = 25min')
})

test('colorOf and tipOf receive the real window and the abandoned flag', () => {
  const rec = { tomatoId: 't1', focusTaskId: 77, endTime: wallAt(ORDINARY, 10, 25), focusDuration: 25, restDuration: 5, succeed: true }
  const seenColors = []
  const seenTips = []
  buildRailSegs({
    records: [rec], base: ORDINARY, axisPx: 0, railCollapsed: true, segY: noopSegY,
    colorOf: (r, abandoned) => { seenColors.push([r.tomatoId, abandoned]); return '#c1' },
    tipOf: (r, startTs, blockEndTs, abandoned) => { seenTips.push([r.tomatoId, startTs, blockEndTs, abandoned]); return 'tip-text' }
  })
  assert.deepEqual(seenColors, [['t1', false]])
  assert.deepEqual(seenTips, [['t1', wallAt(ORDINARY, 10, 0), wallAt(ORDINARY, 10, 30), false]],
    'startTs = end - focus, blockEndTs = end + rest')
  // and the produced seg carries them (color rides inside style)
  const [seg] = buildRailSegs({ records: [rec], base: ORDINARY, axisPx: 0, railCollapsed: true, segY: noopSegY, colorOf, tipOf })
  assert.equal(seg.style.background, '#123456')
  assert.equal(seg.tip, 'tip')
  assert.equal(seg.taskId, 77)
  assert.equal(seg.tomatoId, 't1')
})

test('collapsed rail renders EVERY record ([w18]: no first-record return); expanded-unmeasured still stops at one', () => {
  const mk = id => ({ tomatoId: id, endTime: wallAt(ORDINARY, 9, 0), focusDuration: 25, restDuration: 0, succeed: true })
  const collapsed = buildRailSegs({ records: [mk('c1'), mk('c2'), mk('c3')], base: ORDINARY, axisPx: 0, railCollapsed: true, segY: noopSegY, colorOf, tipOf })
  assert.deepEqual(collapsed.map(s => s.tomatoId), ['c1', 'c2', 'c3'], 'continue, not return, inside the collapsed branch')
  const expanded = buildRailSegs({ records: [mk('x1'), mk('x2')], base: ORDINARY, axisPx: 0, railCollapsed: false, segY: noopSegY, colorOf, tipOf })
  assert.deepEqual(expanded, [], 'unmeasured expanded rail draws NOTHING (the watcher re-renders after measurement)')
})

test('measured rail positions in pixels through segY, with the 3px minimum height', () => {
  const AXIS = 480 // px height of the 24h axis
  const segY = m => m / 1440 * AXIS
  const normal = { tomatoId: 'p1', endTime: wallAt(ORDINARY, 10, 30), focusDuration: 25, restDuration: 5, succeed: true }
  const tiny = { tomatoId: 'p2', endTime: wallAt(ORDINARY, 0, 1), focusDuration: 1, restDuration: 0, succeed: true }
  const segs = buildRailSegs({ records: [normal, tiny], base: ORDINARY, axisPx: AXIS, railCollapsed: false, segY, colorOf, tipOf })
  assert.deepEqual(segs.map(s => s.tomatoId), ['p1', 'p2'])
  assert.equal(segs[0].style.top, 605 / 1440 * AXIS + 'px', '10:05 start (10:30 end - 25min) maps to 201.67px on a 480px axis')
  assert.equal(segs[0].style.height, 30 / 1440 * AXIS + 'px', '25min focus + 5min rest = 30min = 10px')
  assert.equal(segs[1].style.height, '3px', 'a 1-minute block never renders sub-pixel')
})

test('a corrupt record with an inverted window (negative duration) is dropped by the to<=from guard', () => {
  const rec = { tomatoId: 'bad', endTime: wallAt(ORDINARY, 10, 0), focusDuration: -30, restDuration: 0, succeed: true }
  const segs = buildRailSegs({ records: [rec], base: ORDINARY, axisPx: 480, railCollapsed: false, segY: noopSegY, colorOf, tipOf })
  assert.deepEqual(segs, [], 'an inverted block must never render (height would be negative)')
})

