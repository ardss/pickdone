/** Per-day schedule-load evaluation (v0.3, unified planned-load model — owner decision 2026-12-05).
 *  Single math source for every "planned today" figure: the Today page's top band, the DayRail
 *  header warn badge and the project-overview load chip all render dayPlannedLoad output.
 *  Semantics: UNFINISHED tasks of the day only (complete/deleted rows are skipped) and each task
 *  contributes its estimate (> 0); unestimated tasks are counted separately (unestimatedCount). Pure functions:
 *  callers pass the task subset they consider "planned for the day" — the Today band passes its
 *  day's groups (today-today / today-done / day-sel / day-done; overdue/expired groups are NOT
 *  part of the day's plan), the DayRail badge passes views.todayTodoList, the project chip passes
 *  that project's tasks scheduled today. dailyTomatoTarget is the display denominator everywhere;
 *  dailyLoadWarnThreshold (0 = off) only drives over-threshold warnings (loadLevel), never the
 *  denominator. */

/** Sum of the estimated tomatoes over unfinished tasks. estimateOf(task) is injected by the
 *  caller (utils/tomatoEstimate getEstimate(task.id)). Only a real estimate (> 0) counts: a task
 *  without one is reported by unestimatedCount instead of being silently counted as one tomato
 *  (owner report 2026-12-05: a day of 12 unestimated tasks read "12 / 8 pomodoros, over by 4",
 *  a number nobody had entered). */
export function dayPlannedLoad (todos, estimateOf) {
  let planned = 0
  for (const t of (todos || [])) {
    if (!t || t.delete || t.complete) continue
    const raw = Number(estimateOf ? estimateOf(t) : t.tomatoEstimate) || 0
    if (raw > 0) planned += Math.round(raw)
  }
  return planned
}

/** Unfinished tasks of the list with no estimate (> 0). */
export function unestimatedCount (todos, estimateOf) {
  let n = 0
  for (const t of (todos || [])) {
    if (!t || t.delete || t.complete) continue
    const raw = Number(estimateOf ? estimateOf(t) : t.tomatoEstimate) || 0
    if (!(raw > 0)) n++
  }
  return n
}

/** Threshold <= 0 disables the warning ('off'). planned strictly above threshold -> 'warn'. */
export function loadLevel (planned, threshold) {
  const th = Math.round(Number(threshold) || 0)
  if (th <= 0) return 'off'
  return planned > th ? 'warn' : 'ok'
}
