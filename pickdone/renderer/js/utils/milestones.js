/**
 * Project milestones — meta persistence (`projectMilestones:<categoryId>`), zero schema changes.
 * Structure: [{ id, title, date, taskIds? }]  date is the millisecond timestamp of that day at 00:00; taskIds are linked tasks (optional).
 * States: done (≤ yesterday) / today / future; achievement is date-driven (user's call),
 *       but milestones with linked tasks carry a completion percentage (Linear-style: progress is grown from tasks; source: docs/竞品调研-项目管理.md).
 * The CLI side (cli/lib.js) reads/writes the same meta key; both ends share one source.
 */
import { dayjs } from './core.js'
import { dayStart } from './todayBounds.js'
import { commit as commitCommand } from "./commandBus.js"
import { parseMilestoneDateCore } from '../../../shared/parse-date.mjs'

const keyOf = categoryId => 'projectMilestones:' + categoryId

/** Fresh milestone id (saveMilestones keeps caller-supplied ids, so pre-generating one lets the
 *  caller reference the just-added entry after the date-sorted save, e.g. for an entrance animation) */
export function newMilestoneId () {
  return 'ms_' + Date.now() + Math.random().toString(36).slice(2, 6)
}

export async function loadMilestones (categoryId) {
  try {
    const raw = await window.todoAPI.dbCall('getMeta', keyOf(categoryId))
    const list = JSON.parse(raw || '[]')
    // F1 (2026-10-21) tolerant date parse: a date stored as a NUMERIC STRING (legacy writer /
    // hand edit) now coerces to a number in place of the old silent drop — `Number(m.date)`
    // parsed it fine in the filter, but the raw string leaking through made milestoneState's
    // `ms.date === today0` comparisons mis-state the entry (string !== number). Truly
    // unparseable dates are still dropped (CLI parity: `Number(m.date)` filter) so a corrupt
    // entry can never poison the downstream `NaN` sort.
    return Array.isArray(list)
      ? list.filter(m => m && m.title && m.date && !Number.isNaN(Number(m.date))).map(m => {
          const n = Number(m.date)
          return typeof m.date === 'string' ? { ...m, date: n } : m
        })
        // [w36 F1] the read side must not depend on the write side's sort: CLI edits / cross-device
        // merges can land the meta blob out of order, and DepView's projectInfo takes future[0] as
        // "next milestone" — sort ascending (date only; Array.prototype.sort is stable) at load time
        .sort((a, b) => (Number(a.date) || 0) - (Number(b.date) || 0))
      : []
  } catch { return [] }
}

export function saveMilestones (categoryId, list) {
  // F1 (2026-10-21): the save filter used to be a DESTRUCTION path — one corrupt sibling
  // (missing title/date, e.g. a partially-landed cross-device merge) was silently dropped from
  // the write and vanished permanently even though the user only edited a DIFFERENT entry.
  // Unresolvable entries are now preserved VERBATIM (shallow copy) instead of dropped: an
  // unrelated edit must never destroy another entry. Fully-formed entries keep the existing
  // normalization; the tolerant comparator (Number||0) keeps corrupt dates from poisoning the sort.
  // Pure junk (no id AND no title — nothing the merge or the UI could ever have produced) is
  // still dropped here so the sanitizer contract stays intact; anything with an identity (id) or
  // content (title) survives verbatim.
  const clean = (list || []).filter(m => m && typeof m === 'object' && (m.id || (m.title && String(m.title).trim())))
    .map(m => (m.title && m.date != null && !Number.isNaN(Number(m.date)))
      ? {
          id: m.id || newMilestoneId(),
          title: String(m.title),
          date: Number(m.date),
          taskIds: Array.isArray(m.taskIds) ? m.taskIds.filter(Boolean) : []
        }
      : { ...m })
    .sort((a, b) => (Number(a.date) || 0) - (Number(b.date) || 0))
  // Write failure is now observable: the resolved boolean lands on clean.savePromise (existing callers keep
  // receiving the plain sorted array; JSON.stringify of an array ignores the extra property).
  // 2026-09-12: the old `.catch(() => {})` swallowed setMeta failures, so a failed save silently lost edits.
  let savePromise = Promise.resolve(false)
  try {
    savePromise = commitCommand("meta", "put", [keyOf(categoryId), JSON.stringify(clean)])
      .then(() => true, e => { console.error('[milestones] saveMilestones setMeta failed for', categoryId, e); return false })
  } catch (e) { console.error('[milestones] saveMilestones db bridge unavailable:', e) } // in-memory only when running in a debug host without the DB bridge
  clean.savePromise = savePromise
  return clean
}

/** Parse a user-entered date: YYYY-MM-DD / M-D, M/D, M.D (current year) / today|明天 (tomorrow) / +N days.
 *  Single source: shared/parse-date.mjs (dayjs injected); the CLI reads the same core. */
