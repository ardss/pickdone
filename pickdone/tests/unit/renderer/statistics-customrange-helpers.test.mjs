/**
 * StatisticsView custom-range pure helpers (views/statistics/customRange.js), driven directly:
 *  - normalizeCustomQuery: hand-edited route queries normalize (invalid -> null, inverted swap,
 *    >CUSTOM_MAX_DAYS clamp);
 *  - customDraftDays: inclusive day count, 0 for an unusable draft;
 *  - formatPeriodRangeLabel: [J5/w68 F3] exclusive-end label; only wall-clock ends clamp to today,
 *    a future CUSTOM range keeps its last day;
 *  - focusDurationText: the "2h30" localization matrix;
 *  - safeFileLabel: filesystem-hostile characters -> '-';
 *  - exportReviewCsv: BOM+quoted CSV into a Blob URL, file named after the LOCALIZED period label
 *    ([w7] never the raw enum).
 *
 * Locale is pinned through the localStorage appLocale stub (getLocale reads it live on every
 * FMT.cnDate access), so the expected label strings are literals, not formula echoes.
 *
 * Run: node --test tests/unit/renderer/statistics-customrange-helpers.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import dayjs from 'dayjs'

globalThis.window = globalThis
globalThis.dayjs = dayjs
let savedLocale = 'en-US'
globalThis.localStorage = { getItem: () => savedLocale, setItem () {} }

const {
  normalizeCustomQuery, customDraftDays, formatPeriodRangeLabel,
  focusDurationText, safeFileLabel, exportReviewCsv
} = await import('../../../renderer/js/views/statistics/customRange.js')
const { csvField } = await import('../../../renderer/js/views/statistics/csv.js')
const { CUSTOM_MAX_DAYS } = await import('../../../renderer/js/views/statistics/metrics.js')
const { trackPendingTimers } = await import('../../../tests/support/timers.mjs')

/* ---------------- normalizeCustomQuery ---------------- */

test('normalizeCustomQuery: a valid from/to range normalizes to YYYY-MM-DD + period=custom', () => {
  const out = normalizeCustomQuery({ from: '2026-03-05', to: '2026-03-10' })
  assert.deepEqual(out, { range: ['2026-03-05', '2026-03-10'], period: 'custom' })
})

test('normalizeCustomQuery: an inverted from>to range swaps in place', () => {
  const out = normalizeCustomQuery({ from: '2026-03-10', to: '2026-03-05' })
  assert.deepEqual(out.range, ['2026-03-05', '2026-03-10'])
})

test('normalizeCustomQuery: a span beyond CUSTOM_MAX_DAYS clamps the end (page-freeze guard)', () => {
  const over = normalizeCustomQuery({ from: '2026-01-01', to: '2027-01-02' }) // 367 inclusive days
  assert.deepEqual(over.range, ['2026-01-01', '2027-01-02'], 'the end clamps to from+366d')
  assert.equal(over.range[1], '2027-01-02')
  const atLimit = normalizeCustomQuery({ from: '2026-01-01', to: '2027-01-01' }) // exactly 366 days
  assert.deepEqual(atLimit.range, ['2026-01-01', '2027-01-01'], 'the limit itself passes unclamped')
  assert.equal(CUSTOM_MAX_DAYS, 366, 'caliber sanity: the module constant this test pins against')
})

test('normalizeCustomQuery: a missing or invalid query yields null', () => {
  assert.equal(normalizeCustomQuery(null), null)
  assert.equal(normalizeCustomQuery({}), null)
  assert.equal(normalizeCustomQuery({ from: '2026-01-01' }), null)
  assert.equal(normalizeCustomQuery({ from: '2026-01-01', to: '' }), null)
  assert.equal(normalizeCustomQuery({ from: 'banana', to: '2026-01-02' }), null)
  assert.equal(normalizeCustomQuery({ from: '2026-01-01', to: 'banana' }), null)
})

/* ---------------- customDraftDays ---------------- */

