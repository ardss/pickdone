/**
 * The view groups, as a PURE function of (todo rows, recycle rows, settings).
 *
 * It used to be an action that COMMITTED its result into `state.todo.views`, which made the
 * groups a piece of mutable state that every writer had to remember to refresh — 32 hand-written
 * `dispatch('todo/computeViews')` calls, plus a `viewsDirty` flag and a 600ms debounce to keep
 * the rebuild from running on every keystroke. Forgetting one dispatch was a silent stale-UI bug
 * (find one: the day-rollover "hidden no-date" toggle). Nothing here needs to be stored: it is
 * derived data, so the store exposes it as a cached getter and Vue invalidates it exactly when
 * the rows it read have changed.
 *
 * The side effects the old action carried (setTodayTs / purgeExpiredRecycle) are NOT part of
 * computing views — they live in the store's `computeViews` action, which the day tick calls.
 * Grouping semantics are unchanged (this is the same code, with commit/dispatch removed).
 */
import { dayjs, DAY_MS } from '../../utils/core.js'
import { sortByMode } from '../../utils/sortMode.js'
import { getEstimate } from '../../utils/tomatoEstimate.js'
import { daysRangeTs } from './todoPendingUpserts.js'
import { showNoDateFilter, buildCalendarList } from './todoViews.js'

