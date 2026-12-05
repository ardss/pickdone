/**
 * Cross-day move DST regression (2026-11-24): crossDayMovePatch used to re-anchor
 * todoTime/reminderTime/reminderExtra onto the new day by MILLISECOND offset
 * (`newDay + (t - startOfDay(t))`) — across a DST transition the old day's offset encodes a
 * different local wall time on the new day (weekGrid.js: 24h-ms stepping is forbidden), so a
 * 09:30 schedule dragged across 2026-03-08 (spring-forward) landed 10:30 and across
 * 2026-11-01 (fall-back) landed 08:30. The fix re-anchors with the sanctioned calendar
 * primitive (todayBounds.dayShift), preserving the wall-clock time-of-day.
 * TZ is set BEFORE any import (static imports hoist — all imports here are dynamic);
 * node --test runs each file in its own process.
 * Run: node --test tests/unit/renderer/crossday-move-dst-wallclock.test.mjs
 */
process.env.TZ = 'America/New_York'

const { test } = await import('node:test')
const assert = (await import('node:assert/strict')).default
const { crossDayMovePatch, crossDayRevertPatch } = await import('../../../renderer/js/utils/crossDayMove.js')
const { dayStart } = await import('../../../renderer/js/utils/todayBounds.js')

const at = (isoDate, h, m = 0) => { const [y, mo, d] = isoDate.split('-').map(Number); return new Date(y, mo - 1, d, h, m).getTime() }
const midnight = isoDate => at(isoDate, 0, 0)
const wall = ts => { const d = new Date(ts); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}` }

test('spring-forward 2026-03-08: a 09:30 schedule moved onto the 23h day stays 09:30 wall time', () => {
  const dragged = {
    dayStart: midnight('2026-03-07'),
    todoTime: at('2026-03-07', 9, 30),
    reminderTime: at('2026-03-07', 21, 0)
  }
  const patch = crossDayMovePatch(dragged, midnight('2026-03-08'), dayStart)
  assert.equal(wall(patch.todoTime), '9:30', 'the ms-offset form landed 10:30 across the spring-forward')
  assert.equal(patch.todoTime, at('2026-03-08', 9, 30))
  assert.equal(wall(patch.reminderTime), '21:00', 'the 21:00 reminder keeps its wall time too')
  assert.equal(patch.dayStart, midnight('2026-03-08'))
})

test('fall-back 2026-11-01: a 09:30 schedule moved onto the 25h day stays 09:30 wall time', () => {
  const dragged = {
    dayStart: midnight('2026-10-31'),
    todoTime: at('2026-10-31', 9, 30),
    reminderTime: at('2026-10-31', 9, 30)
  }
  const patch = crossDayMovePatch(dragged, midnight('2026-11-01'), dayStart)
  assert.equal(patch.todoTime, at('2026-11-01', 9, 30), 'the ms-offset form landed 08:30 across the fall-back')
  assert.equal(patch.reminderTime, at('2026-11-01', 9, 30))
})

test('reminderExtra: old-day extras keep wall time across DST; other-day extras stay untouched', () => {
  const dragged = {
    dayStart: midnight('2026-03-07'),
    todoTime: at('2026-03-07', 9, 30),
    reminderExtra: [at('2026-03-07', 8, 0), at('2026-03-05', 12, 0)]
  }
  const patch = crossDayMovePatch(dragged, midnight('2026-03-08'), dayStart)
  assert.deepEqual(patch.reminderExtra, [at('2026-03-08', 8, 0), at('2026-03-05', 12, 0)],
    'the old-day extra re-anchors with wall time; the Mar-5 extra is left alone')
})

test('non-DST-affected moves and the no-time / third-day shapes keep their established behavior', () => {
  // ordinary weekend move: exact midnights preserved
  const plain = crossDayMovePatch(
    { dayStart: midnight('2026-06-01'), todoTime: at('2026-06-01', 14, 30) },
    midnight('2026-06-02'), dayStart)
  assert.equal(plain.todoTime, at('2026-06-02', 14, 30))
  // no-time task anchors to the new day as the all-day marker
  const noTime = crossDayMovePatch({ dayStart: midnight('2026-06-01'), todoTime: 0 }, midnight('2026-06-02'), dayStart)
  assert.equal(noTime.todoTime, midnight('2026-06-02'))
  // third-day-anchored todoTime re-anchors onto the new day keeping its own wall time
  const thirdDay = crossDayMovePatch(
    { dayStart: midnight('2026-03-07'), todoTime: at('2026-03-04', 7, 15) },
    midnight('2026-03-08'), dayStart)
  assert.equal(thirdDay.todoTime, at('2026-03-08', 7, 15))
})

test('the revert patch restores exactly the fields the DST-crossing move rewrote', () => {
  const orig = { dayStart: midnight('2026-03-07'), todoTime: at('2026-03-07', 9, 30), reminderTime: at('2026-03-07', 21, 0) }
  const patch = crossDayMovePatch(orig, midnight('2026-03-08'), dayStart)
  const revert = crossDayRevertPatch(orig, patch)
  assert.deepEqual(revert, { dayStart: midnight('2026-03-07'), todoTime: orig.todoTime, reminderTime: orig.reminderTime })
})
