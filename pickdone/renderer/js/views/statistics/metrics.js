/**
 * Insights · metric extraction layer —— extracts period metrics and the personal baseline from Vuex data.
 * Pure functions with no component dependencies for easy unit testing; insights.js consumes this layer's output.
 *
 * Input sources:
 *   todos   — store.todo.todoList (complete/completedAt/updateTime/createTime/dayStart/categoryId/delete)
 *   records — store.tomato.tomatoRecordList (endTime/focusDuration/restDuration/succeed/focusTaskId)
 *   catNameOf(categoryId) — category id -> name (the caller falls back to "uncategorized" when there is none)
 * Period: { start, end, label }, where start/end are millisecond timestamps and end is an exclusive upper bound.
 */
import { dayjs, FMT } from '../../utils/core.js'
import { dayStart } from '../../utils/todayBounds.js'

/** Unified completion timestamp semantics: completedAt takes priority (updateTime gets polluted by later edits) */
export function doneTsOf (t) {
  return t.completedAt || t.updateTime || 0
}

export function dayKey (ts) {
  return dayjs(ts).format(FMT.date)
}

/**
 * First-wins taskId -> todo index. Array.find semantics preserved exactly: insertion is
 * first-match-wins, so duplicate taskIds resolve to the same todo Array.find would return.
 * Builds in O(T) so the per-record lookup below is O(1) instead of another O(T) scan.
 */
export function indexTodosByTaskId (todos) {
  const m = new Map()
  for (const t of todos) if (!m.has(t.taskId)) m.set(t.taskId, t)
  return m
}

/** Raw counts for a single window: only filtering and summing, no comparison judgments.
 *  taskById (optional): shared first-wins index from indexTodosByTaskId; falls back to Array.find. */
export function windowCounts (todos, records, catNameOf, start, end, taskById) {
  let done = 0; let added = 0; let planned = 0; let plannedDone = 0
  const doneByDay = new Map(); const focusByDay = new Map()
  const hourDist = new Array(24).fill(0)
  const catFocus = new Map(); const catDone = new Map()
  let focusMins = 0; let tomatoCount = 0; let giveUps = 0
  const doneByWeekday = new Array(7).fill(0)   // Monday=0 ... Sunday=6
  const focusByWeekday = new Array(7).fill(0)
  const taskFocus = new Map() // taskId -> focus minutes ('_free' = unlinked free focus)
  const giveupNotes = []      // { label: 'MM/DD', text } abandon-modal reasons within the period
  let bestFocusDay = null   // { label, mins }
  let bestDoneDay = null    // { label, count }

  for (const t of todos) {
    if (t.delete) continue
    // [w30 P3] NaN dayStart (corrupted date parse) normalization — same rule as
    // store/helpers/todoComputeViews.js: NaN is falsy yet `NaN >= start` is always false while
    // the todoTime fallback was skipped by the truthy-|| short-circuit; normalize once so a
    // corrupted dayStart degrades to the todoTime-derived (or 0) bucket instead of a silently
    // uncounted task.
    const rawDs = t.dayStart
    const ds = (typeof rawDs === 'number' && Number.isFinite(rawDs))
      ? rawDs
      : (t.todoTime ? +dayjs(t.todoTime).startOf('day') : 0)
    if (ds >= start && ds < end) {
      planned++
      if (t.complete) plannedDone++
    }
    if (t.complete) {
      const ts = doneTsOf(t)
      if (ts >= start && ts < end) {
        done++
        const k = dayKey(ts)
        doneByDay.set(k, (doneByDay.get(k) || 0) + 1)
        const wd = (dayjs(ts).day() + 6) % 7
        doneByWeekday[wd]++
        const c = catNameOf(t.categoryId)
        catDone.set(c, (catDone.get(c) || 0) + 1)
      }
    }
    if (t.createTime >= start && t.createTime < end) added++
  }
  for (const [k, n] of doneByDay) {
    if (!bestDoneDay || n > bestDoneDay.count) bestDoneDay = { label: k.slice(5).replace('-', '/'), count: n }
  }

  for (const r of records) {
    const endTs = Number(r.endTime) || 0
    if (!endTs || endTs < start || endTs >= end) continue
    if (r.succeed === false) {
      giveUps++
      const reason = (r.abandonReason || '').trim()
      // key: stable per-source-record id (round3-ux-perf-finding-14) - the give-up list in
      // StatisticsView keys on it so re-computed windows patch rows instead of re-patching all
      // subsequent rows on removal (index keys). Falls back to label+text if the record has no id.
      if (reason) giveupNotes.push({ key: String(r.tomatoId || (dayKey(endTs) + '\u0000' + reason)), label: dayjs(endTs).format('MM/DD'), text: reason })
      continue
    }
    const mins = r.focusDuration || 0
    focusMins += mins
    tomatoCount++
    const k = dayKey(endTs)
    focusByDay.set(k, (focusByDay.get(k) || 0) + mins)
    hourDist[new Date(endTs).getHours()] += mins
    const wd = (dayjs(endTs).day() + 6) % 7
    focusByWeekday[wd] += mins
    // focusTaskId is a task id; the task must be looked up first to get its category id (catNameOf expects a categoryId)
    const focusTask = taskById ? taskById.get(r.focusTaskId) : todos.find(t => t.taskId === r.focusTaskId)
    const c = catNameOf(focusTask ? focusTask.categoryId : 0)
    catFocus.set(c, (catFocus.get(c) || 0) + mins)
    // Task-level focus aggregation (task ranking; unlinked focus goes into the '_free' bucket)
    const tk = r.focusTaskId || '_free'
    taskFocus.set(tk, (taskFocus.get(tk) || 0) + mins)
  }
  for (const [k, mins] of focusByDay) {
    if (!bestFocusDay || mins > bestFocusDay.mins) bestFocusDay = { label: k.slice(5).replace('-', '/'), mins }
  }

  return { done, added, planned, plannedDone, doneByDay, focusByDay, doneByWeekday, focusByWeekday, hourDist, catFocus, catDone, focusMins, tomatoCount, giveUps, taskFocus, giveupNotes, bestFocusDay, bestDoneDay }
}