/** @param {{todoList: Array, recycleList: Array}} todoState @param {object} settings */
export function buildViews (todoState, settings) {
  const { expCompletedDays, expUncompletedDays, upcomingDays } = daysRangeTs(settings)
  /* Cross-midnight caliber fix (2026-11-24): the grouping basis is the REACTIVE
     store.todo.todayTimestamp (normalized to local midnight by setTodayTs), not a bare wall-clock
     read — a wall-clock read with no state dependency left Today/Yesterday/Recent answering with
     YESTERDAY's buckets after a quiet midnight until an unrelated row write (same class of bug the
     habits module fixed in habits.js reactiveTodayTs). The getter also tracks viewEpoch
     (todo.js state), which the computeViews day-tick action bumps explicitly, so both
     invalidation channels fire on rollover. Wall clock stays only as the unit-test fallback for
     plain-object todo states without a todayTimestamp field. */
  const today = todoState.todayTimestamp
    ? dayjs(todoState.todayTimestamp).startOf('day').valueOf()
    : dayjs().startOf('day').valueOf()
  const live = todoState.todoList.filter(t => !t.delete)

  const recentExpiredCompleted = []
  const recentExpiredUncompleted = []
  const todayList = []
  const tomorrowList = []
  const after2List = []
  const upcomingList = []
  const noDateList = []
  const todayDoneList = []
  // Round-3 perf (ux-perf-finding-10): precompute TodayXView's two groups here (sorted later
  // with the exact comparator the view used inline: dayStart, then todoTime). x-next = today +
  // ALL overdue uncompleted (UNCAPPED — cannot reuse recent.expiredUncompleted); x-open = the
  // no-date uncompleted set, always shown (unlike recent.noDate, gated by showNoDate).
  const todayXNext = []

  live.forEach(t => {
    const ds = t.dayStart
    // Review P3 (2026-09-22): NaN dayStart (corrupted date parse) must degrade to the no-date
    // bucket — NaN is falsy but previously still slipped into the `t.dayStart &&` checks below
    // inconsistently; normalize once so the bucketing and comparators stay total.
    const dsNum = (typeof ds === 'number' && Number.isFinite(ds)) ? ds : 0
    if (!dsNum) {
      // Completed no-date tasks go into "today completed" (otherwise completing one makes it vanish from the today page with no way to un-complete in place)
      if (t.complete) {
        const ct = t.completedAt || t.updateTime || 0
        if (ct >= today && ct < +dayjs(today).add(1, 'day')) todayDoneList.push(t)
        else noDateList.push(t)
      } else {
        noDateList.push(t)
      }
      return
    }
    if (t.complete) {
      // "Today completed" groups by completion time (completedAt, falling back to updateTime), not the original due date:
      // a task due yesterday but completed today belongs in today completed (where it can be un-completed), not vanished into history
      const ct = t.completedAt || t.updateTime || 0
      if (ct >= today && ct < +dayjs(today).add(1, 'day')) todayDoneList.push(t)
      return
    }
    const diff = Math.round((dsNum - today) / DAY_MS)
    if (diff < 0) {
      if (-diff <= expUncompletedDays) recentExpiredUncompleted.push(t)
      todayXNext.push(t)
    } else if (diff === 0) { todayList.push(t); todayXNext.push(t) } else if (diff === 1) tomorrowList.push(t)
    else if (diff === 2) after2List.push(t)
    else if (diff <= upcomingDays) upcomingList.push(t)
  })

  // Expired completed: overdue tasks completed within the last N days (counted by completion time completedAt).
  // D5 (2026-09-20): exclude tasks already in todayDoneList — an overdue task completed TODAY landed in
  // both groups (grouping is by completion time in one loop and by due date in the other), showing once
  // in "today done" and again in "recent expired completed" (double un-complete entries).
  const completedCutoff = +dayjs(today).subtract(expCompletedDays, 'day')
  const todayDoneIds = new Set(todayDoneList.map(t => t.taskId))
  live.forEach(t => {
    const doneTs = t.completedAt || t.updateTime || 0
    // D14-B11 (2026-10-01): no-date completed tasks used to fall out of every grouped surface at
    // day+1 — the first loop drops them from todayDoneList once completedAt is yesterday, then this
    // loop's `t.dayStart &&` excluded them from the expired bucket, while recent.noDate/todoBox
    // filter `!t.complete`. Give the no-date path the same bucket treatment the dated path got:
    // a no-date completion inside the window lands in recentExpiredCompleted (dayStart 0 sorts it
    // first; consumers render it like any row in the group) instead of vanishing outside the
    // uncapped global completed list.
    // Due-today fix (2026-10-09): the strict `t.dayStart < today` also dropped a task DUE TODAY
    // whose completedAt is already yesterday — loop 1 files it in todayDoneList by completion time
    // only when completedAt >= today, then returns, and loop 2's strict bound excluded its due
    // date, so the row vanished from every grouped surface. Relax to `<= today` (root cause: the
    // due-date bound mirrored loop 1's completion-time window instead of "expired or due-today
    // completions outside todayDoneList"). No double-listing: todayDoneIds still excludes anything
    // loop 1 kept, and a due-today task completed TODAY goes to todayDoneList via loop 1.
    if (t.complete && (!t.dayStart || t.dayStart <= today) && doneTs >= completedCutoff && !todayDoneIds.has(t.taskId)) {
      recentExpiredCompleted.push(t)
    }
  })

  const completedList = live.filter(t => t.complete)
    .sort((a, b) => (b.completedAt || b.updateTime || 0) - (a.completedAt || a.updateTime || 0))

  // Todo box: no-date incomplete
  let box = noDateList.filter(t => !t.complete)
  const todayXOpen = box.slice() // TodayX "Unscheduled" group: same set, unsorted, no category filter (TodayX always shows it)
  if (settings.todoBoxCategoryId !== -1) box = box.filter(t => t.categoryId === settings.todoBoxCategoryId)
  const dir = settings.todoBoxSortOrder === 'asc' ? 1 : -1
  // Review P3 (2026-09-22): NaN-safe comparators — a NaN createTime/todoTime used to make the
  // subtraction comparator return NaN (implementation-defined order); missing numbers now fall
  // back to 0 so rows keep a deterministic position instead of reshuffling every recompute.
  const tsOf = t => (typeof t.createTime === 'number' && Number.isFinite(t.createTime)) ? t.createTime : 0
  box.sort((a, b) => {
    switch (settings.todoBoxSortMethod) {
      // [J3 2026-10-22] 'due' removed: the box holds only undated rows, so the old case sorted by
      // orphaned drifted todoTime (a state DB hydration never produces for dayStart 0) and for the
      // normal population merely duplicated the created sort. A legacy persisted 'due' now falls
      // to the default (createTime) — same order users ever actually saw, honestly labeled.
      case 'difficulty': return (getEstimate(a.taskId) - getEstimate(b.taskId)) * dir // Difficulty retired: by estimated workload = estimated tomatoes
      default: return (tsOf(a) - tsOf(b)) * dir
    }
  })

  // Sort mode: stable-key normalization + comparator extracted to utils/sortMode.js (pure function, unit-testable)
  const applySort = arr => sortByMode(arr, settings.sortMode)

  // w21 P3: the "yesterday's unfinished" filter used to compare dayStart strictly (===) against
  // startOf-day-1 while the main loop above buckets with the coarse round((dayStart-today)/DAY_MS).
  // A clock-drifted dayStart a few hours off midnight rounds to -1 in the loop but fails === here
  // (or vice versa: rounds to -2 yet equals day-1 exactly at a DST boundary), so the row silently
  // switched groups or dropped out between surfaces. Use the SAME coarse diff caliber as the loop.
  const yesterday = live.filter(t => {
    if (t.complete) return false
    const dsNum = (typeof t.dayStart === 'number' && Number.isFinite(t.dayStart)) ? t.dayStart : 0
    return Math.round((dsNum - today) / DAY_MS) === -1
  })

  // W80-F2 P1: these two groups admit rows via loop 2's `!t.dayStart || t.dayStart <= today`
  // (dayStart may be undefined/NaN/0 — the documented no-date admission path above), so the raw
  // `a.dayStart - b.dayStart` subtraction returned NaN for those rows (implementation-defined
  // order, reshuffling on every recompute — the exact bug class the P3 caliber at the top of this
  // file documents). Same dsNum normalization as the bucketing loop keeps the comparator total.
  const dsOf = t => (typeof t.dayStart === 'number' && Number.isFinite(t.dayStart)) ? t.dayStart : 0
  return {
    recent: {
      expiredCompleted: recentExpiredCompleted.sort((a, b) => dsOf(a) - dsOf(b)),
      expiredUncompleted: recentExpiredUncompleted.sort((a, b) => dsOf(a) - dsOf(b)),
      today: applySort(todayList),
      tomorrow: tomorrowList,
      dayAfterTomorrow: after2List,
      upcoming: upcomingList,
      noDate: showNoDateFilter(noDateList.filter(t => !t.complete), settings)
    },

    todayTodoList: applySort(todayList),
    // [w19 NaN-guard] same ||0 fallback caliber as the Review-P3 comparators above — the array
    // itself only ever holds rows with a finite numeric dayStart (the dsNum gate), but a drifted
    // NaN todoTime made the second subtraction return NaN (implementation-defined order).
    todayXNext: todayXNext.sort((x, y) => ((x.dayStart || 0) - (y.dayStart || 0)) || ((x.todoTime || 0) - (y.todoTime || 0))),
    todayXOpen,
    // Completed-group sort matches the grouping basis (completedAt first, avoiding sort misplacement when editing after completion)
    // [nan-comparator fix] same ||0 fallback as the Review-P3 (2026-09-22) comparators above —
    // a completed row with NaN completedAt/updateTime made this subtraction return NaN
    // (implementation-defined order, rows reshuffling every recompute); recycleBin had the
    // same gap on deletedAt/updateTime.
    todayDoneList: todayDoneList.sort((a, b) => (b.completedAt || b.updateTime || 0) - (a.completedAt || a.updateTime || 0)),
    yesterdayTodoList: yesterday,
    calendar: buildCalendarList(live),
    todoBox: box,
    todoBoxCount: box.length, // Same source as box above (category filter/sort share one chain); previously computed independently here too — fixing one but not the other made the number and list disagree
    completed: completedList,
    recycleBin: [...todoState.recycleList].sort((a, b) => (b.deletedAt || b.updateTime || 0) - (a.deletedAt || a.updateTime || 0))
  }
}
