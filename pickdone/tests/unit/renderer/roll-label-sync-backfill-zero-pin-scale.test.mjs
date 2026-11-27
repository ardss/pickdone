/**
 * W89 F1 — quick-add backfill zero guard, NL-date roll label sync, calendar
 * timeblock return anchor, timeline dedup key, and pin-sort scale.
 *
 *   [1] taskMenu manual backfill prompt rejects "0" (inputPattern [1-9]\d{0,2}) so the
 *       backfill Math.max(1, ·) clamp can no longer book a 1-minute phantom focus; the
 *       >600 over-cap warning path stays intact.
 *   [2] nlDate English branch: after the one-day corrective roll the chip label follows
 *       the rolled date for ALL relative day words (yesterday→today, weekend→tomorrow
 *       when Saturday's own time rolls to Sunday) — W41-F1 previously covered only 'today'.
 *   [3] CalendarView.setView: leaving timeblock rebuilds the grid at the cursor month
 *       (cursorTs) instead of always today — the destroyed-instance branch made the
 *       `this.cal ? ... : 0` fallback collapse to 0 on every timeblock round-trip.
 *   [4] chartModels.buildTimelineRows dedup: W89 triage RE-CONTRACTED back to the shipped key
 *       (tomatoId included) — the W25 doctrine makes same-minute salted double backfills LEGITIMATE
 *       ledger rows, so same-shape duplicates both count; the shape-only key would have hidden them.
 *   [5] main.js pin/unpin sentinels sit inside the shared reorderScale extremes
 *       (±9999) so TodoItem._writeSort's whole-table rewrite no longer normalizes the
 *       pinned row away from the scale.
 *
 * Run: node --test tests/unit/renderer/roll-label-sync-backfill-zero-pin-scale.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const importMod = p => import(pathToFileURL(path.join(ROOT, p)).href)

/* ---------- [1] manual backfill prompt rejects zero ---------- */

function capturePrompt (value) {
  let promptOpts = null
  const toasts = []
  const vm = {
    $store: {
      state: { tomato: { tomatoRecordList: [] }, todo: { todoList: [] } },
      commit: () => {}
    },
    $message: {
      error: m => toasts.push(['error', m]),
      success: m => toasts.push(['success', m]),
      warning: m => toasts.push(['warning', m])
    },
    $prompt: (msg, title, opts) => { promptOpts = opts; return Promise.resolve({ value }) },
    $t: k => k
  }
  return importMod('renderer/js/utils/taskMenu.js').then(({ buildTaskMenu }) => {
    const t = { taskId: 'task-1', taskContent: 'Write report', complete: false, tomato: true, estimate: 1 }
    const menu = buildTaskMenu(vm, t, { tomato: true })
    const item = menu.find(i => i.fn && i.label === 'statsG.DayRail.manualAdd')
    assert.ok(item, 'manual backfill menu item present')
    item.fn()
    return new Promise(resolve => setTimeout(() => resolve({ promptOpts, toasts, vm }), 0))
  })
}

test('[1a] the backfill prompt pattern rejects "0" — no phantom 1-minute focus', async () => {
  const { promptOpts } = await capturePrompt('0')
  assert.ok(promptOpts && promptOpts.inputPattern instanceof RegExp, 'prompt carries an inputPattern')
  assert.equal(promptOpts.inputPattern.test('0'), false, '"0" is rejected at the prompt')
  assert.equal(promptOpts.inputPattern.test('00'), false, 'padded zero is rejected too')
})

test('[1b] the pattern still accepts every legal duration (1..999)', async () => {
  const { promptOpts } = await capturePrompt('25')
  for (const v of ['1', '9', '25', '600', '999']) {
    assert.equal(promptOpts.inputPattern.test(v), true, `"${v}" still accepted`)
  }
})

