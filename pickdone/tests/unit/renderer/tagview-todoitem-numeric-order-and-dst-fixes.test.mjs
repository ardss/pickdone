/**
 * W82-F1 renderer fixes, all behavioral (extracted shipped code, not re-typed copies):
 *   1. TagView groups uses the shared rangeDays() so 'today'/'yesterday' expired-range settings
 *      keep their 1/2-day semantics (the hand-rolled parseInt lost them and rendered 7 days).
 *   2. TagView comparators (updateTime/dayStart/taskSort||createTime) are NaN-safe: CLI/legacy
 *      rows carrying non-numeric fields sort deterministically instead of implementation-defined.
 *   3. TodoItem same-day reorder (onDrop + keyboardMove comparator) is NaN-safe: a row with a
 *      missing taskSort sinks deterministically instead of scrambling the order that _writeSort
 *      then batch-writes.
 *   4. TomatoFocusRecordModal timeline positions segments by the day's real span, so a DST
 *      23h/25h day no longer shifts segments (a late segment on a 25h day stays inside the bar).
 *   5. TodoItem.onDrop: dropping a dated row onto a NO-DATE row where the day-fallback lands the
 *      task back on its own day is a silent no-op (no write, no "moved" toast); a genuine
 *      no-date -> today move still works.
 * Run: node --test tests/unit/renderer/tagview-todoitem-numeric-order-and-dst-fixes.test.mjs
 */
process.env.TZ = 'America/New_York'
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(here, '../../..')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

const { rangeDays, rangeLabel, dayjs, FMT } = await import('../../../renderer/js/utils/core.js')
const { dayShift } = await import('../../../renderer/js/utils/todayBounds.js')
const { tagStaleDone } = await import('../../../renderer/js/utils/expiryGroups.js')
const { extractTags } = await import('../../../renderer/js/utils/search.js')
const { calTitle } = await import('../../../renderer/js/utils/buckets.js')
const { crossDayMovePatch, crossDayRevertPatch } = await import('../../../renderer/js/utils/crossDayMove.js')

const DAY = 86400000
const today = +dayjs().startOf('day')

// --- extraction helpers (f2-filterview-sort.test.mjs precedent: compile the shipped code) ---

/** Compile a TagView.vue script body into a component object with real shared modules injected. */
function loadTagView () {
  const src = read('renderer/js/views/TagView.vue')
  const m = src.match(/<script lang="ts">([\s\S]*?)<\/script>/)
  assert.ok(m, 'TagView script block found')
  const body = m[1]
    .replace(/^import[^\n]*$/gm, '')
    .replace(/: any\b/g, '') // strip the one TS annotation (lang="ts"); plain JS otherwise
    .replace('export default', 'const component =')
  const fn = new Function(
    'calTitle', 'dayShift', 'tagStaleDone', 'rescheduleExpired', 'rangeLabel', 'rangeDays',
    'batchMoveWithUndo', 'crossDayRevertPatch', 'extractTags', 'TodoGroupBlock', 'EmptyState',
    body + '\nreturn component'
  )
  return fn(calTitle, dayShift, tagStaleDone, () => {}, rangeLabel, rangeDays,
    () => {}, crossDayRevertPatch, extractTags, {}, {})
}

/** Call a named method from a Vue SFC script, extracted by balanced-brace matching. */
function extractMethod (file, signature) {
  const src = read(file)
  const m = src.match(/<script[^>]*>([\s\S]*?)<\/script>/)
  const script = m[1]
  const start = script.indexOf(signature)
  assert.ok(start > -1, signature + ' found in ' + file)
  const open = script.indexOf('{', start)
  let depth = 0
  let end = -1
  for (let i = open; i < script.length; i++) {
    if (script[i] === '{') depth++
    else if (script[i] === '}') { depth--; if (depth === 0) { end = i; break } }
  }
  assert.ok(end > open, signature + ' braces balanced')
  return script.slice(start, end + 1)
}

const DAY_MS = 86400000
const mkRow = (id, over = {}) => ({ taskId: id, taskContent: '', taskDescribe: '', taskSort: 0, createTime: 100, updateTime: 100, dayStart: 0, complete: false, delete: false, ...over })

