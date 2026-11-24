/**
 * Cross-day move patch builder (single source for TodoItem drag / DayDeck card drop / TodoBoxView
 * batch "move to today"). dayStart is the bucketing key; time-of-day anchored to the OLD day must
 * survive the move on the NEW day, anything else stays untouched. Pure: the day-boundary resolver
 * is injected (startOfDay), so this module is importable from Node tests without dayjs.
 *
 * [maint-0924 A1/A2] extracted from TodoItem.vue (was the only correct implementation);
 * TodoBoxView.batchToday used to hard-write todoTime=today 00:00 (wiping a 14:30 schedule) and
 * DayDeck.onDrop never moved reminderTime (orphaning the reminder on the old day).
 */

import { dayShift } from './todayBounds.js'

/** [DST fix 2026-11-24] Calendar day delta between two midnights. Even across a DST transition
 *  both operands are local midnights, so the rounded division is the exact calendar-day count
 *  (23h/25h days round correctly) — this is a day-COUNT computation, not day STEPPING, so the
 *  day-arithmetic guard's duration-divisor exemption applies. */
function dayDelta (fromDay, toDay) {
  return Math.round((toDay - fromDay) / 86400000)
}

/** Move an anchored timestamp onto the new day keeping its local WALL-CLOCK time-of-day via the
 *  sanctioned calendar primitive (todayBounds.dayShift). The previous `newDay + (t - startOfDay(t))`
 *  re-anchored by MILLISECOND offset: across a DST transition the old day's offset encodes a
 *  different wall time on the new day (fall-back: an hour early; spring-forward: an hour late),
 *  exactly the 24h-ms stepping weekGrid.js forbids. */
function reAnchor (ts, diffDays) {
  return dayShift(ts, diffDays)
}

/** Build the patch for moving `dragged` to the new day `newDay`.
 *  - todoTime: follows the new day only when anchored to the old day, keeping its time-of-day
 *    (a 14:30 schedule stays 14:30 on the new day; a pure midnight day marker stays a marker).
 *    A NO-TIME task (todoTime=0) is anchored to `newDay` itself (todoTime = newDay, the all-day
 *    marker shape): a dayStart-only patch used to diverge from the DB, whose scheduledDay
 *    derivation (db-rows.js todoToRow: `scheduledDay: todoTime ? ... : 0`) unconditionally wrote
 *    0 for todoTime=0 — after a restart the task fell back to the inbox while memory said it
 *    lived on the new day. Day-anchored rows keep both surfaces in agreement.
 *  - reminderTime / reminderExtra: same rule — reminders cannot be orphaned on the old day, and
 *    extra reminders keep their own times of day when their day matches the old day.
 *  Fields not anchored to the old day are omitted from the patch (left untouched). */
export function crossDayMovePatch (dragged, newDay, startOfDay) {
  const patch = { dayStart: newDay }
  const origDay = (dragged && dragged.dayStart) || 0
  const diffDays = dayDelta(origDay, newDay)
  const thirdDayTodoTime = dragged.todoTime && startOfDay(dragged.todoTime) !== startOfDay(origDay)
  if (dragged.todoTime && !thirdDayTodoTime) {
    patch.todoTime = reAnchor(dragged.todoTime, diffDays)
  } else if (!dragged.todoTime) {
    // No-time task: anchor to the new day (all-day marker) so the DB's scheduledDay derivation
    // agrees with memory — a dayStart-only patch silently reverted on the next re-hydration.
    patch.todoTime = newDay
  } else {
    // F2-P3 (2026-10-18, same A1/A2 root cause): a todoTime anchored to a THIRD day (dayStart and
    // todoTime already drifted apart on the old row) used to be left untouched — only dayStart
    // moved, so the DB's scheduledDay (derived from todoTime, db-rows.js todoToRow) kept the row
    // on the old day and the move reverted on the next re-hydration. Keep the time-of-day and
    // re-anchor to the new day so memory and DB agree after restart.
    patch.todoTime = reAnchor(dragged.todoTime, dayDelta(startOfDay(dragged.todoTime), newDay))
  }
  if (dragged.reminderTime && startOfDay(dragged.reminderTime) === startOfDay(origDay)) {
    patch.reminderTime = reAnchor(dragged.reminderTime, diffDays)
  }
  const extras = Array.isArray(dragged.reminderExtra) ? dragged.reminderExtra : []
  if (extras.length) {
    let shifted = false
    const next = extras.map(x => {
      if (x && startOfDay(x) === startOfDay(origDay)) {
        shifted = true
        return reAnchor(x, diffDays)
      }
      return x
    })
    if (shifted) patch.reminderExtra = next
  }
  return patch
}

/** Revert patch for the fields a crossDayMovePatch actually touched (original values from `orig`).
 *  Undo must restore exactly what the move rewrote — nothing more. */
export function crossDayRevertPatch (orig, patch) {
  const revert = { dayStart: (orig && orig.dayStart) || 0 }
  for (const k of ['todoTime', 'reminderTime', 'reminderExtra']) {
    if (k in patch) revert[k] = orig[k]
  }
  return revert
}
