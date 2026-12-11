/**
 * [pomodoro-engine] shared/cross-platform/pomodoro-engine.mjs — the shared focus timer and
 * daily-capacity model used by the mobile/web clients (single source of truth aligned with
 * the desktop tomato engine).
 *
 * The desktop round-trip test (tests/integration/cross-platform/cross-platform.core.test.mjs
 * "shared pomodoro engine supports pause/resume...") covers the happy path; this file pins the
 * uncovered pieces: config fallbacks for bad input, guard identities (pause/resume on wrong
 * phase return the SAME state), abandon, the focus->break and break->idle transitions with the
 * startedAt fallback, clock formatting clamps, and the workload-summary boundary math.
 *
 * Run: node --test tests/unit/shared/cross-platform-pomodoro-engine.test.mjs
 */
import { test, describe } from 'vitest'
import assert from 'node:assert/strict'

import {
  DEFAULT_FOCUS_MINUTES,
  DEFAULT_BREAK_MINUTES,
  DEFAULT_DAILY_CAPACITY,
  createPomodoroState,
  startFocus,
  pauseTimer,
  resumeTimer,
  abandonTimer,
  tickTimer,
  formatClock,
  computeWorkloadSummary
} from '../../../shared/cross-platform/pomodoro-engine.mjs'

describe('createPomodoroState defaults and garbage-input fallbacks', () => {
  test('without options the state is the 25/5 idle shape', () => {
    assert.deepEqual(createPomodoroState(), {
      phase: 'idle',
      pausedFrom: null,
      taskId: null,
      taskTitle: '',
      focusMinutes: DEFAULT_FOCUS_MINUTES,
      breakMinutes: DEFAULT_BREAK_MINUTES,
      totalSeconds: 25 * 60,
      remainingSeconds: 25 * 60,
      startedAt: 0,
      completedToday: 0
    })
    assert.equal(DEFAULT_DAILY_CAPACITY, 8)
  })

  test('explicit minutes scale the timers; falsy/junk values fall back to the defaults, negatives clamp to the 1-minute floor', () => {
    assert.equal(createPomodoroState({ focusMinutes: 50, breakMinutes: 10 }).totalSeconds, 3000)
    assert.equal(createPomodoroState({ focusMinutes: 50, breakMinutes: 10 }).breakMinutes, 10)
    // falsy or non-numeric input falls back to the default (Number()||DEFAULT)
    for (const junk of [0, NaN, null, 'abc', undefined]) {
      const s = createPomodoroState({ focusMinutes: junk, breakMinutes: junk })
      assert.equal(s.focusMinutes, DEFAULT_FOCUS_MINUTES, 'focus fallback for ' + String(junk))
      assert.equal(s.breakMinutes, DEFAULT_BREAK_MINUTES, 'break fallback for ' + String(junk))
    }
    // a NEGATIVE number is truthy, so it survives the || and hits the Math.max(1, ...) floor
    assert.equal(createPomodoroState({ focusMinutes: -3, breakMinutes: -5 }).focusMinutes, 1)
    assert.equal(createPomodoroState({ focusMinutes: -3, breakMinutes: -5 }).breakMinutes, 1)
    assert.equal(createPomodoroState({ focusMinutes: 0.2, breakMinutes: 0.4 }).focusMinutes, 1)
    assert.equal(createPomodoroState({ focusMinutes: 0.2, breakMinutes: 0.4 }).breakMinutes, 1)
  })
})