// --- 1. TagView expired windows follow the shared rangeDays semantics ---

function tagGroups (list, settings) {
  const TagView = loadTagView()
  const ctx = {
    $store: { state: { todo: { todoList: list, todayTimestamp: today }, settings } },
    $route: { params: { id: 'work' } },
    $t: k => k,
    calTitle,
    // `groups`/`tagged` read the sibling computeds `tag`/`tagged`/`todayTs` — resolve them the way Vue would
    get tag () { return TagView.computed.tag.call(this) },
    get tagged () { return TagView.computed.tagged.call(this) },
    get todayTs () { return TagView.computed.todayTs.call(this) }
  }
  return TagView.computed.groups.call(ctx)
}

test("expiredCompletedTodoRange='today' renders a 1-day window (semantic option, not the old 7-day fallback)", () => {
  const rows = [
    mkRow('y', { taskContent: '#work y', complete: true, dayStart: today - DAY }),       // inside 'today' window
    mkRow('o', { taskContent: '#work o', complete: true, dayStart: today - 3 * DAY })   // outside it
  ]
  const g = tagGroups(rows, { expiredCompletedTodoRange: 'today', expiredUncompletedTodoRange: 30 })
  const expDone = g.find(x => x.key === 'tagExpDone')
  assert.ok(expDone, 'expDone group present')
  assert.deepEqual(expDone.todos.map(t => t.taskId), ['y'], 'only the 1-day window row is in expDone')
})

test("expiredUncompletedTodoRange='yesterday' renders a 2-day window for uncompleted rows", () => {
  const rows = [
    mkRow('a', { taskContent: '#work a', dayStart: today - DAY }),       // inside 'yesterday' (2 days)
    mkRow('b', { taskContent: '#work b', dayStart: today - 5 * DAY })    // outside it
  ]
  const g = tagGroups(rows, { expiredCompletedTodoRange: 7, expiredUncompletedTodoRange: 'yesterday' })
  const expUndo = g.find(x => x.key === 'tagExpUndo')
  assert.ok(expUndo, 'expUndo group present')
  assert.deepEqual(expUndo.todos.map(t => t.taskId), ['a'], 'only the 2-day window row is in expUndo')
})

test('missing range settings fall back to 7 / 30 days, aligned with expiryGroups.js', () => {
  const rows = [
    mkRow('d1', { taskContent: '#work d1', complete: true, dayStart: today - 5 * DAY }),
    mkRow('u1', { taskContent: '#work u1', dayStart: today - 20 * DAY })
  ]
  const g = tagGroups(rows, {})
  assert.ok(g.find(x => x.key === 'tagExpDone' && x.todos.some(t => t.taskId === 'd1')), 'completed fallback window is 7 days')
  assert.ok(g.find(x => x.key === 'tagExpUndo' && x.todos.some(t => t.taskId === 'u1')), 'uncompleted fallback window is 30 days')
})

// --- 2. TagView comparators are NaN-safe ---

test('non-numeric updateTime rows sort deterministically and sink below numeric ones', () => {
  const rows = [
    mkRow('a', { taskContent: '#work a', updateTime: 300 }),
    mkRow('b', { taskContent: '#work b', updateTime: 'legacy' }),   // CLI/legacy garbage
    mkRow('c', { taskContent: '#work c', updateTime: 100 }),
    mkRow('d', { taskContent: '#work d', updateTime: undefined })   // missing
  ]
  const TagView = loadTagView()
  const taggedOf = list => TagView.computed.tagged.call({
    $store: { state: { todo: { todoList: list, todayTimestamp: today }, settings: {} } },
    $route: { params: { id: 'work' } }, $t: k => k, calTitle,
    get tag () { return TagView.computed.tag.call(this) }
  }).map(t => t.taskId)
  const r1 = taggedOf(rows.slice())
  const r2 = taggedOf(rows.slice().reverse())
  assert.equal(new Set(r1).size, 4, 'no rows lost')
  assert.deepEqual(r1.slice(0, 2), ['a', 'c'], 'numeric updateTime rows come first, descending, in both input orders')
  assert.deepEqual(r2.slice(0, 2), ['a', 'c'], 'head order independent of input order (no NaN comparator)')
  assert.deepEqual(r1.slice(2).sort(), ['b', 'd'], 'non-numeric/missing updateTime sink to the bottom (tie between equal sinks is free)')
})

