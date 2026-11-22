/** StatisticsView custom-range pure helpers — extracted from StatisticsView.vue (structure-size
 *  ratchet). Route-query normalization, range label formatting and CSV blob assembly. */
import { dayjs, DAY_MS, FMT } from '../../utils/core.js'
import { CUSTOM_MAX_DAYS } from './metrics.js'

/** Normalize a hand-edited route query into a custom range:
 *  an inverted from>to range swaps in place; spans beyond CUSTOM_MAX_DAYS are clamped (a
 *  2400-day span = page-freeze level). Returns { range, period } or null when the query
 *  carries no valid custom range. */
export function normalizeCustomQuery (q) {
  if (!(q && q.from && q.to && dayjs(String(q.from)).isValid() && dayjs(String(q.to)).isValid())) return null
  let a = dayjs(String(q.from)).startOf('day')
  let b = dayjs(String(q.to)).startOf('day')
  if (b.isBefore(a)) { const tmp = a; a = b; b = tmp }
  if (b.diff(a, 'day') > CUSTOM_MAX_DAYS) b = a.add(CUSTOM_MAX_DAYS, 'day')
  return { range: [a.format('YYYY-MM-DD'), b.format('YYYY-MM-DD')], period: 'custom' }
}

/** Draft-day count for the custom range picker (inclusive both ends). */
export function customDraftDays (draft) {
  if (!draft || !draft[0] || !draft[1]) return 0
  return Math.round((+dayjs(draft[1]).startOf('day') - +dayjs(draft[0]).startOf('day')) / DAY_MS) + 1
}

/** [J5 / w68 F3] Range label for the review header: `end` is an EXCLUSIVE upper bound, so one
 *  millisecond back lands on the last covered day; wall-clock ends (end=now) are unaffected at
 *  MM.DD resolution. Custom ranges are fixed calendar bounds — clamp only wall-clock ends,
 *  otherwise a FUTURE range's last day would be pulled back to today and disagree with the KPI
 *  window. */
export function formatPeriodRangeLabel (period, bounds) {
  const { start, end } = bounds
  const wallClockEnd = period !== 'custom' ? Math.min(end, +dayjs().endOf('day')) : end
  return `${dayjs(start).format(FMT.cnDate)} - ${dayjs(wallClockEnd - 1).format(FMT.cnDate)}`
}

/** Localized focus duration ("2h30" family) used by the review headline. */
export function focusDurationText (n, t) {
  return n >= 60
    ? (n % 60 ? t('statsA.Insights.hoursMins', { h: Math.floor(n / 60), m: n % 60 }) : t('statsA.Insights.hours', { h: Math.floor(n / 60) }))
    : t('statsA.Insights.mins', { n })
}

/** Assemble the CSV file content: BOM + quoted/neutralized rows (csvField handles the
 *  formula-injection prefixes =+-@ per OWASP). */
export function assembleCsv (rows, csvField) {
  return '﻿' + rows.map(r => r.map(c => csvField(c)).join(',')).join('\n')
}

/** Filesystem-safe period label for the export filename. */
export function safeFileLabel (label) {
  return String(label).replace(/[\\/:*?"<>|]/g, '-').trim() || 'custom'
}

/** CSV export orchestration (ctx = the view): builds rows + BOM-quoted CSV, names the file
 *  after the LOCALIZED period label ([w7] never the raw enum) and downloads it. */
export function exportReviewCsv (ctx, buildExportRows, csvField, insightTextOf) {
  const rows = buildExportRows(ctx.metrics, (k, p) => ctx.$t('statsA.StatisticsView.' + k, p), ctx.reviewHeadline, ctx.review.insights.map(insightTextOf))
  // csvField neutralizes formula-injection prefixes (=+-@) in user text before quoting (OWASP)
  const csv = assembleCsv(rows, csvField)
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  // [w7] use the localized period label (not the raw internal enum) for the filename
  const periodLabel = (ctx.periodOptions.find(p => p.key === ctx.period) || {}).label || ctx.periodRangeLabel
  a.download = ctx.$t('statsA.StatisticsView.fileDataReview') + '_' + safeFileLabel(periodLabel) + '_' + dayjs().format('YYYYMMDD') + '.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10000) // release the Blob URL
}
