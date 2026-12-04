/** Per-day schedule-load evaluation (v0.3, unified planned-load model — owner decision 2026-12-05).
 *  Single math source for every "planned today" figure: the Today page's top band, the DayRail
 *  header warn badge and the project-overview load chip all render dayPlannedLoad output.
 *  Semantics: UNFINISHED tasks of the day only (complete/deleted rows are skipped) and each task
 *  costs max(1, round(estimate)) — a missing/0 estimate still consumes one slot. Pure functions:
 *  callers pass the task subset they consider "planned for the day" — the Today band passes its
 *  day's groups (today-today / today-done / day-sel / day-done; overdue/expired groups are NOT
 *  part of the day's plan), the DayRail badge passes views.todayTodoList, the project chip passes
 *  that project's tasks scheduled today. dailyTomatoTarget is the display denominator everywhere;
 *  dailyLoadWarnThreshold (0 = off) only drives over-threshold warnings (loadLevel), never the
 *  denominator. */

/** Sum of estimated tomatoes over incomplete tasks. estimateOf(task) is injected by the caller
 *  (utils/tomatoEstimate getEstimate(task.id)); a task with a missing/0 estimate still consumes
 *  one slot — mirrors the capacity-band denominator intent (a task is at least one tomato of work). */
export function dayPlannedLoad (todos, estimateOf) {
  let planned = 0
  for (const t of (todos || [])) {
    if (!t || t.delete || t.complete) continue
    const raw = estimateOf ? estimateOf(t) : t.tomatoEstimate
    planned += Math.max(1, Math.round(Number(raw) || 1))
  }
  return planned
}

/** Threshold <= 0 disables the warning ('off'). planned strictly above threshold -> 'warn'. */
export function loadLevel (planned, threshold) {
  const th = Math.round(Number(threshold) || 0)
  if (th <= 0) return 'off'
  return planned > th ? 'warn' : 'ok'
}