describe('start / pause / resume / abandon state machine', () => {
  const base = createPomodoroState({ focusMinutes: 25, breakMinutes: 5 })

  test('startFocus arms the focus phase with the task identity and the caller clock', () => {
    const s = startFocus(base, { taskId: 't9', taskTitle: 'Write tests', now: 123456 })
    assert.equal(s.phase, 'focus')
    assert.equal(s.pausedFrom, null)
    assert.equal(s.taskId, 't9')
    assert.equal(s.taskTitle, 'Write tests')
    assert.equal(s.startedAt, 123456)
    assert.equal(s.totalSeconds, 1500)
    assert.equal(s.remainingSeconds, 1500)
    assert.equal(s.completedToday, base.completedToday, 'the daily counter is not reset by a start')
  })

  test('startFocus on a state with a broken focusMinutes falls back to the 25-minute default', () => {
    const broken = { ...base, focusMinutes: 0 }
    assert.equal(startFocus(broken, {}).totalSeconds, 25 * 60)
  })

  test('pause is a no-op outside focus/break — the SAME state object comes back', () => {
    assert.equal(pauseTimer(base), base, 'pausing an idle timer changes nothing')
    const paused = { ...base, phase: 'paused', pausedFrom: 'focus' }
    assert.equal(pauseTimer(paused), paused, 'pausing an already-paused timer changes nothing')
  })

  test('pause from focus and from break remembers which phase to restore', () => {
    const fromFocus = pauseTimer(startFocus(base, {}))
    assert.equal(fromFocus.phase, 'paused')
    assert.equal(fromFocus.pausedFrom, 'focus')
    const inBreak = { ...startFocus(base, {}), phase: 'break', remainingSeconds: 300, totalSeconds: 300 }
    const fromBreak = pauseTimer(inBreak)
    assert.equal(fromBreak.phase, 'paused')
    assert.equal(fromBreak.pausedFrom, 'break')
  })

  test('resume outside paused is a no-op; resume restores the latched phase and clears the latch', () => {
    const focus = startFocus(base, {})
    assert.equal(resumeTimer(focus), focus, 'resuming a running focus timer changes nothing')
    const idle = createPomodoroState()
    assert.equal(resumeTimer(idle), idle)
    const paused = pauseTimer(focus)
    const resumed = resumeTimer(paused)
    assert.equal(resumed.phase, 'focus')
    assert.equal(resumed.pausedFrom, null)
    // a paused BREAK restores to break, not focus
    const pausedBreak = { ...paused, pausedFrom: 'break' }
    assert.equal(resumeTimer(pausedBreak).phase, 'break')
    // a corrupted latch (pausedFrom null) restores to focus
    assert.equal(resumeTimer({ ...paused, pausedFrom: null }).phase, 'focus')
  })

  test('abandon resets to idle with a fresh full focus budget', () => {
    const running = startFocus(base, { taskId: 't1' })
    const mid = tickTimer(running, 500).state
    const abandoned = abandonTimer(mid)
    assert.equal(abandoned.phase, 'idle')
    assert.equal(abandoned.pausedFrom, null)
    assert.equal(abandoned.taskId, 't1', 'abandon keeps the task label for the episode record')
    assert.equal(abandoned.totalSeconds, 1500)
    assert.equal(abandoned.remainingSeconds, 1500)
    assert.equal(abandoned.startedAt, 0)
    assert.equal(abandonTimer({ ...base, focusMinutes: 0 }).totalSeconds, 25 * 60, 'a broken focusMinutes falls back')
  })
})

