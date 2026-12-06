/**
 * Shared Pomodoro Focus & Workload Capacity Engine (Single Source of Truth for Mobile & Web,
 * aligned with Desktop's Pause/Resume + Task-vs-Workload capacity model).
 *
 * Pure ESM state helpers — zero DOM/framework dependencies.
 */

export const DEFAULT_FOCUS_MINUTES = 25
export const DEFAULT_BREAK_MINUTES = 5
export const DEFAULT_DAILY_CAPACITY = 8

export function createPomodoroState (opts = {}) {
  const focusMin = Math.max(1, Number(opts.focusMinutes) || DEFAULT_FOCUS_MINUTES)
  const breakMin = Math.max(1, Number(opts.breakMinutes) || DEFAULT_BREAK_MINUTES)
  return {
    phase: 'idle', // 'idle' | 'focus' | 'paused' | 'break'
    pausedFrom: null, // 'focus' | 'break' | null
    taskId: null,
    taskTitle: '',
    focusMinutes: focusMin,
    breakMinutes: breakMin,
    totalSeconds: focusMin * 60,
    remainingSeconds: focusMin * 60,
    startedAt: 0,
    completedToday: 0
  }
}

export function startFocus (state, { taskId = null, taskTitle = '', now = Date.now() } = {}) {
  const totalSeconds = (state.focusMinutes || DEFAULT_FOCUS_MINUTES) * 60
  return {
    ...state,
    phase: 'focus',
    pausedFrom: null,
    taskId,
    taskTitle,
    totalSeconds,
    remainingSeconds: totalSeconds,
    startedAt: now
  }
}

export function pauseTimer (state) {
  if (state.phase !== 'focus' && state.phase !== 'break') return state
  return { ...state, phase: 'paused', pausedFrom: state.phase }
}

export function resumeTimer (state) {
  if (state.phase !== 'paused') return state
  return { ...state, phase: state.pausedFrom || 'focus', pausedFrom: null }
}

export function abandonTimer (state) {
  const totalSeconds = (state.focusMinutes || DEFAULT_FOCUS_MINUTES) * 60
  return {
    ...state,
    phase: 'idle',
    pausedFrom: null,
    totalSeconds,
    remainingSeconds: totalSeconds,
    startedAt: 0
  }
}

export function tickTimer (state, deltaSeconds = 1, now = Date.now()) {
  if (state.phase !== 'focus' && state.phase !== 'break') {
    return { state, completedEpisode: null }
  }
  const nextRem = Math.max(0, state.remainingSeconds - Math.max(1, deltaSeconds))
  if (nextRem > 0) {
    return { state: { ...state, remainingSeconds: nextRem }, completedEpisode: null }
  }
  if (state.phase === 'focus') {
    const breakSec = (state.breakMinutes || DEFAULT_BREAK_MINUTES) * 60
    const completedEpisode = {
      taskId: state.taskId,
      startedAt: state.startedAt || (now - state.totalSeconds * 1000),
      endedAt: now,
      focusMinutes: state.focusMinutes,
      succeed: true
    }
    return {
      state: {
        ...state,
        phase: 'break',
        pausedFrom: null,
        totalSeconds: breakSec,
        remainingSeconds: breakSec,
        completedToday: (state.completedToday || 0) + 1
      },
      completedEpisode
    }
  }
  // Break finished -> return to idle
  const focusSec = (state.focusMinutes || DEFAULT_FOCUS_MINUTES) * 60
  return {
    state: {
      ...state,
      phase: 'idle',
      pausedFrom: null,
      totalSeconds: focusSec,
      remainingSeconds: focusSec,
      startedAt: 0
    },
    completedEpisode: null
  }
}

export function formatClock (seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0))
  const mm = String(Math.floor(s / 60)).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  return `${mm}:${ss}`
}

/**
 * Compute daily Task vs Workload capacity metrics (estimated pomodoros vs daily budget).
 * Tasks without an explicit estimate count as 1 unit only when `assumeUnitWhenUnset` is true;
 * otherwise only estimated tasks contribute to `plannedUnits` while `unestimatedCount` is tracked.
 */
export function computeWorkloadSummary (tasks = [], dailyCapacity = DEFAULT_DAILY_CAPACITY) {
  const cap = Math.max(1, Number(dailyCapacity) || DEFAULT_DAILY_CAPACITY)
  let totalTasks = 0
  let completedTasks = 0
  let plannedUnits = 0
  let completedUnits = 0
  let unestimatedOpen = 0

  for (const t of tasks) {
    if (!t || t.deleted || t.delete) continue
    totalTasks += 1
    const est = Math.max(0, Number(t.estimate) || 0)
    const done = !!t.complete
    if (done) {
      completedTasks += 1
      completedUnits += est > 0 ? est : 0
    } else if (est === 0) {
      unestimatedOpen += 1
    }
    plannedUnits += est
  }

  const remainingUnits = Math.max(0, plannedUnits - completedUnits)
  return {
    capacity: cap,
    totalTasks,
    completedTasks,
    plannedUnits,
    completedUnits,
    remainingUnits,
    unestimatedOpen,
    overloaded: plannedUnits > cap,
    overloadBy: Math.max(0, plannedUnits - cap),
    utilizationPct: Math.min(200, Math.round((plannedUnits / cap) * 100))
  }
}
