/** CSV cell encoding with formula-injection neutralization (OWASP CSV Injection cheat sheet).
 *  User-controlled text (task titles, insight copy) starting with = + - @ or a tab/CR
 *  would be evaluated as a formula by Excel/LibreOffice when the export is opened.
 *  Neutralize by prefixing a single quote (Excel treats the cell as text); quote doubling
 *  and full quoting stay the caller's job, this function only returns the safe raw value. */
const FORMULA_PREFIX = /^[=+\-@\t\r]/

export function neutralizeCsvCell (v) {
  const s = String(v == null ? '' : v)
  return FORMULA_PREFIX.test(s) ? "'" + s : s
}

/** Full cell -> CSV field: neutralize dangerous prefixes, escape quotes, wrap in quotes. */
export function csvField (v) {
  return '"' + neutralizeCsvCell(v).replace(/"/g, '""') + '"'
}

/** Data-review export table: KPI rows + narrative + per-day series, as raw cell rows.
 *  Moved verbatim from StatisticsView.exportTable (quoting stays at the call site). */
export function buildExportRows (m, t, reviewHeadline, insightLines) {
  // [w36 F1] baseline cells print the PERIOD-LENGTH equivalent (daily average x m.days), the same
  // equal-length conversion as the UI's buildKpis (`base * m.days`) — a raw daily average sat
  // next to a period total and read as a collapse/growth of the wrong magnitude.
  const baseTotal = v => v * m.days
  const rows = [[t('csvPeriod'), m.label]]
  rows.push([t('csvMetric'), t('csvValue'), t('csvBaseline')])
  rows.push([t('kpiDone'), m.done, m.baseline.done == null ? '' : fmtCount(baseTotal(m.baseline.done))])
  rows.push([t('csvAdded'), m.added, ''])
  rows.push([t('csvPlanned'), m.planned, ''])
  rows.push([t('kpiRate'), m.doneRate == null ? '' : Math.round(m.doneRate * 100) + '%', m.baseline.doneRate == null ? '' : Math.round(m.baseline.doneRate * 100) + '%'])
  rows.push([t('csvFocusMins'), m.focusMins, m.baseline.focus == null ? '' : fmtCount(baseTotal(m.baseline.focus))])
  rows.push([t('csvTomatoes'), m.tomatoCount, ''])
  rows.push([t('kpiGiveup'), m.giveUps, m.baseline.giveUps == null ? '' : fmtCount(baseTotal(m.baseline.giveUps))])
  rows.push([])
  rows.push([t('csvNarrative')])
  rows.push([reviewHeadline])
  insightLines.forEach(line => rows.push([line]))
  rows.push([])
  rows.push([t('csvDate'), t('csvDoneCount'), t('csvFocusMins')])
  // [w56 F1] doneByDay and focusByDay are two independent keyed series (different key sets:
  // a focus-only day has no done entry and vice versa). The old index pairing walked the
  // doneByDay array and pulled focusByDay[i] — a focus-only day lost its whole row and any
  // misaligned index shifted minutes onto the wrong date. Iterate the UNION of both key sets
  // in date order and look each series up by its own key (missing -> 0).
  // [W86 F1] keyed by label, and the label comes from the metrics layer: within-year ranges use
  // MM/DD, year-spanning ranges use YYYY/MM/DD (metrics.js byDaySeries) so two different days
  // can never share one key and merge their done/focus counts in the export table.
  const doneByLabel = new Map(m.doneByDay.map(d => [d.label, d.value]))
  const focusByLabel = new Map(m.focusByDay.map(d => [d.label, d.value]))
  const labels = Array.from(new Set([...doneByLabel.keys(), ...focusByLabel.keys()])).sort()
  labels.forEach(label => rows.push([label, doneByLabel.get(label) || 0, focusByLabel.get(label) || 0]))
  return rows
}

/* CSV count formatting for the export table: integer counts print plainly (12, not "12.0");
 * fractional values (e.g. averaged baselines) keep one decimal place */
function fmtCount (v) { return Number.isInteger(v) ? String(v) : v.toFixed(1) }
