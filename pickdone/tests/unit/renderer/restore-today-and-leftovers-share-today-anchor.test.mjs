/**
 * Restore-to-today and leftover migration read one "today" anchor (day-caliber regression).
 *
 * Bug 1: RecycleBinView.restore seeded its restore-to-today day from wall-clock
 * `dayjs().startOf('day')` instead of the reactive store owner (todo.todayTimestamp).
 * An app open across midnight restored "to today" onto the PREVIOUS calendar day until
 * the midnight tick fired. Fixed: restore reads this.$store.state.todo.todayTimestamp,
 * the same sanctioned source the sibling isOverdue already uses (W9). prependDate's
 * current-year side is aligned the same way.
 *
 * Bug 2: utils/leftovers.js (maybeAskLeftovers) built its asked-flag day, its
 * yesterday scan window and its move target from independent bare `dayjs()` reads.
 * Around the midnight tick the flag day and the window/move day could disagree
 * (flag said "asked today" while the window still scanned the previous day, or the
 * move landed on the wrong calendar day). Fixed: all day reads route through the
 * todayBounds primitives (today0 / dayShift / dayStart) off one anchor.
 *
 * Run: node --test tests/unit/renderer/restore-today-and-leftovers-share-today-anchor.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')

const RECYCLE = read('renderer/js/utils/../views/RecycleBinView.vue')

/* Extract a method body from a .vue <script> by name (same technique as the W9 suite). */
const fnSource = (src, name) => {
  const start = src.indexOf(name + ' (')
  assert.ok(start >= 0, `${name} (…) must exist in the component source`)
  const open = src.indexOf('{', start)
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(open + 1, i) }
  }
  assert.fail(`${name} body not balanced`)
}

const { today0, dayStart, dayShift } = await import(pathToFileURL(path.join(ROOT, 'renderer/js/utils/todayBounds.js')).href)
const { crossDayMovePatch } = await import(pathToFileURL(path.join(ROOT, 'renderer/js/utils/crossDayMove.js')).href)
const { isRepeatTask } = await import(pathToFileURL(path.join(ROOT, 'renderer/js/utils/confirm.js')).href)
const { maybeAskLeftovers } = await import(pathToFileURL(path.join(ROOT, 'renderer/js/utils/leftovers.js')).href)

/* ===================== Bug 1: RecycleBinView.restore-to-today anchor ===================== */

/** Evaluate the REAL restore() body against a fake component `this`. The store's reactive
 *  today owner is set to a STALE day (yesterday) — simulating an app open across midnight
 *  before the midnight tick. The wall clock still says today; the restore target must follow
 *  the store owner, not the wall clock. */
async function runRestore (row, storeToday) {
  const body = fnSource(RECYCLE, 'async restore')
  // eslint-disable-next-line no-new-func
  const restore = new Function(
    'dayjs', 'crossDayMovePatch', 'dayStart', 'isRepeatTask',
    `return async function (t, patchToToday) { ${body} }`
  )(/* dayjs */ () => ({ startOf: () => ({ valueOf: () => today0() }), year: () => new Date().getFullYear() }),
    crossDayMovePatch, dayStart, isRepeatTask)
  const dispatches = []
  const ctx = {
    _restoringId: null,
    $store: { state: { todo: { todayTimestamp: storeToday } }, dispatch: async (type, payload) => { dispatches.push({ type, payload }) } },
    $message: { success () {}, error () {} },
    $t: (k) => k
  }
  await restore.call(ctx, row, true)
  return { dispatches, ctx }
}

test('restore-to-today targets the store todayTimestamp, not the wall clock (midnight-open scenario)', async () => {
  const staleToday = dayShift(today0(), -1) // reactive owner still on yesterday
  const row = { taskId: 'r1', taskContent: 'bin row', repeatId: null, dayStart: dayShift(staleToday, -3), todoTime: 0 }
  const { dispatches } = await runRestore(row, staleToday)
  assert.equal(dispatches.length, 1, 'exactly one restoreFromRecycle dispatch')
  assert.equal(dispatches[0].type, 'todo/restoreFromRecycle')
  const patch = dispatches[0].payload.dayPatch
  assert.ok(patch, 'restore-to-today carries a dayPatch')
  assert.equal(patch.dayStart, staleToday,
    'the move target is the reactive store owner (yesterday here) — wall clock must not win')
  // wall clock genuinely says today; the old implementation would have targeted it and failed this test
  assert.notEqual(patch.dayStart, today0(), 'the un-routed wall-clock day is NOT the target')
})

test('restore-to-today keeps time-of-day anchoring through the shared crossDayMovePatch', async () => {
  const staleToday = dayShift(today0(), -1)
  const oldDay = dayShift(staleToday, -2)
  const row = { taskId: 'r2', taskContent: 'timed', repeatId: null, dayStart: oldDay, todoTime: oldDay + 14 * 3600000 }
  const { dispatches } = await runRestore(row, staleToday)
  const patch = dispatches[0].payload.dayPatch
  assert.equal(patch.todoTime, dayShift(row.todoTime, 2), '14:00 stays 14:00 on the target day')
})