test('[1c] the >600 over-cap path still warns instead of backfilling', async () => {
  let warn = 0
  let committed = 0
  const vm2 = {
    $store: { state: { tomato: { tomatoRecordList: [] }, todo: { todoList: [] } }, commit: () => { committed++ } },
    $message: { error: () => {}, success: () => {}, warning: () => { warn++ } },
    $prompt: () => Promise.resolve({ value: '601' }),
    $t: k => k
  }
  const { buildTaskMenu } = await importMod('renderer/js/utils/taskMenu.js')
  const t = { taskId: 'task-1', taskContent: 'x', complete: false, tomato: true, estimate: 1 }
  const item = buildTaskMenu(vm2, t, { tomato: true }).find(i => i.fn && i.label === 'statsG.DayRail.manualAdd')
  item.fn()
  await new Promise(r => setTimeout(r, 0))
  assert.equal(warn, 1, 'over-cap input warns')
  assert.equal(committed, 0, 'no record committed above the cap')
})

/* ---------- [2] nlDate roll label sync for yesterday/weekend ---------- */

test('[2a] "yesterday 3pm" that rolls lands today and the label follows (was "yesterday 15:00" on today)', async () => {
  const { parseNaturalDate } = await importMod('renderer/js/utils/nlDate.js')
  const { dayjs } = await importMod('renderer/js/utils/core.js')
  const base = dayjs('2026-05-02T16:00:00') // Saturday
  const r = parseNaturalDate('yesterday 3pm', base)
  assert.equal(r.date.format('YYYY-MM-DD HH:mm'), '2026-05-02 15:00', 'rolled +1 onto today')
  assert.equal(r.label, 'today 15:00', 'chip label follows the rolled date')
})

test('[2b] "weekend 3pm" on Saturday evening rolls to Sunday and reads tomorrow', async () => {
  const { parseNaturalDate } = await importMod('renderer/js/utils/nlDate.js')
  const { dayjs } = await importMod('renderer/js/utils/core.js')
  const base = dayjs('2026-05-02T16:00:00') // Saturday, 3pm already past
  const r = parseNaturalDate('weekend 3pm', base)
  assert.equal(r.date.format('YYYY-MM-DD HH:mm'), '2026-05-03 15:00', 'Saturday-own weekend time rolls +1')
  assert.equal(r.label, 'tomorrow 15:00', 'label matches the landed day (Sunday = tomorrow)')
})

test('[2c] no-roll cases keep their original labels (regression guard)', async () => {
  const { parseNaturalDate } = await importMod('renderer/js/utils/nlDate.js')
  const { dayjs } = await importMod('renderer/js/utils/core.js')
  const fri = dayjs('2026-05-01T10:00:00')
  const r = parseNaturalDate('weekend 3pm', fri)
  assert.equal(r.date.format('YYYY-MM-DD'), '2026-05-02', 'future weekend does not roll')
  assert.equal(r.label, 'weekend 15:00', 'unrolled label untouched')
  const pinned = dayjs('2026-05-02T16:00:00')
  const r2 = parseNaturalDate('jan 15 2020 3pm', pinned)
  assert.equal(r2.date.format('YYYY-MM-DD HH:mm'), '2020-01-15 15:00', 'year-pinned dates never roll')
  const r3 = parseNaturalDate('today 3pm', pinned)
  assert.equal(r3.date.format('YYYY-MM-DD HH:mm'), '2026-05-03 15:00', 'W41-F1 today→tomorrow roll intact')
  assert.equal(r3.label, 'tomorrow 15:00')
})

/* ---------- [3] CalendarView.setView returns at the cursor month ---------- */

function loadSetView () {
  const src = read('renderer/js/views/CalendarView.vue')
  const start = src.search(/^ {4}setView \(v\) \{/m)
  assert.ok(start > -1, 'setView found in CalendarView.vue')
  const open = src.indexOf('{', start)
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') { depth--; if (depth === 0) { return new Function('safeSet', 'return {\n' + src.slice(start, i + 1) + '\n}')(p => {}) } }
  }
  assert.fail('setView never closes')
}

const { dayjs } = await importMod('renderer/js/utils/core.js')
const CURSOR = +dayjs('2026-08-15').startOf('day')