describe('tickTimer transitions', () => {
  const base = createPomodoroState({ focusMinutes: 25, breakMinutes: 5 })

  test('ticking outside focus/break yields the same state and no episode', () => {
    assert.deepEqual(tickTimer(base, 10), { state: base, completedEpisode: null })
    const paused = pauseTimer(startFocus(base, {}))
    assert.deepEqual(tickTimer(paused, 10), { state: paused, completedEpisode: null })
  })

  test('a plain tick decrements the remaining seconds (at least one per tick)', () => {
    const running = startFocus(base, { taskId: 't1', now: 1000 })
    const t1 = tickTimer(running, 1).state
    assert.equal(t1.remainingSeconds, 1499)
    assert.equal(t1.phase, 'focus')
    // zero/negative deltas still advance by one second — the timer never stalls
    assert.equal(tickTimer(running, 0).state.remainingSeconds, 1499)
    assert.equal(tickTimer(running, -50).state.remainingSeconds, 1499)
  })

  test('a focus tick on a hand-built state without breakMinutes falls back to the 5-minute break', () => {
    const corrupted = { ...startFocus(base, { taskId: 't1', now: 1000 }), breakMinutes: 0 }
    const { state } = tickTimer(corrupted, 2000, 102000)
    assert.equal(state.phase, 'break')
    assert.equal(state.totalSeconds, DEFAULT_BREAK_MINUTES * 60, 'break budget falls back to the default, not 0')
    assert.equal(state.remainingSeconds, DEFAULT_BREAK_MINUTES * 60)
  })

  test('a break tick on a hand-built state without focusMinutes falls back to the 25-minute focus budget', () => {
    const corrupted = { ...startFocus(base, {}), phase: 'break', breakMinutes: 5, focusMinutes: 0, totalSeconds: 300, remainingSeconds: 1 }
    const { state } = tickTimer(corrupted, 5, 12345)
    assert.equal(state.phase, 'idle')
    assert.equal(state.totalSeconds, DEFAULT_FOCUS_MINUTES * 60, 'the restored focus budget falls back to the default')
    assert.equal(state.remainingSeconds, DEFAULT_FOCUS_MINUTES * 60)
  })

  test('a focus tick that crosses zero opens the break, counts the episode and keeps the task label', () => {
    const running = startFocus(base, { taskId: 't1', taskTitle: 'x', now: 1000 })
    const { state, completedEpisode } = tickTimer(running, 2000, 102000)
    assert.equal(state.phase, 'break')
    assert.equal(state.pausedFrom, null)
    assert.equal(state.totalSeconds, 300)
    assert.equal(state.remainingSeconds, 300)
    assert.equal(state.completedToday, 1)
    assert.deepEqual(completedEpisode, {
      taskId: 't1',
      startedAt: 1000,
      endedAt: 102000,
      focusMinutes: 25,
      succeed: true
    })
  })

  test('a focus tick on a state without startedAt reconstructs the episode start from the clock', () => {
    const drifting = { ...startFocus(base, { taskId: 't2' }), startedAt: 0 }
    const { completedEpisode } = tickTimer(drifting, 10_000, 50_000)
    assert.equal(completedEpisode.startedAt, 50_000 - 1500 * 1000, 'startedAt fallback: now - totalSeconds*1000')
    assert.equal(completedEpisode.succeed, true)
  })

  test('the daily counter accumulates across episodes', () => {
    const midDay = { ...startFocus(base, { taskId: 't1' }), completedToday: 4, phase: 'focus' }
    const { state } = tickTimer(midDay, 1500, 999)
    assert.equal(state.completedToday, 5)
    assert.equal(state.phase, 'break')
  })

  test('a break tick that crosses zero returns to idle with a fresh focus budget', () => {
    const inBreak = { ...startFocus(base, {}), phase: 'break', totalSeconds: 300, remainingSeconds: 1, completedToday: 2 }
    const { state, completedEpisode } = tickTimer(inBreak, 5, 12345)
    assert.equal(state.phase, 'idle')
    assert.equal(state.pausedFrom, null)
    assert.equal(state.totalSeconds, 1500)
    assert.equal(state.remainingSeconds, 1500)
    assert.equal(state.startedAt, 0)
    assert.equal(completedEpisode, null, 'finishing a break is not a focus episode')
  })
})

describe('formatClock', () => {
  test('mm:ss with zero padding, clamped to sane input', () => {
    assert.equal(formatClock(0), '00:00')
    assert.equal(formatClock(59), '00:59')
    assert.equal(formatClock(60), '01:00')
    assert.equal(formatClock(65), '01:05')
    assert.equal(formatClock(5999), '99:59')
    assert.equal(formatClock(1500), '25:00')
  })

  test('junk input clamps to 00:00 instead of NaN:00', () => {
    assert.equal(formatClock(-5), '00:00')
    assert.equal(formatClock(NaN), '00:00')
    assert.equal(formatClock(undefined), '00:00')
    assert.equal(formatClock('not a number'), '00:00')
    // fractional seconds floor before formatting
    assert.equal(formatClock(65.9), '01:05')
  })
})

