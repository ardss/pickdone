/**
 * CalendarView perf helpers (domain-5, 2026-09-23 wave) — pure, unit-testable.
 * [Perf-E1] The time-block view used to run a full-table .filter per rendered cell
 *           (7 days × 18 hours = 126 filter passes over todoList per render). The
 *           bucket map builds once per todoList change (one O(n) pass) and every
 *           cell lookup becomes O(1).
 * [Perf-E2] fcEvents used to map the WHOLE todoList on every change and hand the
 *           full array to FullCalendar (full re-parse/re-layout); events are now
 *           pre-trimmed to the visible month ± a buffer. taskById replaces the
 *           linear todoList.find at every eventClick/eventDrop/peek site.
 * Semantics contract: the predicates below mirror the former inline filters 1:1
 * (guarded by tests/unit/renderer/dw5-calendar-perf.test.mjs equivalence tests).
 */

const HOUR = 3600000
const DAY = 86400000

/**
 * [D15-A1] The time-block hour window is a single contract shared by the grid renderer and the
 * bucket builder. It used to be a hardcoded 6-23 constant living ONLY in CalendarView's template,
 * while buildTbBuckets (correctly) buckets every hour of the day — any task scheduled 00:00-05:59
 * landed in a bucket no rendered cell ever asked for and silently vanished from the view (no chip,
 * no unscheduled-pool entry: it looked like data loss). The window is now the full 0-23 range so
 * no bucket can fall outside what the grid renders; if a compact window ever comes back it must
 * be defined HERE and also applied as a bucket filter, never re-hardcoded in the view.
 */
const TB_HOUR_START = 0
const TB_HOUR_END = 24 // exclusive
export const TB_HOURS = Array.from({ length: TB_HOUR_END - TB_HOUR_START }, (_, i) => TB_HOUR_START + i)

/**
 * O(1) lookup: taskId → todo row (replaces repeated todoList.find O(n) scans).
 * First-wins on duplicate ids, exactly matching the find() semantics it replaces —
 * find() scans forward and returns the first match; taskIds are unique in
 * production (taskId is the row key), so this is a defensive-parity choice.
 */
export function indexById (list) {
  const m = new Map()
  for (const t of list) {
    if (!m.has(t.taskId)) m.set(t.taskId, t)
  }
  return m
}

/**
 * Bucket scheduled (timed) tasks by `${dayTs}:${hour}` for the time-block grid.
 * Mirrors the former tbTasksOf predicate exactly: skip complete/deleted/unscheduled/
 * all-day (todoTime === dayStart) rows; a task lands in the slot containing its raw
 * todoTime. `toDayTs` must map a ts to its LOCAL midnight (utils/todayBounds.js
 * dayStart) — dayStart values in the store are local-midnight ts, so raw UTC-day
 * floor arithmetic would mis-bucket every row east/west of UTC.
 */
export function buildTbBuckets (list, toDayTs) {
  const m = new Map()
  for (const t of list) {
    if (t.complete || t.delete || !t.todoTime || t.todoTime === t.dayStart) continue
    const dayTs = toDayTs(t.todoTime)
    // [W84-F1 P2] local wall-clock hour via the calendar primitive (Date#getHours), NOT the
    // former ms division `(t.todoTime - dayTs) / HOUR`: on a 25h DST fall-back day every slot
    // past the transition computed one hour off and the whole grid mis-bucketed by 1.
    const hour = new Date(t.todoTime).getHours()
    // key = slot start ts: slot (d, 24) and (d+1day, 0) are arithmetically the same hour
    // and must collide into one bucket (matches the naive [slotStart, slotEnd) predicate)
    const key = tbSlotTs(dayTs, hour)
    let arr = m.get(key)
    if (!arr) { arr = []; m.set(key, arr) }
    arr.push(t)
  }
  return m
}

/**
 * [W84-F1 P2] Slot-start ts for (dayTs, hour) via the calendar primitive (Date#setHours),
 * the single source shared by the bucket keys, tbBucketGet, and the view's drop/create
 * entry points. The former `dayTs + hour * 3600000` ms addition landed in the WRONG wall
 * hour on DST days (a 25h day shifts every post-transition ms slot one wall hour early),
 * so a drop at "14:00" stored a ts whose local hour was 13 — the chip then re-bucketed
 * into the 13:00 row on the next pass.
 */
export function tbSlotTs (dayTs, hour) {
  const d = new Date(dayTs)
  d.setHours(hour, 0, 0, 0)
  return d.getTime()
}

/** Same task order as the former per-cell .filter (todoList order preserved). */
export function tbBucketGet (buckets, dayTs, hour) {
  return buckets.get(tbSlotTs(dayTs, hour)) || []
}

/**
 * Whether a task's dayStart falls inside the visible cursor month ± `buffer` months.
 * cursorTs=0 (before the first datesSet fires) means "no cursor yet" → keep everything,
 * so the very first render sees the same event set as before the optimization.
 */
export function inCursorWindow (dayStart, cursorTs, buffer = 2) {
  if (!cursorTs) return true
  // cursorTs is always a local-midnight ts (datesSet stores dayStart(d)); ms arithmetic only —
  // no local-time day-boundary math, matching how dayStart values are stored everywhere here.
  return dayStart >= cursorTs - buffer * 31 * DAY && dayStart < cursorTs + (buffer + 1) * 31 * DAY
}
