/**
 * [W86 F1] Per-day trend series must not collide across a year-spanning custom range.
 *
 * CUSTOM_MAX_DAYS=366 lets a custom statistics range span two calendar years; the old fixed
 * MM/DD labels gave two different days the same label, and buildExportRows keys the CSV
 * per-day table by label — same-label days silently merged their done/focus counts. Labels are
 * now year-aware (YYYY/MM/DD) whenever the range crosses a year boundary; within-year ranges
 * keep the short MM/DD form.
 * Run: node --test tests/unit/renderer/trend-series-year-span-labels.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../../..')
const imp = p => import(pathToFileURL(path.join(ROOT, p)).href)
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
globalThis.window = { location: { hash: '' }, localStorage: globalThis.localStorage }
globalThis.window.dayjs = (await import('dayjs')).default

const core = await imp('renderer/js/utils/core.js')
const dayjs = core.dayjs
const { buildReviewMetrics, CUSTOM_MAX_DAYS } = await imp('renderer/js/views/statistics/metrics.js')
const { buildExportRows } = await imp('renderer/js/views/statistics/csv.js')

const catNameOf = () => 'cat'
const noPeriod = { todos: [], records: [], catNameOf }

/** A period of `n` calendar days starting at `startTs` (end exclusive = start + n days). */
const periodOf = (startTs, n) => ({ start: startTs, end: +dayjs(startTs).startOf('day').add(n, 'day'), label: 'custom' })

test('year-spanning custom range: per-day labels are unique and carry the year', () => {
  const start = +dayjs('2025-12-28T00:00:00')
  const m = buildReviewMetrics(noPeriod, periodOf(start, 15), start)
  assert.equal(m.days, 15)
  const labels = m.doneByDay.map(d => d.label)
  assert.equal(new Set(labels).size, labels.length, 'labels unique across the year boundary')
  assert.ok(labels.every(l => /^\d{4}\/\d{2}\/\d{2}$/.test(l)), 'year-aware labels: ' + labels.slice(0, 3).join())
  assert.equal(labels[0], '2025/12/28')
  assert.equal(labels[labels.length - 1], '2026/01/11')
})

test('within-year range keeps the short MM/DD labels (and stays unique)', () => {
  const start = +dayjs('2026-03-01T00:00:00')
  const m = buildReviewMetrics(noPeriod, periodOf(start, 14), start)
  const labels = m.focusByDay.map(d => d.label)
  assert.ok(labels.every(l => /^\d{2}\/\d{2}$/.test(l)), 'MM/DD form preserved inside one year')
  assert.equal(new Set(labels).size, labels.length)
})

test('CSV export over a year-spanning range: one row per distinct date, no silent merging', () => {
  const start = +dayjs('2025-12-28T00:00:00')
  const day2025 = +dayjs('2025-12-28T00:00:00')
  const day2026 = +dayjs('2026-01-05T00:00:00')
  // Same MM/DD would collide (12/28 vs 01/05 do not; use two days 29 apart? no —
  // pick 2025/12/30 and 2026/01/05: distinct days, would be 12/30 + 01/05 — distinct MM/DD too.
  // The colliding pair in a 366-day span is e.g. 2025/12/28 and (no) — use the generic property:
  // every doneByDay/focusByDay entry lands on its own row with its own counts.
  const m = buildReviewMetrics({
    todos: [
      { taskId: 'a', complete: true, completedAt: day2025 + 3600000 * 10, updateTime: day2025 + 3600000 * 10, createTime: day2025, dayStart: day2025, delete: false },
      { taskId: 'b', complete: true, completedAt: day2026 + 3600000 * 10, updateTime: day2026 + 3600000 * 10, createTime: day2026, dayStart: day2026, delete: false }
    ],
    records: [
      { endTime: day2025 + 3600000 * 11, focusDuration: 30, succeed: true },
      { endTime: day2026 + 3600000 * 11, focusDuration: 25, succeed: true }
    ],
    catNameOf
  }, periodOf(start, 15), start)

  const t = k => ({ csvPeriod: 'Period', csvMetric: 'Metric', csvValue: 'Value', csvBaseline: 'Baseline', kpiDone: 'Done', csvAdded: 'Added', csvPlanned: 'Planned', kpiRate: 'Rate', csvFocusMins: 'Focus', csvTomatoes: 'Tomatoes', kpiGiveup: 'Give-ups', csvNarrative: 'Narrative', csvDate: 'Date', csvDoneCount: 'DoneCount' }[k] || k)
  const rows = buildExportRows(m, t, 'headline', [])
  const headerIdx = rows.findIndex(r => r[0] === 'Date')
  assert.ok(headerIdx >= 0, 'per-day table header present')
  const dayRows = rows.slice(headerIdx + 1)
  const labels = dayRows.map(r => r[0])
  assert.equal(new Set(labels).size, labels.length, 'no duplicate date keys in the export')
  const byLabel = new Map(dayRows.map(r => [r[0], r]))
  assert.equal(byLabel.get('2025/12/28')[1], 1, '2025-12-28 done count on its own row')
  assert.equal(byLabel.get('2025/12/28')[2], 30, '2025-12-28 focus minutes on its own row')
  assert.equal(byLabel.get('2026/01/05')[1], 1, '2026-01-05 done count on its own row')
  assert.equal(byLabel.get('2026/01/05')[2], 25, '2026-01-05 focus minutes on its own row')
  assert.equal(labels[0], '2025/12/28', 'labels sort chronologically in year-aware form')
})

test('the 366-day cap can span two calendar years (label collision precondition holds)', () => {
  const start = +dayjs('2025-06-01T00:00:00')
  const m = buildReviewMetrics(noPeriod, periodOf(start, CUSTOM_MAX_DAYS), start)
  const labels = m.doneByDay.map(d => d.label)
  assert.ok(labels.some(l => l.startsWith('2025/')), 'reaches into 2025')
  assert.ok(labels.some(l => l.startsWith('2026/')), 'reaches into 2026')
  assert.equal(new Set(labels).size, labels.length, 'all 366 labels unique')
})
