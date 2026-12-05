'use strict'
/* Task read commands extracted verbatim from cli/lib.js (2026-09-23, #132 skipped P3-11 continuation:
   god-module split). Pure move — no behavior change; deps injected by lib.js so the db/bus seam stays single. */
module.exports = (deps) => {
  const { open, CliError, parseDate, dayjs, normKey } = deps // F-B5: keyword normalization single source (NFKC-aligned with the renderer's search)
/* ================= Read commands ================= */
function listTodos (opts = {}) {
  // D19-DOM2 (#4): 'sort DESC' = App display order within a day (shared/sort-core.mjs contract —
  // sortMode.js custom mode renders taskSort descending). The old ASC listed days upside-down.
  const q = { deleted: 0, orderBy: 'scheduledDay ASC, sort DESC' }
  // Context protection: truncate by default when no limit is given, to avoid flooding the AI's context in one shot
  // B12: `--limit 0` must pass 0 through (db.js queryTodos fails closed: 0 = zero rows) — the old
  // truthy check folded 0 into the 200-row default. Distinguish flag-absent (default 200) from an
  // explicit 0; a non-numeric value still falls back to the same default 200 as absent.
  if (opts.limit !== undefined) {
    const n = parseInt(opts.limit, 10)
    // D19-DOM2 (#11): clamp raised 500 → 5000 — saved views / projects can hold more tasks than
    // the old ceiling, and the App shows all of them while the CLI truncated (viewFetchOpts and
    // runProject now ask for 5000). The clamp stays (memory/context bound), just higher.
    q.limit = Number.isFinite(n) ? Math.min(n, 5000) : 200
  } else q.limit = 200
  const now = dayjs()
  if (opts.done != null) q.complete = opts.done
  if (opts.category != null) q.categoryId = opts.category
  if (opts.keyword) q.keyword = opts.keyword
  if (opts.noDate) q.noDate = true
  if (opts.quad) { q.important = opts.quad.important; q.urgent = opts.quad.urgent }
  if (opts.range === 'today') { q.dayStartFrom = +now.startOf('day'); q.dayStartTo = +now.endOf('day') }
  else if (opts.range === 'tomorrow') { const t = now.add(1, 'day'); q.dayStartFrom = +t.startOf('day'); q.dayStartTo = +t.endOf('day') }
  // Fix (2026-09-16): `week` now means the ISO week (Mon..Sun, same window as saved views' dateMode 'week' /
  // FilterView applyViewConds endOf('isoWeek')) instead of a rolling 7 days; the rolling semantics moved to the new `next7d` range so nothing is lost.
  else if (opts.range === 'week') { q.dayStartFrom = +now.startOf('day'); q.dayStartTo = +now.endOf('isoWeek') }
  else if (opts.range === 'next7d') { q.dayStartFrom = +now.startOf('day'); q.dayStartTo = +now.add(7, 'day').endOf('day') }
  else if (opts.range === 'overdue') { q.dayStartTo = +now.subtract(1, 'day').endOf('day') }
  else if (opts.range === 'future') { q.dayStartFrom = +now.add(1, 'day').startOf('day') }
  // C2 P3 (2026-10-21): a cap-truncated listing used to end SILENTLY — JSON consumers saw a plain
  // array and could not tell "these are all the matches" from "200 of 900". Fetch cap+1 rows; when
  // the extra row exists the result is truncated, and a sentinel tail row { truncated: true, ... }
  // is appended: JSON payloads then literally carry `truncated: true`, and the text renderer
  // (emitList → fmtTodoLine on taskContent) prints it as a readable hint line right above the
  // "-- N task(s)" footer. Explicit --limit 0 keeps its fail-closed zero-row contract untouched.
  const cap = q.limit
  if (cap <= 0) return open().call('queryTodos', q)
  q.limit = cap + 1
  const rows = open().call('queryTodos', q)
  if (rows.length <= cap) return rows
  // W8 fix (2026-10-25): the sentinel's taskContent used to ride into `list --json` payloads as an
  // enumerable field, so content-keyed JSON consumers (keyword matching, search indexing over
  // taskContent) could false-positive on the hint text itself. The hint now lives in a
  // NON-enumerable property: JSON.stringify omits it (the JSON sentinel is effectively
  // { truncated: true, ...null-ish fields }) while the text renderer keeps reading it verbatim —
  // `truncated: true` stays enumerable, so the existing JSON contract (c2 test #6) is intact.
  const sentinel = { taskId: null, truncated: true, complete: false, todoTime: 0, dayStart: 0, taskDescribe: '' }
  Object.defineProperty(sentinel, 'taskContent', {
    value: `(list truncated: more tasks matched than the ${cap}-row cap — pass a higher --limit to see all)`,
    enumerable: false
  })
  return rows.slice(0, cap).concat([sentinel])
}

function getCategories () { return open().call('getAllCategories') }

/** W85-F2: add-path category resolution with stale-default tolerance. A settings.newTodoCategoryId
 *  pointing at a deleted/renamed category used to throw CATEGORY_NOT_FOUND / AMBIGUOUS_MATCH and
 *  fail the whole `add`; the renderer tolerates the same situation by falling back to "unset". The
 *  DEFAULT path now degrades to null (→ 0) with a stderr warning; an EXPLICIT --category argument
 *  still throws — the user asked for that category, silently creating it elsewhere would misplace it. */
function resolveAddCategory (category, settings) {
  if (category != null && String(category).trim() !== '') return resolveCategory(category)
  const def = (Number(settings.newTodoCategoryId) || 0) || null
  if (def == null) return null
  try {
    return resolveCategory(def)
  } catch (er) {
    process.stderr.write('[pickdone] default category ' + def + ' no longer resolves (' + (er.code || er.message) + '); task created without a category\n')
    return null
  }
}

function resolveCategory (input) {
  if (input == null || input === '' || input === 'none') return null
  const cats = getCategories()
  if (!cats.length) throw new CliError('no categories exist (categories are created in the UI, stored in the SQLite categories table)', 'NO_CATEGORIES')
  const byId = cats.find(c => String(c.categoryId) === String(input))
  if (byId) return byId.categoryId
  // F-B5: normalization injected from cli/lib.js (NFKC + casefold + whitespace strip, single source)
  const kw = normKey(input)
  // maint/d24 P3: an empty normalized keyword substring-matches EVERY empty-named category — wild
  // junk rows could hijack resolution (or force AMBIGUOUS_MATCH). Empty keyword = never a name match.
  if (!kw) throw new CliError(`category not found: "${input}" (available: ${cats.map(c => c.categoryName).join(", ")})`, 'CATEGORY_NOT_FOUND')
  // Exact normalized name wins first (an exact 'work' must not become ambiguous with 'network'),
  // then the unique-substring fallback.
  const exact = cats.filter(c => normKey(c.categoryName || '') === kw)
  if (exact.length === 1) return exact[0].categoryId
  if (exact.length > 1) throw new CliError(`category "${input}" is ambiguous: ${exact.map(c => c.categoryName).join(", ")}`, 'AMBIGUOUS_MATCH')
  const hits = cats.filter(c => normKey(c.categoryName || '').includes(kw))
  if (hits.length === 1) return hits[0].categoryId
  if (hits.length > 1) throw new CliError(`category "${input}" is ambiguous: ${hits.map(c => c.categoryName).join(", ")}`, 'AMBIGUOUS_MATCH')
  throw new CliError(`category not found: "${input}" (available: ${cats.map(c => c.categoryName).join(", ")})`, 'CATEGORY_NOT_FOUND')
}

function stats ({ from, to } = {}) {
  const now = dayjs()
  const fmt = d => parseInt(d.format('YYYYMMDD'), 10)
  // Fix (2026-09-16): --from/--to go through the same parseDate as add/edit, so `stats --from today` /
  // `--from +7d` work; the old bare dayjs(from) turned keywords into Invalid Date and died inside the db layer as an opaque USAGE error.
  const f = from ? fmt(dayjs(parseDate(from))) : fmt(now.subtract(6, 'day'))
  const t = to ? fmt(dayjs(parseDate(to))) : fmt(now)
  const db = open()
  const plan = db.call('statsByDay', { from: f, to: t })
  const tomato = db.call('tomatoByDay', { from: f, to: t })
  const msToYmd = ms => parseInt(dayjs(ms).format('YYYYMMDD'), 10) // day_start ms → YYYYMMDD display key
  const focusByDay = Object.fromEntries(tomato.map(r => [Number(String(r.ds).replace(/-/g, "")), r.focus])) // 归一 YYYYMMDD 整数键
  // 并集:有任务的日(按 scheduledDay) ∪ 有完成记录的日 ∪ 有专注记录的日——只专注没建任务的天不能消失
  const days = new Map()
  for (const r of plan.rows) days.set(msToYmd(r.ds), { total: r.total, done: r.done || 0, doneCompleted: 0 })
  // done 口径分裂修复:done=按 scheduledDay(计划日)的完成;doneCompleted=按 completedAt(完成日)的完成,与 db.js doneByCompletionDay / 渲染端 metrics.js 的完成日口径对齐
  for (const d of plan.doneByCompletionDay) {
    const k = Number(d.ds)
    if (days.has(k)) days.get(k).doneCompleted = d.n
    else days.set(k, { total: 0, done: 0, doneCompleted: d.n })
  }
  for (const t of tomato) { const k = Number(String(t.ds).replace(/-/g, "")); if (!days.has(k)) days.set(k, { total: 0, done: 0, doneCompleted: 0 }) }
  return [...days.entries()].map(([day, v]) => ({ day, total: v.total, done: v.done, doneCompleted: v.doneCompleted, focusMinutes: focusByDay[day] || 0 }))
    .sort((a, b) => a.day - b.day)
}

function overview () {
  const now = dayjs()
  const today0 = +now.startOf('day')
  const today24 = +now.endOf('day')
  const week24 = +now.add(7, 'day').endOf('day')
  const all = open().call('queryTodos', { deleted: 0 })
  // B12 (2026-09-24): a task with only a timed todoTime and no dayStart still belongs to "today" —
  // the renderer's metrics.js planned counter derives ds = dayStart || startOfDay(todoTime); the CLI
  // keyed today.total/done on dayStart alone and undercounted those rows (same caliber as the db.js
  // statsByDay side of this fix).
  const schedDay = t => t.dayStart || (t.todoTime ? +dayjs(t.todoTime).startOf('day') : 0)
  // Wave-5 P3: schedDay now applies to ALL four statistical buckets, not just `today` — a pure
  // todoTime (dayStart=0) row used to be miscounted into noDate and to vanish from
  // overdue/upcoming7days, disagreeing with the today block and with the renderer
  // (renderer/js/views/statistics/metrics.js:38, ds = dayStart || startOfDay(todoTime)).
  return {
    today: {
      total: all.filter(t => { const d = schedDay(t); return d >= today0 && d <= today24 }).length,
      done: all.filter(t => { const d = schedDay(t); return d >= today0 && d <= today24 && t.complete }).length,
      // 口径对齐 App(metrics.js doneTsOf):按 completedAt 落在今天计完成,completedAt=0 的历史/异常行按
      // updateTime 兜底(P3 2026-09-23;与 db.js statsByDay doneByCompletionDay 同 commit 对齐,旧注释自称对齐实际没有)
      doneToday: all.filter(t => t.complete && (t.completedAt || t.updateTime || 0) >= today0 && (t.completedAt || t.updateTime || 0) <= today24).length
    },
    overdue: all.filter(t => { const d = schedDay(t); return !t.complete && d > 0 && d < today0 }).length,
    noDate: all.filter(t => !schedDay(t)).length,
    upcoming7days: all.filter(t => { const d = schedDay(t); return d > today24 && d <= week24 }).length,
    completedTotal: all.filter(t => t.complete).length,
    recycleBin: open().call('queryTodos', { deleted: 1 }).length,
    categories: open().call('getAllCategories').length
  }
}

  return { listTodos, getCategories, resolveCategory, resolveAddCategory, stats, overview }
}