test('customDraftDays counts both ends inclusively; unusable drafts count 0', () => {
  assert.equal(customDraftDays(['2026-03-05', '2026-03-05']), 1, 'same-day draft = 1 day')
  assert.equal(customDraftDays(['2026-03-01', '2026-03-07']), 7, 'a calendar week = 7 days')
  assert.equal(customDraftDays(['2026-01-01', '2027-01-01']), 366, 'a leap-spanning year = 366')
  assert.equal(customDraftDays(null), 0)
  assert.equal(customDraftDays([]), 0)
  assert.equal(customDraftDays(['2026-03-01', '']), 0)
})

/* ---------------- formatPeriodRangeLabel ---------------- */

test('formatPeriodRangeLabel: a fixed range labels through the EXCLUSIVE end (one ms back)', () => {
  const start = +dayjs('2026-03-02')
  const end = +dayjs('2026-03-09') // exclusive upper bound
  assert.equal(formatPeriodRangeLabel('thisWeek', { start, end }), 'Mar 2 - Mar 8',
    'end-1 lands on the last covered day (en-US label)')
  savedLocale = 'zh-CN'
  try {
    assert.equal(formatPeriodRangeLabel('thisWeek', { start, end }), '3月2日 - 3月8日',
      'same semantics under the zh-CN label format')
  } finally {
    savedLocale = 'en-US'
  }
})

test('formatPeriodRangeLabel: a wall-clock end clamps to today; a CUSTOM end never does', () => {
  const start = +dayjs('2026-01-05')
  const future = +dayjs().add(90, 'day').endOf('day')
  const label = formatPeriodRangeLabel('thisMonth', { start, end: future })
  assert.ok(label.startsWith('Jan 5 - '), `the start keeps its calendar day (got ${label})`)
  const todayLabel = dayjs().format('MMM D')
  assert.ok(label.endsWith(todayLabel), `a running period's end clamps to today (got ${label})`)
  const customStart = +dayjs('2027-01-01')
  const customEnd = +dayjs('2027-01-10')
  assert.equal(formatPeriodRangeLabel('custom', { start: customStart, end: customEnd }), 'Jan 1 - Jan 9',
    'a future CUSTOM range keeps its real last day (would otherwise disagree with the KPI window)')
})

/* ---------------- focusDurationText ---------------- */

test('focusDurationText localizes minutes, whole hours and mixed h+m', () => {
  const calls = []
  const t = (k, p) => { calls.push([k, p]); return k }
  assert.equal(focusDurationText(45, t), 'statsA.Insights.mins')
  assert.equal(focusDurationText(60, t), 'statsA.Insights.hours')
  assert.equal(focusDurationText(120, t), 'statsA.Insights.hours', '2h exactly, no minute tail')
  assert.equal(focusDurationText(90, t), 'statsA.Insights.hoursMins')
  assert.equal(focusDurationText(125, t), 'statsA.Insights.hoursMins')
  assert.deepEqual(calls, [
    ['statsA.Insights.mins', { n: 45 }],
    ['statsA.Insights.hours', { h: 1 }],
    ['statsA.Insights.hours', { h: 2 }],
    ['statsA.Insights.hoursMins', { h: 1, m: 30 }],
    ['statsA.Insights.hoursMins', { h: 2, m: 5 }]
  ])
})

/* ---------------- safeFileLabel ---------------- */

test('safeFileLabel strips filesystem-hostile characters and trims; empty falls back to custom', () => {
  assert.equal(safeFileLabel('This Week'), 'This Week', 'benign labels pass through')
  assert.equal(safeFileLabel('a/b:c*d?e"f<g>h|i'), 'a-b-c-d-e-f-g-h-i', 'every reserved char -> -')
  assert.equal(safeFileLabel('back\\slash'), 'back-slash')
  assert.equal(safeFileLabel('  padded  '), 'padded', 'outer whitespace trims')
  assert.equal(safeFileLabel(''), 'custom')
  assert.equal(safeFileLabel('   '), 'custom', 'whitespace-only falls back too')
})

/* ---------------- exportReviewCsv ---------------- */