test('bucket comparators: non-numeric taskSort sinks, numeric ties break by createTime desc', () => {
  const rows = [
    mkRow('t1', { taskContent: '#work t1', dayStart: today, taskSort: 5, createTime: 100 }),
    mkRow('t2', { taskContent: '#work t2', dayStart: today, taskSort: 5, createTime: 200 }),
    mkRow('t3', { taskContent: '#work t3', dayStart: today, taskSort: 'x' })
  ]
  const g = tagGroups(rows, {})
  const td = g.find(x => x.key === 'tagToday')
  assert.deepEqual(td.todos.map(t => t.taskId), ['t2', 't1', 't3'], 'taskSort desc, createTime-desc tiebreak, missing taskSort sinks last')
})

test('expired-uncompleted dayStart comparator survives non-numeric dayStart rows', () => {
  const rows = [
    mkRow('u2', { taskContent: '#work u2', dayStart: today - 2 * DAY }),
    mkRow('u3', { taskContent: '#work u3', dayStart: undefined }),
    mkRow('u1', { taskContent: '#work u1', dayStart: today - DAY })
  ]
  const g = tagGroups(rows, { expiredCompletedTodoRange: 7, expiredUncompletedTodoRange: 30 })
  const expUndo = g.find(x => x.key === 'tagExpUndo')
  assert.deepEqual(expUndo.todos.map(t => t.taskId), ['u2', 'u1'], 'ascending dayStart (oldest first), deterministic (no-date rows belong to the no-date group, not expUndo)')
})

// --- 3. TodoItem same-day reorder is NaN-safe ---

const numOrTaskSortSrc = read('renderer/js/components/TodoItem.vue').match(/const numOrTaskSort = (.+)/)
const numOrTaskSort = new Function('return ' + numOrTaskSortSrc[1].replace(/\/\/.*$/, ''))()

test('same-day reorder comparator: a row with a missing taskSort lands last, order never NaN-shuffles', () => {
  const rows = [
    mkRow('r1', { taskSort: 20 }),
    mkRow('r2'),                       // missing taskSort (CLI/legacy row)
    mkRow('r3', { taskSort: 10 }),
    mkRow('r4', { taskSort: 'x' })     // non-numeric
  ]
  const s1 = rows.slice().sort((a, b) => numOrTaskSort(b.taskSort) - numOrTaskSort(a.taskSort)).map(t => t.taskId)
  const s2 = rows.slice().reverse().sort((a, b) => numOrTaskSort(b.taskSort) - numOrTaskSort(a.taskSort)).map(t => t.taskId)
  assert.deepEqual(s1, s2, 'order deterministic regardless of input order')
  assert.deepEqual(s1, ['r1', 'r3', 'r2', 'r4'], 'taskSort desc, missing/non-numeric sink to the bottom')
})

// --- 4+5. extracted onDrop / timeline behavior ---

function compileOnDrop (moveWithUndoImpl) {
  const text = extractMethod('renderer/js/components/TodoItem.vue', 'async onDrop (e)')
  const open = text.indexOf('{')
  const inner = text.slice(open + 1, text.length - 1)
  const fn = new Function('dayjs', 'FMT', 'crossDayMovePatch', 'crossDayRevertPatch', 'moveWithUndo', 'numOrTaskSort',
    'let dragActive;\nreturn async function (e) {\n' + inner + '\n}')
  return fn(dayjs, FMT, crossDayMovePatch, crossDayRevertPatch, moveWithUndoImpl, numOrTaskSort)
}