export function parseMilestoneDate (input) {
  return parseMilestoneDateCore(input, dayjs)
}

/** D5 (2026-09-20, pure): drop purged task ids from every milestone's taskIds. Returns the ORIGINAL
 *  array reference when nothing changed (callers can skip the save), otherwise a new list with the
 *  dead ids scrubbed. Without this, purging a milestone's last linked task left ids.size > 0 with zero
 *  existing links → milestoneState fell through to the date-driven 'done' branch and an unmet past
 *  milestone flipped to done. */
function scrubMilestoneTaskIds (list, purgedIds) {
  if (!Array.isArray(list)) return list
  const dead = new Set(purgedIds || [])
  if (!dead.size) return list
  let changed = false
  const out = list.map(m => {
    if (!m || !Array.isArray(m.taskIds) || !m.taskIds.length) return m
    const kept = m.taskIds.filter(id => !dead.has(id))
    if (kept.length === m.taskIds.length) return m
    changed = true
    return Object.assign({}, m, { taskIds: kept })
  })
  return changed ? out : list
}

/** Round-3 P1 (2026-09-21): milestone scrub shared by purgeIds AND purgeAllRecycle (the bulk
 *  "empty bin" path used to skip it, leaving phantom taskIds in `projectMilestones:<catId>` —
 *  the D5 bug on the bulk path). Removes purgedIds from every category's milestone taskIds.
 *  D17: callers pass ALL live category ids, not just the purged rows' own ones — a milestone of
 *  ANOTHER project category may link the purged id (the CLI purge scans every projectMilestones:
 *  key; the renderer bridge has no listMetaKeys, so the live category list is the equivalent).
 *  Unaffected blobs are skipped by scrubMilestoneTaskIds' same-reference shortcut.
 *  (Relocated verbatim from store/todo.js — structural size ratchet.) */
export async function scrubMilestonesForPurged (catIds, purgedIds) {
  for (const cid of catIds || []) {
    try {
      const ms = await loadMilestones(cid)
      const next = scrubMilestoneTaskIds(ms, purgedIds)
      if (next !== ms) saveMilestones(cid, next)
    } catch (e) { console.warn('[todo] milestone scrub after purge failed for category', cid, e) }
  }
}

/**
 * Lifecycle state. Achievement semantics (2026-09-14 fix for "overdue milestones always showed done"):
 *  - date < today + linked tasks present in `tasks`: done only when ALL linked tasks are complete;
 *    otherwise 'overdue' (red styling, overdue-days tag) — a past date alone is not achievement.
 *  - date < today with NO linked tasks (or none of the linked tasks exist anymore): 'done'.
 *    Decision: date-driven milestones keep the legacy "achievement = date passed" contract (see the
 *    module docstring — that was the user's explicit call), and there is no other signal to judge
 *    them by; introducing a manual complete flag would be a schema change beyond this fix.
 *  - `tasks` omitted → legacy behavior (every past date is 'done'), so existing callers that don't
 *    have the task list at hand stay backward-compatible.
 * tasks: all tasks under this project (including completed, excluding deleted), same as milestoneProgress.
 */
export function milestoneState (ms, today0 = +dayjs().startOf('day'), tasks) {
  if (ms.date === today0) return 'today'
  if (ms.date > today0) return 'future'
  if (Array.isArray(tasks)) {
    const ids = new Set(ms.taskIds || [])
    if (ids.size) {
      const linked = tasks.filter(t => ids.has(t.taskId))
      if (linked.length && !linked.every(t => t.complete)) return 'overdue'
    }
  }
  return 'done'
}

/**
 * Milestone progress (N2): with linked tasks → completion ratio = linked tasks completed / total (Linear-style, progress grown from tasks);
 * without linked tasks → null (purely date-driven; the UI just shows the state).
 * tasks: all tasks under this project (including completed, excluding deleted).
 */
export function milestoneProgress (ms, tasks) {
  const ids = new Set(ms.taskIds || [])
  if (!ids.size) return null
  const linked = tasks.filter(t => ids.has(t.taskId))
  if (!linked.length) return null
  const done = linked.filter(t => t.complete).length
  return { done, total: linked.length, pct: Math.round(done / linked.length * 100) }
}

/** Due-soon warning (N3): milestone or deadline ≤3 days away and not yet due (including today); overdue is reported separately */
export function dueStateOf (ts, today0 = +dayjs().startOf('day')) {
  // W74-F1: calendar day diff instead of raw-ms division (banned by buckets.js) — a DST 25h day
  // made the round/ceil division disagree with ProjectView.daysLeft on the same deadline.
  // dayStart (the todayBounds single source) keeps the day-caliber ratchet honest.
  const days = dayjs(dayStart(ts)).diff(dayjs(dayStart(today0)), 'day')
  if (days < 0) return 'overdue'
  if (days <= 3) return 'soon'
  return 'ok'
}
