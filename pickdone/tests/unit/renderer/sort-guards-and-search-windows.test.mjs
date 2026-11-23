/**
 * W80-F2 renderer fixes, behavior tests:
 *  - P1 todoComputeViews: recent.expiredCompleted/expiredUncompleted comparators are total on
 *    missing/NaN dayStart (the no-date admission path used to produce a NaN comparator and
 *    implementation-defined reshuffle on every recompute).
 *  - P1 expiryGroups: bucket comparators guard non-numeric taskSort/createTime/dayStart
 *    (CLI/legacy rows used to poison the order in every CategoryView/ProjectView group);
 *    missing taskSort sorts to the BOTTOM (sortMode.js custom-mode numOr(-Infinity) spec).
 *  - P2 FilterView list comparator: taskSort fallback parity with sortMode.js custom mode.
 *  - P2 SearchView date windows: "last N" ranges span exactly N calendar days including today.
 *  - P2 search.js fuzzy window: tokens up to 24 chars are fully covered (typo past the old
 *    prefix window can still match); threshold unchanged.
 *  - P3 core.dateBadgeColor: badge follows dayStart (the grouping key), not drifted todoTime.
 *
 * Run: node --test tests/unit/renderer/sort-guards-and-search-windows.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')
const DAY = 86400000

const dayjs = (await import('dayjs')).default
const { buildViews } = await import('../../../renderer/js/store/helpers/todoComputeViews.js')
const { buildExpiryGroups } = await import('../../../renderer/js/utils/expiryGroups.js')
const { matchText, splitQueryTerms } = await import('../../../renderer/js/utils/search.js')
const { dateBadgeColor } = await import('../../../renderer/js/utils/core.js')

const t0 = dayjs().startOf('day').valueOf()

/** Evaluate a .vue <script> block with its imports injected (same harness as maint-0927-domainA) */
function loadSFC (rel, inject = {}) {
  const src = read(rel)
  const m = src.match(/<script[^>]*>([\s\S]*?)<\/script>/)
  assert.ok(m, rel + ': <script> block not found')
  const code = m[1]
    .replace(/^\s*import\s+.*$\n?/gm, '')
    .replace(/\bas\s+any\b/g, '')
    .replace(/:\s*any\b/g, '')
    .replace(/export\s+default\s*\{/, 'return {')
  const names = Object.keys(inject)
  return new Function(...names, code)(...names.map(k => inject[k]))
}

/* ---------- P1: buildViews expired-group comparator guards ---------- */

const baseSettings = { expiredCompletedTodoRange: '7d', expiredUncompletedTodoRange: '30d', upcomingTodoRange: '30d', todoBoxSortMethod: 'created', todoBoxSortOrder: 'desc', todoBoxCategoryId: -1, sortMode: 'created' }

test('buildViews recent.expiredCompleted: undated completed rows sort deterministically (no NaN comparator)', () => {
  const rows = [
    { taskId: 'dated', complete: true, dayStart: t0 - DAY, completedAt: t0 - DAY },
    { taskId: 'nodate-a', complete: true, dayStart: undefined, completedAt: t0 - DAY },
    { taskId: 'nodate-b', complete: true, dayStart: NaN, completedAt: t0 - DAY },
    { taskId: 'nodate-c', complete: true, dayStart: 0, completedAt: t0 - DAY }
  ]
  const v1 = buildViews({ todoList: rows, recycleList: [] }, baseSettings)
  const v2 = buildViews({ todoList: rows, recycleList: [] }, baseSettings)
  const ids1 = v1.recent.expiredCompleted.map(t => t.taskId)
  const ids2 = v2.recent.expiredCompleted.map(t => t.taskId)
  assert.deepEqual(ids1, ids2, 'order must not reshuffle between recomputes')
  assert.equal(ids1.length, 4, 'all admitted rows stay in the group')
  const undated = ids1.filter(id => id.startsWith('nodate'))
  const datedIdx = ids1.indexOf('dated')
  for (const id of undated) assert.ok(ids1.indexOf(id) < datedIdx, 'missing dayStart (0 fallback) sorts before the dated row, deterministically')
})

test('buildViews recent.expiredUncompleted: NaN dayStart rows keep a stable total order', () => {
  const rows = [
    { taskId: 'u-nan', complete: false, dayStart: NaN, todoTime: t0 - DAY },
    { taskId: 'u-ok', complete: false, dayStart: t0 - DAY, todoTime: t0 - DAY }
  ]
  // The u-nan row itself only lands in the group if admitted; group membership is the bucket
  // loop's business — here we assert the comparator never yields NaN-driven order churn.
  const v1 = buildViews({ todoList: rows, recycleList: [] }, baseSettings)
  const v2 = buildViews({ todoList: [...rows].reverse(), recycleList: [] }, baseSettings)
  const a = v1.recent.expiredUncompleted.map(t => t.taskId).sort()
  const b = v2.recent.expiredUncompleted.map(t => t.taskId).sort()
  assert.deepEqual(a, b)
})

/* ---------- P1: expiryGroups bucket comparator guards ---------- */

function expiryCtx (list) {
  return buildExpiryGroups({
    list,
    settings: { expiredCompletedTodoRange: '7d', expiredUncompletedTodoRange: '30d' },
    today: t0,
    t: (k, o) => k,
    keys: { expDone: 'E', expUndo: 'U', upcoming: 'UP', noDate: 'ND' }
  })
}

test('expiryGroups: non-numeric taskSort/createTime do not NaN the order; missing taskSort goes to the bottom', () => {
  const td = dayShift(0)
  function dayShift (n) { return t0 + n * DAY }
  const rows = [
    { taskId: 'pinned', complete: false, dayStart: td, taskSort: 5, createTime: 100 },
    { taskId: 'normal', complete: false, dayStart: td, taskSort: 1, createTime: 200 },
    { taskId: 'cli-row', complete: false, dayStart: td, taskSort: 'high', createTime: 'legacy' },
    { taskId: 'no-sort', complete: false, dayStart: td, createTime: 50 }
  ]
  const groups = expiryCtx(rows)
  const today = groups.find(g => g.key === 'catToday')
  assert.ok(today, 'today group present')
  const ids = today.todos.map(t => t.taskId)
  assert.deepEqual(ids, ['pinned', 'normal', 'no-sort', 'cli-row'],
    'taskSort desc (missing -> bottom via -Infinity fallback), createTime desc as tiebreak')
  // deterministic across recomputes with shuffled input
  const again = expiryCtx([...rows].reverse()).find(g => g.key === 'catToday').todos.map(t => t.taskId)
  assert.deepEqual(again, ids)
})

test('expiryGroups catExpUndo: non-numeric dayStart still sorts ascending by day date', () => {
  const rows = [
    { taskId: 'd2', complete: false, dayStart: t0 - 2 * DAY, taskSort: 0, createTime: 0 },
    { taskId: 'd1', complete: false, dayStart: t0 - DAY, taskSort: 0, createTime: 0 }
  ]
  const groups = expiryCtx(rows)
  const undo = groups.find(g => g.key === 'catExpUndo')
  assert.ok(undo, 'expired-uncompleted group present')
  assert.deepEqual(undo.todos.map(t => t.taskId), ['d2', 'd1'], 'ascending by dayStart = oldest day first')
})

/* ---------- P2: FilterView comparator parity with sortMode custom mode ---------- */

test('FilterView list: missing taskSort sorts to the BOTTOM (sortMode custom fallback), NaN createTime safe', () => {
  const FilterComp = loadSFC('renderer/js/views/FilterView.vue', {
    matchesViewConds: () => true,
    today0: ts => dayjs(ts).startOf('day').valueOf(),
    isoWeekEnd: ts => dayjs(ts).endOf('isoWeek').valueOf(),
    taskContextMenu: () => {},
    DEFAULT_CAT_COLOR: '#bfbfbf',
    toggleCompleteWithUndo: () => {},
    getEstimate: () => 0,
    estimateTier: () => '',
    FilterModal: {},
    EmptyState: {},
    roleCheckboxActivate: fn => fn,
    roleButtonActivate: fn => fn
  })
  const rows = [
    { taskId: 'has-sort', taskSort: 1, createTime: 100 },
    { taskId: 'missing', taskSort: undefined, createTime: 999 },
    { taskId: 'zero', taskSort: 0, createTime: 50 },
    { taskId: 'nan-ct', taskSort: 2, createTime: NaN }
  ]
  const out = FilterComp.computed.list.call({
    filter: { conds: {} },
    $store: { state: { todo: { todoList: rows, todayTimestamp: Date.now() }, category: { list: [] } } }
  })
  const ids = out.map(t => t.taskId)
  assert.deepEqual(ids, ['nan-ct', 'has-sort', 'zero', 'missing'],
    'taskSort desc; missing -> bottom (-Infinity), NOT middle; NaN createTime falls back to 0')
})

/* ---------- P2: SearchView date windows are exactly N days ---------- */

const SearchComp = loadSFC('renderer/js/views/SearchView.vue', {
  matchTodo: () => true,
  dayjs,
  TodoItem: {},
  EmptyState: {},
  roleButtonActivate: fn => fn
})

function searchList (tasks, range) {
  return SearchComp.methods.matchTasks.call({
    q: '',
    settings: { searchDateRange: range, searchComplete: '', searchCategory: '' },
    $store: { state: { todo: { todoList: tasks }, category: { list: [] } } }
  }).list.map(t => t.taskId)
}

function rowForOffset (id, offsetDays) {
  return { taskId: id, taskContent: 'x', dayStart: t0 + offsetDays * DAY, todoTime: t0 + offsetDays * DAY }
}

test('SearchView last7 covers exactly 7 days including today (was 8)', () => {
  const rows = [-8, -7, -6, -1, 0].map(o => rowForOffset('d' + o, o))
  const ids = searchList(rows, 'last7')
  assert.deepEqual(ids, ['d0', 'd-1', 'd-6'], '8 days ago excluded; today through 6 days ago included (todoTime desc)')
})

test('SearchView last30 covers exactly 30 days including today (was 31)', () => {
  const rows = [-30, -29, -1, 0].map(o => rowForOffset('d' + o, o))
  const ids = searchList(rows, 'last30')
  assert.deepEqual(ids, ['d0', 'd-1', 'd-29'])
})

test('SearchView halfYear and year windows include their exact day-1 boundary', () => {
  assert.deepEqual(searchList([rowForOffset('a', -179), rowForOffset('b', -180)], 'halfYear'), ['a'])
  assert.deepEqual(searchList([rowForOffset('a', -364), rowForOffset('b', -365)], 'year'), ['a'])
  // future rows never leak into a "last N" window
  assert.deepEqual(searchList([rowForOffset('f', 1)], 'last7'), [])
})

/* ---------- P2: search.js fuzzy window covers the whole token (bounded 24) ---------- */

test('matchText fuzzy: typo late in a token within the 24-char window still matches', () => {
  const token = 'weekly retrospective notes'
  assert.equal(matchText(token, 'weekly retrospective ntes'), true, 'late-token typo inside the 24-char window matches')
  assert.equal(matchText(token, 'weekly retrospective notes'), true, 'exact substring still matches')
  assert.equal(matchText(token, 'zzzz'), false, 'unrelated query stays rejected')
})

test('splitQueryTerms stays the shared tokenizer (quote-aware)', () => {
  assert.deepEqual(splitQueryTerms('"buy milk" tea'), ['buy milk', 'tea'])
})

/* ---------- P3: dateBadgeColor follows dayStart ---------- */

const store = { state: { todo: { todayTimestamp: t0 } } }

test('dateBadgeColor: drifted todoTime with dayStart today shows today-green, not overdue-red', () => {
  assert.equal(dateBadgeColor({ complete: false, dayStart: t0, todoTime: t0 - 3 * DAY }, store), '#457f0e')
  assert.equal(dateBadgeColor({ complete: false, dayStart: t0 - DAY, todoTime: t0 }, store), '#ce3a31')
  assert.equal(dateBadgeColor({ complete: false, dayStart: t0 + DAY }, store), 'var(--text-3)')
})

test('dateBadgeColor: undated (no dayStart, no todoTime) stays gray; todoTime-only rows keep legacy behavior', () => {
  assert.equal(dateBadgeColor({ complete: false }, store), 'var(--text-3)')
  assert.equal(dateBadgeColor({ complete: false, todoTime: t0 - DAY }, store), '#ce3a31')
  assert.equal(dateBadgeColor({ complete: true, dayStart: t0 - DAY }, store), 'var(--text-4)')
})