describe('computeWorkloadSummary', () => {
  test('counts planned vs completed units against the capacity and flags overload', () => {
    const tasks = [
      { id: 'a', estimate: 2 },
      { id: 'b', estimate: 3, complete: true },
      { id: 'c' }, // open, unestimated
      { id: 'd', estimate: 0, complete: true } // done without an estimate
    ]
    const s = computeWorkloadSummary(tasks, 5)
    assert.deepEqual(s, {
      capacity: 5,
      totalTasks: 4,
      completedTasks: 2,
      plannedUnits: 5,
      completedUnits: 3,
      remainingUnits: 2,
      unestimatedOpen: 1,
      overloaded: false,
      overloadBy: 0,
      utilizationPct: 100
    })
  })

  test('deleted tasks (either flag spelling) never enter the counts', () => {
    const s = computeWorkloadSummary([
      { id: 'x', estimate: 4, deleted: 1 },
      { id: 'y', estimate: 4, delete: 1 },
      { id: 'z', estimate: 1 }
    ], 8)
    assert.equal(s.totalTasks, 1)
    assert.equal(s.plannedUnits, 1)
    assert.equal(s.overloaded, false)
  })

  test('overload math: planned beyond capacity reports the overshoot and clamps the chart at 200%', () => {
    const s = computeWorkloadSummary([{ id: 'big', estimate: 40 }], 8)
    assert.equal(s.overloaded, true)
    assert.equal(s.overloadBy, 32)
    assert.equal(s.utilizationPct, 200, 'the utilization bar never exceeds 200%')
    assert.equal(s.remainingUnits, 40)
  })

  test('remaining units never go negative even when completed units exceed the plan', () => {
    const s = computeWorkloadSummary([{ id: 'a', estimate: 1, complete: true }, { id: 'b', estimate: 0, complete: true }], 8)
    assert.equal(s.completedUnits, 1)
    assert.equal(s.remainingUnits, 0, 'Math.max(0, ...) floors the remainder')
    assert.equal(s.unestimatedOpen, 0, 'completed unestimated tasks are not "open"')
  })

  test('string estimates and stringy capacity are coerced like the JSON transport delivers them', () => {
    const s = computeWorkloadSummary([{ id: 'a', estimate: '3' }, { id: 'b', estimate: 'junk' }], '4')
    assert.equal(s.capacity, 4)
    assert.equal(s.plannedUnits, 3, '"junk" coerces to 0 via Number()||0')
    assert.equal(s.utilizationPct, 75)
  })

  test('capacity fallbacks: falsy/junk capacity uses the 8-pomodoro default; negatives and sub-1 clamp to 1', () => {
    for (const cap of [undefined, 0, NaN, 'nope']) {
      assert.equal(computeWorkloadSummary([], cap).capacity, DEFAULT_DAILY_CAPACITY, 'fallback for ' + String(cap))
    }
    assert.equal(computeWorkloadSummary([], -2).capacity, 1, 'a negative number is truthy: it reaches the max(1, ...) floor')
    assert.equal(computeWorkloadSummary([], 0.5).capacity, 1)
    assert.equal(computeWorkloadSummary([], 1).capacity, 1)
  })

  test('empty input (and null/undefined task slots) produce an empty, non-overloaded summary', () => {
    const s = computeWorkloadSummary([])
    assert.deepEqual(s, {
      capacity: 8, totalTasks: 0, completedTasks: 0, plannedUnits: 0, completedUnits: 0,
      remainingUnits: 0, unestimatedOpen: 0, overloaded: false, overloadBy: 0, utilizationPct: 0
    })
    const withHoles = computeWorkloadSummary([null, undefined, { id: 'a', estimate: 1 }], 8)
    assert.equal(withHoles.totalTasks, 1, 'null task slots are skipped, not crashes')
  })
})