function csvCtx () {
  const clicks = []
  const blobs = []
  const revokes = []
  const anchors = []
  const realCreate = globalThis.URL.createObjectURL
  const realRevoke = globalThis.URL.revokeObjectURL
  globalThis.URL.createObjectURL = blob => { blobs.push(blob); return 'blob:mock-url' }
  globalThis.URL.revokeObjectURL = u => revokes.push(u)
  globalThis.document = {
    createElement: () => { const a = { click: () => clicks.push('click') }; anchors.push(a); return a }
  }
  const ctx = {
    metrics: { kpi: 1 },
    review: { insights: ['insight one', 'insight two'] },
    reviewHeadline: 'HEADLINE',
    period: 'thisWeek',
    periodOptions: [{ key: 'overview', label: 'Overview' }, { key: 'thisWeek', label: 'This Week' }],
    periodRangeLabel: 'FALLBACK LABEL',
    $t: k => k,
    buildRowsArg: null
  }
  const cleanup = () => {
    globalThis.URL.createObjectURL = realCreate
    globalThis.URL.revokeObjectURL = realRevoke
    delete globalThis.document
  }
  return { ctx, clicks, blobs, revokes, anchors, cleanup }
}

test('exportReviewCsv builds a BOM-prefixed quoted CSV and names the file after the localized label', async () => {
  const timers = trackPendingTimers()
  const h = csvCtx()
  try {
    const buildExportRows = (metrics, t, headline, insights) => {
      h.ctx.buildRowsArg = { metrics, headline, insights }
      return [['metric', '=cmd'], [headline, insights[0]]]
    }
    exportReviewCsv(h.ctx, buildExportRows, csvField, s => 'INS:' + s)
    const today = dayjs().format('YYYYMMDD')
    assert.deepEqual(h.clicks, ['click'], 'the download anchor is clicked exactly once')
    assert.equal(timers.size, 1, 'the Blob-URL release is deferred on a timer, not done synchronously')
    assert.deepEqual(h.revokes, [], 'nothing is revoked before the timer fires (the URL must survive the download)')
    timers.clearAll() // cancel the deferred release; a fired revoke would hit the mock URL string
    assert.equal(h.anchors[0].href, 'blob:mock-url', 'the anchor points at the created Blob URL')
    assert.equal(h.anchors[0].download,
      'statsA.StatisticsView.fileDataReview_This Week_' + today + '.csv',
      'filename = $t(fileDataReview) + the LOCALIZED period label + today ([w7])')
    assert.deepEqual(h.ctx.buildRowsArg.insights, ['INS:insight one', 'INS:insight two'],
      'insights flow through insightTextOf')
    assert.deepEqual(h.ctx.buildRowsArg.metrics, { kpi: 1 })
    assert.deepEqual(h.ctx.buildRowsArg.headline, 'HEADLINE')
    const bytes = Buffer.from(await h.blobs[0].arrayBuffer())
    assert.deepEqual([...bytes.slice(0, 3)], [0xEF, 0xBB, 0xBF],
      'the CSV carries the Excel BOM (EF BB BF) — a Blob.text() decode would strip it')
    const text = bytes.slice(3).toString('utf8')
    const lines = text.split('\n')
    assert.deepEqual(lines, ['"metric","\'=cmd"', '"HEADLINE","INS:insight one"'],
      'rows are csvField-quoted (the formula-prefix cell is neutralized)')
    assert.equal(h.blobs[0].type, 'text/csv;charset=utf-8')
    timers.clearAll()
  } finally {
    timers.uninstall()
    h.cleanup()
  }
})

test('exportReviewCsv falls back to periodRangeLabel when the period has no option entry', async () => {
  const timers = trackPendingTimers()
  const h = csvCtx()
  try {
    h.ctx.period = 'nope' // not in periodOptions
    exportReviewCsv(h.ctx, () => [['a', 'b']], csvField, s => s)
    const today = dayjs().format('YYYYMMDD')
    assert.equal(h.anchors[0].download,
      'statsA.StatisticsView.fileDataReview_FALLBACK LABEL_' + today + '.csv',
      'the never-raw-enum rule: the human-readable range label names the file')
    timers.clearAll()
  } finally {
    timers.uninstall()
    h.cleanup()
  }
})
