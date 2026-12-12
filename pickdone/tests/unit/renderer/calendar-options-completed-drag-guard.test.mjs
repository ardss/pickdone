/**
 * calendarOptions eventDrop / eventDragStop edge page-flip never reschedule a COMPLETED task.
 * Every drag path (CalendarView tbDrop, DayDeck drop, MatrixGrid, taskMenu, and these two
 * FullCalendar closures) carries the same `raw.complete` guard: a done chip cannot be dragged or
 * edge-flipped onto another day, while a live task still dispatches the cross-day / month move.
 * Run: node --test tests/unit/renderer/calendar-options-completed-drag-guard.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'

// getLocale() reads window.localStorage — pin the zh surface (same shim as calendar-options-callbacks)
globalThis.localStorage.setItem('appLocale', 'zh-CN')
// eventDragStart registers a document-level mousemove listener for the edge auto-nav
globalThis.document = globalThis.document || {
  addEventListener: () => {},
  removeEventListener: () => {}
}

const { buildCalendarOptions } = await import('../../../renderer/js/views/calendarOptions.js')
const dayjs = globalThis.window.dayjs

const mkSelf = (task, dispatches = []) => ({
  view: 'dayGridWeek',
  busyDays: null,
  lunarMap: {},
  fcEvents: [],
  taskById: new Map([['t1', task]]),
  $t: k => k,
  $store: { dispatch: (a, b) => { dispatches.push([a, b]) }, commit: () => {} },
  $nextTick: async fn => { if (fn) await fn() },
  markEmptyDays: () => {},
  openDayPeek: () => {},
  _dragInfo: null
})

const startOfToday = +dayjs().startOf('day')

test('eventDrop on a completed task dispatches no update', () => {
  const dispatches = []
  const self = mkSelf({ taskId: 't1', dayStart: startOfToday, complete: true }, dispatches)
  const cfg = buildCalendarOptions(self, null)
  cfg.eventDrop({
    oldEvent: { start: startOfToday },
    event: { id: 't1', start: startOfToday + 7 * 86400000 }
  })
  assert.equal(dispatches.length, 0, 'completed chip drag-to-reschedule must be a no-op')
})

test('eventDrop on a live task still dispatches the cross-day move (guard does not over-block)', () => {
  const dispatches = []
  const self = mkSelf({ taskId: 't1', dayStart: startOfToday, complete: false }, dispatches)
  const cfg = buildCalendarOptions(self, null)
  cfg.eventDrop({
    oldEvent: { start: startOfToday },
    event: { id: 't1', start: startOfToday + 7 * 86400000 }
  })
  assert.equal(dispatches.length, 1, 'live task move persists')
  assert.equal(dispatches[0][0], 'todo/updateTodoFields')
})

test('edge page-flip (eventDragStop auto-nav) on a completed task dispatches no update', () => {
  const dispatches = []
  const self = mkSelf({ taskId: 't1', dayStart: startOfToday, complete: true }, dispatches)
  const cfg = buildCalendarOptions(self, null)
  cfg.eventDragStart({ event: { id: 't1', start: startOfToday } })
  self._autoNav = 1 // simulate the edge hover timer having fired cal.next()
  cfg.eventDragStop()
  assert.equal(dispatches.length, 0, 'completed chip month shift via edge flip must be a no-op')
})

test('edge page-flip on a live task still dispatches the month move', () => {
  const dispatches = []
  const self = mkSelf({ taskId: 't1', dayStart: startOfToday, complete: false }, dispatches)
  const cfg = buildCalendarOptions(self, null)
  cfg.eventDragStart({ event: { id: 't1', start: startOfToday } })
  self._autoNav = 1
  cfg.eventDragStop()
  assert.equal(dispatches.length, 1, 'live task month shift persists')
  assert.equal(dispatches[0][0], 'todo/updateTodoFields')
})