function calVm () {
  const calls = { rendered: [], destroyed: 0, changeView: [] }
  const vm = {
    view: 'timeblock',
    cal: null,
    cursorTs: CURSOR,
    monthPop: true,
    $nextTick: fn => fn(),
    renderCalendar: arg => calls.rendered.push(arg),
    $route: { query: {} },
    $router: { replace: async () => {} }
  }
  return { vm, calls }
}

test('[3a] leaving timeblock rebuilds the grid at the cursor month, not today', () => {
  const { setView } = loadSetView()
  const { vm, calls } = calVm()
  setView.call(vm, 'dayGridMonth')
  assert.deepEqual(calls.rendered, [CURSOR], 'renderCalendar receives cursorTs (non-zero)')
  assert.equal(vm.view, 'dayGridMonth')
})

test('[3b] a zero cursor falls back to undefined (today default), not 0', () => {
  const { setView } = loadSetView()
  const { vm, calls } = calVm()
  vm.cursorTs = 0
  setView.call(vm, 'dayGridWeek')
  assert.deepEqual(calls.rendered, [undefined], 'renderCalendar(+cursorTs || undefined)')
})

test('[3c] entering timeblock still destroys the instance without a rebuild', () => {
  const { setView } = loadSetView()
  const { vm, calls } = calVm()
  vm.view = 'dayGridMonth'
  vm.cal = { destroy: () => { calls.destroyed++ } }
  setView.call(vm, 'timeblock')
  assert.equal(calls.destroyed, 1, 'instance destroyed')
  assert.equal(vm.cal, null)
  assert.deepEqual(calls.rendered, [], 'no renderCalendar call on entry')
})

test('[3d] an intact instance still uses changeView (no rebuild) — regression guard', () => {
  const { setView } = loadSetView()
  const { vm, calls } = calVm()
  vm.view = 'dayGridMonth'
  vm.cal = { changeView: v => calls.changeView.push(v) }
  setView.call(vm, 'dayGridWeek')
  assert.deepEqual(calls.changeView, ['dayGridWeek'])
  assert.deepEqual(calls.rendered, [], 'intact instance never rebuilds')
})

/* ---------- [4] buildTimelineRows dedup key ---------- */

test('[4a] two records with the same window/shape but different tomatoId BOTH count (W25: salted double backfill is legitimate)', async () => {
  const { buildTimelineRows } = await importMod('renderer/js/views/statistics/chartModels.js')
  const { dayjs } = await importMod('renderer/js/utils/core.js')
  const now = +dayjs('2026-06-05T12:00:00')
  const end = +dayjs('2026-06-05T10:00:00')
  const mk = id => ({ tomatoId: id, endTime: end, focusDuration: 25, restDuration: 0, focus: 'Report', succeed: true })
  const rows = buildTimelineRows({ records: [mk('a1'), mk('b2')], todos: [], t: k => k, now })
  const day = rows.find(r => r.dateKey === '2026-06-05')
  const units = (day.segments || []).filter(s => s.kind === 'unit')
  // W89 re-contract: the shipped key includes tomatoId so these salted twins are NOT collapsed —
  // two deliberate backfills of the same window are two ledger rows (W25 doctrine), both counting.
  assert.equal(units.length, 2, 'salted twins are two units, got ' + units.length)
  assert.equal(day.count, 2, 'both sessions counted')
  assert.equal(day.minutes, 50, 'both windows counted')
})

test('[4b] genuinely distinct sessions keep their own units', async () => {
  const { buildTimelineRows } = await importMod('renderer/js/views/statistics/chartModels.js')
  const { dayjs } = await importMod('renderer/js/utils/core.js')
  const now = +dayjs('2026-06-05T12:00:00')
  const end1 = +dayjs('2026-06-05T10:00:00')
  const end2 = +dayjs('2026-06-05T11:00:00')
  const rows = buildTimelineRows({
    records: [
      { tomatoId: 'a', endTime: end1, focusDuration: 25, restDuration: 0, focus: 'Report', succeed: true },
      { tomatoId: 'b', endTime: end2, focusDuration: 25, restDuration: 0, focus: 'Report', succeed: true }
    ],
    todos: [], t: k => k, now
  })
  const units = rows.flatMap(r => (r.segments || []).filter(s => s.kind === 'unit'))
  assert.equal(units.length, 2, 'different windows are two units')
  assert.equal(rows.find(r => r.dateKey === '2026-06-05').minutes, 50)
})