/** Map -> descending [{label, value}] */
export function topEntries (map, n = 6) {
  return [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n)
    .map(([label, value]) => ({ label, value }))
}

/**
 * Period metrics + personal baseline.
 * Baseline = the "daily average" over the 4 adjacent equal-length windows before the current period (daily-average semantics naturally tolerate incomplete periods,
 * e.g. "this week" only being at Wednesday won't be compared against a full week's total).
 */
export function buildReviewMetrics ({ todos, records, catNameOf }, period, nowTick = Date.now()) {
  const { start, end, label } = period
  // days is a calendar-day count (inclusive of both endpoint days): periodBounds end = +now (today's
  // current time), so a millisecond round trip under-counted before noon (chart drawn only to
  // yesterday while the KPI window already included today) and flipped day count at noon (a "last 7
  // days" trend suddenly sprouting 8 bars). Calendar math here and in byDaySeries keeps the bar
  // count stable across the day and always includes today; DST safety comes free via dayjs.
  const days = Math.max(1, dayjs(end - 1).startOf('day').diff(dayjs(start).startOf('day'), 'day') + 1) // end-1ms: 排他性午夜端（整周 end=次日00:00）归前一历日（=7 天），含今天的部分日端（end=now）仍含今天（正午不翻转）
  const taskById = indexTodosByTaskId(todos) // built once, reused by all 5 windows (O(R*T) -> O(R+T))
  const cur = windowCounts(todos, records, catNameOf, start, end, taskById)

  // Baseline: the 4 adjacent equal-length windows (each = `days` days); endpoints uniformly anchored at start. Window endpoints use dayjs calendar math:
  // millisecond multiplication drifts 1 hour across DST switch days, misaligning window slots with dayKeys (completions counted into an adjacent day)
  const prev = []
  for (let i = 1; i <= 4; i++) {
    const a = +dayjs(start).subtract(i * days, 'day').startOf('day')
    const b = +dayjs(start).subtract((i - 1) * days, 'day').startOf('day')
    prev.push(windowCounts(todos, records, catNameOf, a, b, taskById))
  }
  const avg = key => {
    const vals = prev.map(p => p[key] / days)
    const any = prev.some(p => p[key] > 0)
    return any ? vals.reduce((s, v) => s + v, 0) / vals.length : null // all-zero history returns null = no baseline
  }
  const rate = w => w.planned ? w.plannedDone / w.planned : null
  const baseRates = prev.map(rate).filter(v => v != null)
  // Baseline validity: history windows must have real activity (any window with completions or focus), otherwise "about the same as before" is empty talk
  const hasHistory = prev.some(p => p.done > 0 || p.focusMins > 0)
  const baseline = {
    done: hasHistory ? avg('done') : null,
    focus: hasHistory ? avg('focusMins') : null,
    giveUps: hasHistory ? avg('giveUps') : null,
    doneRate: baseRates.length ? baseRates.reduce((s, v) => s + v, 0) / baseRates.length : null,
    hasHistory
  }

  // Consecutive completion days (up to today; today being unfinished doesn't break the streak)
  // Consecutive completion days: based on the full completion records (not truncated by the current period window); today being unfinished doesn't break the streak
  const doneDays = new Set()
  for (const t of todos) {
    if (t.delete || !t.complete) continue
    const ts = doneTsOf(t)
    if (ts) doneDays.add(dayKey(ts))
  }
  let streak = 0
  // Streak walks back day by day using calendar math: on DST spring-forward days Date.now()-i*DAY yields a previous-day 23:xx key, breaking the streak early
  // Cap 3650 unified with the achievements-wall caliber (achievements.js) — one metric, one bound.
  // [w30 P3] the wall clock is INJECTED (nowTick, same precedent as chartModels.periodBounds /
  // buildHeatmap): the caller's computed nowTick refreshes across midnight, so the streak caliber
  // moves with the KPI window instead of freezing on a bare Date.now() read.
  for (let i = doneDays.has(dayKey(nowTick)) ? 0 : 1; i < 3650; i++) {
    if (doneDays.has(dayKey(+dayjs(nowTick).subtract(i, 'day').startOf('day')))) streak++
    else break
  }

  // Peak hours: 2-hour sliding window sum, take the peak. B14 (2026-10-02): the code summed 3 bins
  // with endHour=(h+3)%24 while this comment and the user-facing copy both say a 2-hour window —
  // the code was the wrong side; fixed to 2 bins with endHour=(h+2)%24 (exclusive end).
  let peak = null
  const totalFocus = cur.focusMins
  if (totalFocus >= 30) {
    let bestSum = -1; let bestH = 0
    for (let h = 0; h < 24; h++) {
      const s = cur.hourDist[h] + cur.hourDist[(h + 1) % 24]
      if (s > bestSum) { bestSum = s; bestH = h }
    }
    if (bestSum > 0) peak = { startHour: bestH, endHour: (bestH + 2) % 24, share: Math.round(bestSum / totalFocus * 100) }
  }

  const byDaySeries = map => {
    const out = []
    // [W86 F1] MM/DD labels collide when a custom range crosses a year boundary
    // (CUSTOM_MAX_DAYS=366 can span two calendar years): two different days share one label,
    // and the CSV export (buildExportRows) keys the per-day series by label — same-label days
    // merged silently. Use year-aware labels only when the range actually spans >1 calendar
    // year, so within-year charts/export keep the short MM/DD form.
    const lastDay = dayjs(dayStart(start)).add(days - 1, 'day')
    const fmt = lastDay.year() !== dayjs(start).year() ? 'YYYY/MM/DD' : 'MM/DD'
    for (let i = 0; i < days; i++) {
      const d = dayjs(start).startOf('day').add(i, 'day')
      out.push({ label: d.format(fmt), value: map.get(dayKey(+d)) || 0 })
    }
    return out
  }

  // Cross-metric: focus vs completion by day (same key space). Threshold 25 minutes = one full pomodoro counts as a "focus day".
  const dayKeys = new Set([...cur.doneByDay.keys(), ...cur.focusByDay.keys()])
  let focusNoDoneDays = 0   // had focus but no completion record (checking off tasks forgotten or fragmented focus)
  let focusDays = 0; let doneOnFocusDays = 0
  let noFocusDays = 0; let doneOnNoFocusDays = 0
  for (const k of dayKeys) {
    const f = cur.focusByDay.get(k) || 0
    const d = cur.doneByDay.get(k) || 0
    if (f >= 25) { focusDays++; doneOnFocusDays += d; if (d === 0) focusNoDoneDays++ }
    else if (d > 0) { noFocusDays++; doneOnNoFocusDays += d }
  }

  return {
    label, start, end, days,
    done: cur.done,
    added: cur.added,
    planned: cur.planned,
    doneRate: cur.planned ? cur.plannedDone / cur.planned : null,
    focusMins: cur.focusMins,
    tomatoCount: cur.tomatoCount,
    giveUps: cur.giveUps,
    doneByDay: byDaySeries(cur.doneByDay),
    focusByDay: byDaySeries(cur.focusByDay),
    hourDist: cur.hourDist,
    doneByWeekday: cur.doneByWeekday,
    focusByWeekday: cur.focusByWeekday,
    bestFocusDay: cur.bestFocusDay,
    bestDoneDay: cur.bestDoneDay,
    catFocus: topEntries(cur.catFocus),
    catDone: topEntries(cur.catDone),
    taskFocus: topEntries(cur.taskFocus),
    giveupNotes: cur.giveupNotes.slice(0, 4),
    focusNoDoneDays,
    focusDaysAvgDone: focusDays ? doneOnFocusDays / focusDays : null,
    noFocusDaysAvgDone: noFocusDays ? doneOnNoFocusDays / noFocusDays : null,
    peakHours: peak,
    baseline,
    streak
  }
}

/** Relative difference percentage (cur vs baseline daily average); returns null without a baseline; clamped to ±199% */
export function pctDiff (cur, base) {
  if (base == null || base === 0) return null
  return Math.max(-199, Math.min(199, Math.round((cur - base) / base * 100)))
}

/** Named calendar periods take priority (finalized by user); span periods remain as a supplement (internal keys, display copy in periodOptions) */
export const PERIODS = ['thisWeek', 'lastWeek', 'thisMonth', 'lastMonth', 'last7', 'last30']
/** Cap the custom span so the per-day trend series stays readable */
export const CUSTOM_MAX_DAYS = 366
