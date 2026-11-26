/**
 * Automatic backup strategy (pure functions, no Electron dependency — shared by the main process
 * and unit tests). File naming: auto-YYYYMMDD-HHMMSS.json (periodic) / evt-<reason>-<stamp>.json
 * (pre-dangerous-operation). Retention (GFS tiers): auto keeps recent N + daily anchors (D days)
 * + weekly anchors (W weeks); evt files grouped by reason keep K per group.
 */

// D20-B4: same-stamp collision snapshots carry a SUFFIX — `auto-...-dup<n>.json` (handlers/
// backup.js uniqueSnapshotName) and `evt-<reason>-...-<epochMs>.json` (cli/lib-eventbackup.cjs).
// The bare-stamp regexes never matched them, so they accumulated FOREVER outside the GFS tiers.
// The optional `(?:-[A-Za-z0-9]+)?` suffix group classifies them into their tag's tier (the base
// stamp capture groups are unchanged, so nameToTs/dayKey/week anchors keep working).
const RE_AUTO = /^auto-(\d{8})-(\d{6})(?:-[A-Za-z0-9]+)?\.json$/
const RE_EVT = /^evt-([a-z0-9-]+)-(\d{8})-(\d{6})(?:-[A-Za-z0-9]+)?\.json$/

function nameToTs (name) {
  const m = RE_AUTO.exec(name) || RE_EVT.exec(name)
  if (!m) return 0
  const [, a, b] = RE_EVT.exec(name) ? [null, m[2], m[3]] : [null, m[1], m[2]]
  const s = a // YYYYMMDD
  const t = b // HHMMSS
  // Fix (2026-09-19): filename stamps are LOCAL time (from new Date() formatting) — parse as
  // local, not UTC, or every non-UTC backup's GFS anchor age skews by the UTC offset.
  return +new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +t.slice(0, 2), +t.slice(2, 4), +t.slice(4, 6))
}

/**
 * Fix (2026-10-09, D17 dup contract inside selectPrunes): the tiers used to rank names by a
 * raw lexicographic sort, so a same-second collision burst (`auto-...-dup<n>.json`, minted by
 * handlers/backup.js uniqueSnapshotName) sorted AFTER its base name and filled the recent-N
 * tier, evicting REAL snapshots that share the base stamp. D17's contract says a dup name
 * parses as ts=0 — a collision suffix is bookkeeping, never a fresher snapshot. Ranking uses
 * rankTs: dup names → 0 (sort last, pruned first), everything else → nameToTs. Kept
 * self-contained inside selectPrunes (rather than trusting the caller's pre-sorted order)
 * because selectPrunes is exported and independently callable — its tiering must not depend
 * on an undocumented caller-side ordering invariant; rankTs reuses nameToTs so the local-time
 * parse fix stays single-sourced.
 */
const RE_DUP_SUFFIX = /-dup\d+\.json$/
function rankTs (name) {
  return RE_DUP_SUFFIX.test(String(name)) ? 0 : nameToTs(name)
}

/**
 * @param {string[]} names all backup file names
 * @param {object} o { recent=24, dailyDays=14, weeklyWeeks=8, eventKeep=10 }
 * @returns {string[]} file names to delete
 */