/* ---------- [5] pin/unpin sentinels stay inside the reorder scale ---------- */

function loadShortcutHandler () {
  const src = read('renderer/js/main.js')
  const anchor = 'window.todoAPI.onShortcutAction(action => {'
  const start = src.indexOf(anchor)
  assert.ok(start > -1, 'onShortcutAction handler found in main.js')
  const bodyStart = start + anchor.length
  let depth = 1
  let i = bodyStart
  while (depth > 0 && i < src.length) {
    const ch = src[i++]
    if (ch === '{') depth++
    else if (ch === '}') depth--
  }
  const inner = src.slice(bodyStart, i - 1)
  return new Function('store', 'modalOpen', 'router', 'focusQuickAdd', 'runSync', 'deleteWithUndo',
    'observeDispatch', 'normalizeSortMode', 'document', 'i18n', 'window',
    'return (' + 'action => {' + inner + '}' + ')')
}

function pinCtx () {
  const dispatched = []
  const captured = { cb: null }
  const fakeWindow = {
    appUI: { $message: { success: () => {}, error: () => {}, info: () => {} } },
    todoAPI: { onShortcutAction: cb => { captured.cb = cb } }
  }
  const store = {
    state: {
      ui: { rightSidebarTodoEdit: { taskId: 'p1' } },
      settings: { sortMode: 'custom' },
      todo: { todoList: [{ taskId: 'p1', taskContent: 'Pinned task' }] }
    },
    dispatch: (type, payload) => { dispatched.push({ type, payload }); return Promise.resolve() }
  }
  const handler = loadShortcutHandler()(
    store, () => false, { push: async () => {} }, () => {}, () => {},
    () => {}, { catch: () => {} }, m => m, { querySelector: () => null },
    { global: { t: k => k } }, fakeWindow
  )
  return { dispatched, fire: action => handler(action) }
}

test('[5a] pin writes taskSort 9999 — exactly the reorderScale top extreme', async () => {
  const { reorderScale } = await importMod('shared/sort-core.mjs')
  const { dispatched, fire } = pinCtx()
  fire('pinEvent')
  await new Promise(r => setTimeout(r, 0))
  const call = dispatched.find(d => d.type === 'todo/updateTodoFields')
  assert.ok(call, 'pin dispatches updateTodoFields')
  assert.equal(call.payload.patch.taskSort, 9999, 'pin sentinel = +9999 (scale top)')
  assert.equal(call.payload.patch.taskSort, reorderScale(1)[0], 'equals the scale index-0 value for any n')
})

test('[5b] unpin writes taskSort -9999 — exactly the reorderScale bottom extreme', async () => {
  const { dispatched, fire } = pinCtx()
  fire('unpinEvent')
  await new Promise(r => setTimeout(r, 0))
  const call = dispatched.find(d => d.type === 'todo/updateTodoFields')
  assert.ok(call, 'unpin dispatches updateTodoFields')
  assert.equal(call.payload.patch.taskSort, -9999, 'unpin sentinel = -9999 (scale bottom)')
})

test('[5c] sentinels never leave the ±9999 scale again', async () => {
  const { reorderScale } = await importMod('shared/sort-core.mjs')
  const { dispatched, fire } = pinCtx()
  fire('pinEvent'); fire('unpinEvent')
  await new Promise(r => setTimeout(r, 0))
  for (const d of dispatched) {
    const v = d.payload.patch.taskSort
    assert.ok(Math.abs(v) <= 9999, 'sentinel ' + v + ' inside the scale')
    assert.ok(reorderScale(7).some(s => Math.abs(s) >= Math.abs(v)), 'within the scale envelope')
  }
})
