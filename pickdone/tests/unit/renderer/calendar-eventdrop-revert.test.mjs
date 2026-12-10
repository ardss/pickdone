/**
 * Regression test: calendarOptions eventDrop must call info.revert() before early-returning
 * for missing or completed tasks so FullCalendar's optimistic DOM move is reverted.
 *
 * Run: node --test tests/unit/renderer/calendar-eventdrop-revert.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'

globalThis.localStorage.setItem('appLocale', 'zh-CN')
globalThis.document = globalThis.document || {
  addEventListener: () => {},
  removeEventListener: () => {}
}

const { buildCalendarOptions } = await import('../../../renderer/js/views/calendarOptions.js')
const dayjs = globalThis.window.dayjs
const startOfToday = +dayjs().startOf('day')

const mkSelf = (entries, dispatches = []) => ({
  view: 'dayGridWeek',
  busyDays: null,
  lunarMap: {},
  fcEvents: [],
  taskById: new Map(entries),
  $t: k => k,
  $store: { dispatch: (a, b) => { dispatches.push([a, b]) }, commit: () => {} },
  $nextTick: async fn => { if (fn) await fn() },
  markEmptyDays: () => {},
  openDayPeek: () => {},
  _dragInfo: null
})

test('eventDrop calls info.revert() when the dragged task is missing from taskById', () => {
  const dispatches = []
  const self = mkSelf([], dispatches)
  const cfg = buildCalendarOptions(self, null)
  let reverted = 0
  cfg.eventDrop({
    oldEvent: { start: startOfToday },
    event: { id: 'missing-id', start: startOfToday + 86400000 },
    revert: () => { reverted++ }
  })
  assert.equal(reverted, 1, 'info.revert() must be called for missing task')
  assert.equal(dispatches.length, 0)
})

test('eventDrop calls info.revert() when the dragged task is completed', () => {
  const dispatches = []
  const self = mkSelf([['t1', { taskId: 't1', dayStart: startOfToday, complete: true }]], dispatches)
  const cfg = buildCalendarOptions(self, null)
  let reverted = 0
  cfg.eventDrop({
    oldEvent: { start: startOfToday },
    event: { id: 't1', start: startOfToday + 86400000 },
    revert: () => { reverted++ }
  })
  assert.equal(reverted, 1, 'info.revert() must be called for completed task')
  assert.equal(dispatches.length, 0)
})

test('eventDrop does not call info.revert() for a valid live task drop', () => {
  const dispatches = []
  const self = mkSelf([['t1', { taskId: 't1', dayStart: startOfToday, complete: false }]], dispatches)
  const cfg = buildCalendarOptions(self, null)
  let reverted = 0
  cfg.eventDrop({
    oldEvent: { start: startOfToday },
    event: { id: 't1', start: startOfToday + 86400000 },
    revert: () => { reverted++ }
  })
  assert.equal(reverted, 0, 'live task drop must not revert')
  assert.equal(dispatches.length, 1)
})