function runOnDrop ({ todoList, draggedId, target, dropAfter = false }) {
  const moves = []
  const writes = []
  const realMoveWithUndo = (self, opts) => { moves.push(opts); opts.apply() }
  const drop = compileOnDrop(realMoveWithUndo)
  const ctx = {
    $el: { classList: { remove () {} } },
    todo: { taskId: target.taskId },
    dropAfter,
    $store: { state: { todo: { todoList } }, dispatch: async (name, p) => { writes.push([name, p]) } },
    rawOf: () => target,
    $t: k => k,
    _writeSort (list) { writes.push(['writeSort', list.map(t => t.taskId)]); return true }
  }
  const e = { preventDefault () {}, dataTransfer: { getData: () => draggedId } }
  return drop.call(ctx, e).then(() => ({ moves, writes }))
}

test('dropping a today row onto a NO-DATE row is a silent no-op: no undoable move, no write', async () => {
  const dragged = mkRow('d', { dayStart: today, taskSort: 1 })
  const target = mkRow('t', { dayStart: undefined })   // no-date group row
  const { moves, writes } = await runOnDrop({ todoList: [dragged, target], draggedId: 'd', target })
  assert.equal(moves.length, 0, 'no moveWithUndo announced (no false "moved" toast)')
  assert.equal(writes.length, 0, 'no store dispatch and no sort write (no no-op DB write)')
})

test('a genuine NO-DATE -> today drop still moves (regression guard for the no-op guard)', async () => {
  const dragged = mkRow('d', { dayStart: undefined })
  const target = mkRow('t', { dayStart: today })
  const { moves } = await runOnDrop({ todoList: [dragged, target], draggedId: 'd', target })
  assert.equal(moves.length, 1, 'real reschedule announced and applied')
  const patch = moves[0].apply && null
  assert.ok(moves[0].label !== undefined, 'move carries a label')
})

test('same-day reorder with a missing-taskSort row writes a deterministic clean order', async () => {
  const dragged = mkRow('c', { dayStart: today, taskSort: 1 })
  const target = mkRow('a', { dayStart: today, taskSort: 5 })
  const legacy = mkRow('b', { dayStart: today })       // missing taskSort: used to NaN-shuffle
  const { writes } = await runOnDrop({ todoList: [target, dragged, legacy], draggedId: 'c', target, dropAfter: false })
  const sortWrite = writes.find(w => w[0] === 'writeSort')
  assert.ok(sortWrite, 'reorder reached the batched sort write')
  assert.deepEqual(sortWrite[1], ['c', 'a', 'b'], 'dragged inserted above the target, missing-taskSort row sinks last — no NaN order')
})

// --- 4. timeline DST positioning ---

function compileTimeline () {
  const text = extractMethod('renderer/js/components/TomatoFocusRecordModal.vue', 'timeline ()')
  return new Function('dayShift', 'return { ' + text + ' }').call(null, dayShift).timeline
}

test('25h DST fall-back day: a late segment stays inside the 0-24h bar (no /86400000 overflow)', () => {
  const timeline = compileTimeline()
  const dayStart = +dayjs('2025-11-02T00:00:00').startOf('day') // America/New_York: 25h day
  assert.equal(dayShift(dayStart, 1) - dayStart, 25 * 3600000, 'fixture sanity: the day really is 25h under the test TZ')
  const lateStart = dayStart + 24.5 * 3600000 // second 23:30 wallclock occurrence
  const fakeThis = {
    selDayStart: dayStart,
    dayRecords: [{ startTime: lateStart, endTime: lateStart + 30 * 60000, focusDuration: 30, restDuration: 0 }],
    $t: k => k,
    dfmt: (ts, f) => String(ts),
    intervalText: () => '',
    $store: { state: { settings: {} } }
  }
  const day = timeline.call(fakeThis)
  assert.equal(day.segs.length, 1, 'segment rendered')
  const left = parseFloat(day.segs[0].style.left)
  const width = parseFloat(day.segs[0].style.width)
  assert.ok(left + width <= 100.001, `segment fits the bar (left+width=${left + width}); /86400000 gave ${((24.5 * 3600000) / DAY_MS) * 100}%`)
  assert.ok(Math.abs(left - (24.5 / 25) * 100) < 0.5, 'position follows the real 25h day span')
})