test('restore with a picked (non-today) date carries no dayPatch', async () => {
  const body = fnSource(RECYCLE, 'async restore')
  // eslint-disable-next-line no-new-func
  const restore = new Function('dayjs', 'crossDayMovePatch', 'dayStart', 'isRepeatTask',
    `return async function (t, patchToToday) { ${body} }`)(
    () => ({ startOf: () => ({ valueOf: () => today0() }) }), crossDayMovePatch, dayStart, isRepeatTask)
  const dispatches = []
  await restore.call({
    _restoringId: null,
    $store: { state: { todo: { todayTimestamp: today0() } }, dispatch: async (type, payload) => { dispatches.push({ type, payload }) } },
    $message: { success () {}, error () {} },
    $t: (k) => k
  }, { taskId: 'r3', repeatId: null, dayStart: today0(), todoTime: 0 }, false)
  assert.equal(dispatches[0].payload.dayPatch, undefined, 'restore-to-original-date has no day patch')
})

test('prependDate formats a different-year row with the full-year copy (store-owner aligned)', () => {
  const body = fnSource(RECYCLE, 'prependDate')
  // eslint-disable-next-line no-new-func
  const prependDate = new Function('dayjs', 'FMT', `return function (t) { ${body} }`)(
    ts => ({ startOf: () => ({ valueOf: () => dayStart(ts), day: () => new Date(ts).getDay(), year: () => new Date(ts).getFullYear(), month: () => new Date(ts).getMonth(), date: () => new Date(ts).getDate(), format: () => 'FULL:' + new Date(ts).getFullYear() }), year: () => new Date(ts).getFullYear() }),
    { cnFull: 'YYYY' })
  const oldTs = new Date(2019, 5, 15).getTime() // a different calendar year than now
  const ctx = { $store: { state: { todo: { todayTimestamp: today0() } } }, $t: (k) => k, isOverdue: () => true }
  const label = prependDate.call(ctx, { dayStart: oldTs })
  assert.ok(label.includes('2019'), 'different-year row keeps the full-year label')
})

/* ===================== Bug 2: leftovers.js one-anchor day reads ===================== */

/** Drive maybeAskLeftovers against a fake store; yesterday's unfinished task must be moved
 *  onto the SAME anchor that the asked-flag records. */
async function runLeftovers ({ taskDayStart, todoTime }) {
  const metaWrites = []
  const dispatches = []
  const store = {
    state: { todo: { todoList: [{ taskId: 'L1', taskContent: 'leftover', delete: false, complete: false, repeatId: null, dayStart: taskDayStart, todoTime }] } },
    dispatch: async (type, payload) => { dispatches.push({ type, payload }); return Promise.resolve() }
  }
  const prevUI = globalThis.window.appUI
  const prevAPI = globalThis.window.todoAPI
  const prevLS = globalThis.localStorage
  const ls = {}
  globalThis.window.appUI = { $confirm: async () => {}, $message: Object.assign(() => {}, { success () {}, error () {}, closeAll () {} }) }
  globalThis.window.todoAPI = { dbCall: async (op, args) => { if (op === 'getMeta') return null; if (op === 'setMeta') metaWrites.push(args); return null } }
  globalThis.localStorage = { getItem: k => (k in ls ? ls[k] : null), setItem: (k, v) => { ls[k] = String(v) } }
  try { await maybeAskLeftovers(store) } catch (e) { assert.fail('outer catch must swallow: ' + e.message) }
  globalThis.window.appUI = prevUI
  globalThis.window.todoAPI = prevAPI
  globalThis.localStorage = prevLS
  return { metaWrites, dispatches }
}

const dateStr = ts => {
  const d = new Date(ts)
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

test('leftover move targets today0() and the asked flag records the same anchor day', async () => {
  const anchor = today0()
  const { metaWrites, dispatches } = await runLeftovers({ taskDayStart: dayShift(anchor, -1), todoTime: dayShift(anchor, -1) + 9 * 3600000 })
  const move = dispatches.find(d => d.type === 'todo/updateTodoFields')
  assert.ok(move, 'yesterday task was moved')
  assert.equal(move.payload.patch.dayStart, anchor, 'move patch targets the todayBounds today anchor')
  assert.equal(metaWrites.length, 1, 'asked flag written once after success')
  assert.equal(metaWrites[0][0], 'leftoverAskDate')
  assert.equal(metaWrites[0][1], dateStr(anchor), 'flag day string is the same anchor day as the move target')
})

test('leftover scan window is exactly the single calendar day before the anchor', async () => {
  const anchor = today0()
  // a task from TWO days ago must NOT be picked up (window is [anchor-1d, anchor-1ms])
  const old = dayShift(anchor, -2)
  const { dispatches } = await runLeftovers({ taskDayStart: old, todoTime: 0 })
  assert.equal(dispatches.length, 0, 'a two-days-old task is outside the yesterday window')
  // boundary: a task at the LAST ms of yesterday must be picked up
  const { dispatches: d2 } = await runLeftovers({ taskDayStart: dayShift(anchor, -1), todoTime: anchor - 1 })
  assert.ok(d2.some(d => d.type === 'todo/updateTodoFields'), 'last-ms-of-yesterday task is inside the window')
})

test('leftover move keeps time-of-day via dayStart primitive (no hour loss across the patch)', async () => {
  const anchor = today0()
  const yest = dayShift(anchor, -1)
  const { dispatches } = await runLeftovers({ taskDayStart: yest, todoTime: yest + 14 * 3600000 + 30 * 60000 })
  const move = dispatches.find(d => d.type === 'todo/updateTodoFields')
  assert.equal(move.payload.patch.todoTime, anchor + 14 * 3600000 + 30 * 60000, '14:30 lands at 14:30 today')
})
