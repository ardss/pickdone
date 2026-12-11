/**
 * taskMenu manual backfill: when the midnight clamp fires (requested minutes exceed those
 * elapsed since 00:00), the record's focusDuration is booked from the ACTUAL [startTs, endTime]
 * window — never the requested duration, which would leave phantom minutes past the wall clock in
 * stats/timeline. Without the clamp the requested duration is kept.
 *
 * Run: node --test tests/unit/renderer/taskmenu-backfill-books-clamped-duration.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'
const dayjs = (await import('dayjs')).default
const { buildTaskMenu } = await import('../../../renderer/js/utils/taskMenu.js')

function runBackfill (min) {
  const committed = []
  const toasts = []
  const vm = {
    $store: {
      state: { tomato: { tomatoRecordList: [] }, todo: { todoList: [] } },
      commit: (type, payload) => committed.push({ type, payload })
    },
    $message: {
      error: m => toasts.push(['error', m]),
      success: m => toasts.push(['success', m]),
      warning: m => toasts.push(['warning', m])
    },
    $prompt: (msg, title, opts) => Promise.resolve({ value: String(min) }),
    $t: k => k
  }
  const t = { taskId: 'task-1', taskContent: 'Write report', complete: false, tomato: true, estimate: 1 }
  const menu = buildTaskMenu(vm, t, { tomato: true })
  const item = menu.find(i => i.fn && i.label === 'statsG.DayRail.manualAdd')
  assert.ok(item, 'manual backfill menu item present')
  item.fn()
  // $prompt is promise-based; flush the then-chain
  return new Promise(resolve => setTimeout(() => resolve(committed), 0))
}

test('backfill past midnight-clamp books focusDuration from the real clamped window', async () => {
  // the midnight clamp only fires when the requested window reaches past 00:00 into the future,
  // i.e. early in the day — pin the wall clock to 06:00 today so 600 requested minutes (> 360
  // elapsed) trigger it regardless of when the suite runs
  const realNow = Date.now
  const fakeNow = +dayjs().startOf('day') + 360 * 60000 // 06:00
  Date.now = () => fakeNow
  try {
    const committed = await runBackfill(600) // 10h requested, only 6h elapsed since midnight
    const rec = committed.find(c => c.type === 'tomato/addRecord')
    assert.ok(rec, 'record committed')
    const { endTime, focusDuration } = rec.payload
    const startTs = +dayjs().startOf('day')
    assert.ok(endTime <= fakeNow, 'endTime not in the future')
    const realMin = Math.round((endTime - startTs) / 60000)
    assert.equal(focusDuration, realMin, 'focusDuration equals the actual booked window, not the requested 600')
    assert.equal(realMin, 360, 'clamped window is exactly the 00:00..06:00 span')
  } finally {
    Date.now = realNow
  }
})

test('backfill without the midnight clamp keeps the requested duration', async () => {
  // pinned to 12:00: on the real clock this read 00:01 just after a date change and the clamp
  // cut the 25 requested minutes to the 2 that had elapsed since midnight
  const realNow = Date.now
  Date.now = () => +dayjs().startOf('day') + 720 * 60000
  try {
    const committed = await runBackfill(25)
    const rec = committed.find(c => c.type === 'tomato/addRecord')
    assert.ok(rec, 'record committed')
    assert.equal(rec.payload.focusDuration, 25, 'clamp-free request books exactly the requested minutes')
  } finally {
    Date.now = realNow
  }
})