function selectPrunes (names, o = {}) {
  const { recent = 24, dailyDays = 14, weeklyWeeks = 8, eventKeep = 10 } = o
  const autos = names.filter(n => RE_AUTO.test(n)).sort((a, b) => rankTs(b) - rankTs(a)) // new → old (dup suffixes rank oldest)
  // M8B fix 4 (P2): the evt tier kept the raw lexicographic sort — the auto tier's D17 bug,
  // unfixed here. A same-second collision (`evt-<reason>-...-dup<n>.json`) sorted AFTER its
  // base name, filled the per-reason keep quota and evicted the REAL snapshot sharing the
  // stamp. Rank by rankTs (dup → 0, sorts last/prunes first) like the auto tier. Tie-break by
  // name descending so same-base-stamp epochMs suffixes (cli/lib-eventbackup.cjs shape
  // `evt-<reason>-<stamp>-<epochMs>.json`, D20-B4) keep their newest-first order.
  const evts = names.filter(n => RE_EVT.test(n))
    .sort((a, b) => rankTs(b) - rankTs(a) || (a < b ? 1 : a > b ? -1 : 0))
  const keep = new Set()
  const prunes = []

  // 1) Keep the most recent N in full
  autos.forEach((n, i) => { if (i < recent) keep.add(n) })

  // 2) Among the older ones: keep the latest one per calendar day (within D days), then the latest one per week (within W weeks)
  const rest = autos.filter(n => !keep.has(n))
  const seenDays = new Set()
  const seenWeeks = new Set()
  const DAY = 86400000
  for (const n of rest) {
    // c-wave fix (2026-10-13): rankTs only fixed the ORDERING — the day/week ANCHOR tiers below
    // still consumed dup names. A dup whose base stamp sits in the recent-N keep never marks its
    // own day/week, so the dup itself could take the anchor slot for that day/week and evict the
    // REAL snapshot sharing the stamp (nameToTs parses the base stamp for dup names, so
    // dayKey/weekKey collide exactly). A collision suffix is bookkeeping, never a tier anchor:
    // dup names that fall out of recent-N are always pruned.
    if (RE_DUP_SUFFIX.test(n)) { prunes.push(n); continue }
    const ts = nameToTs(n)
    const d = new Date(ts)
    const dayKey = n.slice(5, 13) // YYYYMMDD
    // Week anchor: compute "which week" from the timestamp (integer weeks bounded by Thursday 1970-01-01 is sufficient; no exact calendar needed)
    const weekKey = Math.floor(ts / (DAY * 7))
    const dayIdx = seenDays.size
    const weekIdx = seenWeeks.size
    if (dayIdx < dailyDays && !seenDays.has(dayKey)) { seenDays.add(dayKey); keep.add(n); continue }
    if (weekIdx < weeklyWeeks && !seenWeeks.has(weekKey)) { seenWeeks.add(weekKey); keep.add(n); continue }
    void d; void dayIdx; void weekIdx
    prunes.push(n)
  }

  // 3) Event snapshots: group by reason, keep K each
  const evtGroups = new Map()
  for (const n of evts) {
    const m = RE_EVT.exec(n)
    const key = m[1]
    if (!evtGroups.has(key)) evtGroups.set(key, [])
    evtGroups.get(key).push(n)
  }
  for (const [, list] of evtGroups) {
    list.forEach((n, i) => { if (i >= eventKeep) prunes.push(n) })
  }
  // W34 (P3 2026-11-04): evt-prefixed names RE_EVT cannot parse (e.g. the historical
  // `evt--<stamp>.json` shape minted when a tag sanitized to empty) belong to NO tier above and
  // were never pruned — unbounded accumulation. Fallback: classify them as prunable outright.
  // (Parseable names, dup-suffixed ones included, keep their normal tier treatment.)
  for (const n of names) {
    if (typeof n === 'string' && n.startsWith('evt-') && !RE_EVT.test(n)) prunes.push(n)
  }
  // W86-F3 (P3): mirror the evt- fallback for the auto- prefix — auto- prefixed names RE_AUTO
  // cannot parse (junk/historical shapes) belong to no tier and were never pruned either.
  // (Parseable auto names, dup-suffixed ones included, keep their normal tier treatment.)
  for (const n of names) {
    if (typeof n === 'string' && n.startsWith('auto-') && !RE_AUTO.test(n)) prunes.push(n)
  }
  return prunes
}

/** Stale atomic-write residue picker (pure, unit-testable): a crash between writeFileSync(tmp) and
 *  renameSync used to leave temp files in the backup dir forever. Stale = temp file AND mtime
 *  older than maxAgeMs (1h default — an in-flight write is never swept). C7 (P2 2026-09-24):
 *  /\.dtmp(\.|$)/ matches the durable `<file>.<pid>.<ms>.dtmp` spelling and the legacy fixed
 *  `<file>.dtmp` / historical `.tmp-*` spellings. Caller supplies mtimes. */
function selectStaleTmp (entries, { now = Date.now(), maxAgeMs = 60 * 60 * 1000 } = {}) {
  return (entries || [])
    .filter(e => e && typeof e.name === 'string' &&
      (e.name.startsWith('.tmp-') || /\.dtmp(\.|$)/.test(e.name)) &&
      Number.isFinite(e.mtimeMs) && now - e.mtimeMs > maxAgeMs)
    .map(e => e.name)
}

/** M8B fix 2 (P2): empty-quarantine-*.json side files (handlers/backup.js empty-snapshot guard)
 *  accumulated forever — the housekeeping sweep covered .tmp-* and .dtmp side files plus
 *  att-manifest orphans only. Pure picker aligned with dbRecovery.sweepEmptyCriticalBackups:
 *  keep the newest KEEP (default 5) by mtime, return the names to sweep. Caller supplies mtimes
 *  (like selectStaleTmp). Exported for direct unit coverage. */
function selectEmptyQuarantinePrunes (entries, { keep = 5 } = {}) {
  const n = Number(keep) > 0 ? Number(keep) : 5
  const qs = (entries || [])
    .filter(e => e && typeof e.name === 'string' && e.name.startsWith('empty-quarantine-') && Number.isFinite(e.mtimeMs))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
  return qs.slice(n).map(e => e.name)
}

/** Retention floor for renderer-supplied tier numbers (2026-10-10 backup audit): the `= default`
 *  destructure in selectPrunes only fires on ABSENT fields — a caller passing {recent:0} (renderer
 *  bug or hostile IPC) used to classify the ENTIRE snapshot dir as prunable in one pass. Retention
 *  is trust-boundary input: applied at the IPC handler door. Only the COUNTING tiers (recent,
 *  eventKeep) floor at 1 — dailyDays/weeklyWeeks 0 legitimately disables those anchor tiers, and
 *  "keep the newest 1 recent" alone already makes a full wipe impossible. */
function floorRetention (o) {
  for (const k of ['recent', 'eventKeep']) {
    if (o[k] != null) o[k] = Math.max(1, Number(o[k]) || 0)
  }
  for (const k of ['dailyDays', 'weeklyWeeks']) {
    if (o[k] != null) o[k] = Math.max(0, Number(o[k]) || 0)
  }
  return o
}

module.exports = { selectPrunes, selectStaleTmp, selectEmptyQuarantinePrunes, nameToTs, floorRetention, RE_AUTO, RE_EVT }
