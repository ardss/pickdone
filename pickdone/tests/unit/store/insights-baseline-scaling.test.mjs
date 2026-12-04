/**
 * Regression test: insights.js must scale daily-average baseline metrics by m.days
 * before comparing against multi-day period totals (matching reviewRows.js / csv.js).
 *
 * Run: node --test tests/unit/store/insights-baseline-scaling.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { composeReview } from '../../../renderer/js/views/statistics/insights.js'

const makeWeekMetrics = (over = {}) => Object.assign({
  label: 'This week',
  days: 7,
  done: 14,
  added: 14,
  focusMins: 350,
  tomatoCount: 14,
  giveUps: 0,
  planned: 14,
  doneRate: 1.0,
  doneByDay: [],
  hourDist: [],
  peakHours: null,
  catFocus: [],
  taskFocus: [],
  giveupNotes: [],
  focusNoDoneDays: 0,
  focusDaysAvgDone: null,
  noFocusDaysAvgDone: null,
  streak: 0,
  // Daily averages from metrics.js: 50 mins/day * 7 = 350, 2 done/day * 7 = 14
  baseline: { hasHistory: true, focus: 50, done: 2, giveUps: 0.5, doneRate: 1.0 }
}, over)

test('flat 7-day week against equal daily-average baseline produces no false delta insights or headline tone', () => {
  const res = composeReview(makeWeekMetrics())
  assert.equal(res.insights.find(i => i.id === 'focus-delta'), undefined)
  assert.equal(res.insights.find(i => i.id === 'done-delta'), undefined)
  assert.equal(res.insights.find(i => i.id === 'giveup-spike'), undefined)
  assert.equal(res.headline.toneKey, null)
})

test('genuine +25% 7-day focus and done deltas compute against scaled period baseline', () => {
  // 50 * 7 = 350 -> 438 (+25%); 2 * 7 = 14 -> 18 (+29%)
  const res = composeReview(makeWeekMetrics({ focusMins: 438, done: 18 }))
  const focusIns = res.insights.find(i => i.id === 'focus-delta')
  const doneIns = res.insights.find(i => i.id === 'done-delta')
  assert.ok(focusIns && focusIns.mainKey.endsWith('focusDeltaUp'))
  assert.equal(focusIns.mainParams.d, 25)
  assert.ok(doneIns && doneIns.mainKey.endsWith('doneDeltaUp'))
  assert.equal(doneIns.mainParams.d, 29)
  assert.ok(res.headline.toneKey && res.headline.toneKey.endsWith('headlineMore'))
})

test('giveup-spike compares period giveUps against daily-average baseline * days', () => {
  // Daily avg 0.5 * 7 = 3.5; 3 giveUps in the week is BELOW baseline -> no spike
  const normal = composeReview(makeWeekMetrics({ giveUps: 3 }))
  assert.equal(normal.insights.find(i => i.id === 'giveup-spike'), undefined)
  // 6 giveUps vs 3.5 baseline = +71% (>= 50%) -> spike fires
  const spike = composeReview(makeWeekMetrics({ giveUps: 6 }))
  assert.ok(spike.insights.find(i => i.id === 'giveup-spike'))
})
