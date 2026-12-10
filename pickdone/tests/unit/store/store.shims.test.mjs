// Consolidated unit suite (store, 23 pure modules).
import "../../support/shims.mjs"
import { describe, test } from 'vitest'
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"
import __u0_cat, { collectCascadeIds as __u0_collectCascadeIds } from "../../../renderer/js/store/category.js"
import __u1_category from "../../../renderer/js/store/category.js"
import { normKey as __u2_normKey } from "../../../shared/norm-key.mjs"
import { makeDoUpdateCategory as __u2_makeDoUpdateCategory } from "../../../renderer/js/store/helpers/categoryWrite.js"
import __u3_todo from "../../../renderer/js/store/todo.js"
import { buildViews as __u3_buildViews } from "../../../renderer/js/store/helpers/todoComputeViews.js"
import { buildReviewMetrics as __u4_buildReviewMetrics, indexTodosByTaskId as __u4_indexTodosByTaskId, pctDiff as __u4_pctDiff, doneTsOf as __u4_doneTsOf } from "../../../renderer/js/views/statistics/metrics.js"
import { composeReview as __u4_composeReview, kpiDelta as __u4_kpiDelta } from "../../../renderer/js/views/statistics/insights.js"
import { dayjs as __u4_dayjs, DAY_MS as __u4_DAY_MS } from "../../../renderer/js/utils/core.js"
import { FMT as __u5_FMT } from "../../../renderer/js/utils/core.js"
import { formatMMSS as __u6_rendererFormatMMSS } from "../../../renderer/js/utils/tomatoShared.js"
import __u7_tomato from "../../../renderer/js/store/tomato.js"
import { composeReview as __u8_composeReview } from "../../../renderer/js/views/statistics/insights.js"
import { resolveQuickAddDate as __u10_resolveQuickAddDate, reminderTsFromParse as __u10_reminderTsFromParse } from "../../../renderer/js/utils/quickAddDate.js"
import { todayMidnightMs as __u13_todayMidnightMs } from "../../support/clock.mjs"
import __u13_settings from "../../../renderer/js/store/settings.js"
import __u13_ui from "../../../renderer/js/store/ui.js"
import __u13_todo from "../../../renderer/js/store/todo.js"
import { buildViews as __u13_buildViews } from "../../../renderer/js/store/helpers/todoComputeViews.js"
import __u14_tomato from "../../../renderer/js/store/tomato.js"
import __u15_tomato from "../../../renderer/js/store/tomato.js"
import __u16_tomato from "../../../renderer/js/store/tomato.js"
import { FOCUS_MAX_MINUTES as __u16_FOCUS_MAX_MINUTES } from "../../../renderer/js/utils/limits.js"
import { historyPush as __u17_historyPush, historyBarrierCore as __u17_historyBarrierCore, historyUndoPop as __u17_historyUndoPop, historyRedoPush as __u17_historyRedoPush, persistSnapshotDiffCore as __u17_persistSnapshotDiffCore, undoStep as __u17_undoStep } from "../../../renderer/js/store/helpers/undo.js"
import { persistSnapshotDiffCore as __u18_persistSnapshotDiffCore } from "../../../renderer/js/store/helpers/undo.js"
import { historyPush as __u19_historyPush, historyBarrierCore as __u19_historyBarrierCore, historyUndoPop as __u19_historyUndoPop, historyRedoPush as __u19_historyRedoPush, persistSnapshotDiffCore as __u19_persistSnapshotDiffCore, undoStep as __u19_undoStep } from "../../../renderer/js/store/helpers/undo.js"
import { SETTING_ENUMS as __u20_SETTING_ENUMS, DEFAULT_SETTINGS as __u20_DEFAULT_SETTINGS } from "../../../renderer/js/store/settings.js"
import __u21_tomato from "../../../renderer/js/store/tomato.js"
import { buildReviewMetrics as __u22_buildReviewMetrics } from "../../../renderer/js/views/statistics/metrics.js"

describe("category-cascade-survives-cycles", () => {
  const cat = __u0_cat
  const collectCascadeIds = __u0_collectCascadeIds
  const mk = (categoryId, folderIs, folderId) => ({ categoryId, userId: 1, categoryName: 'c' + categoryId, categoryColor: '#000', createTime: 0, listSort: 0, folderIs, folderId, delete: false })

  test('collectCascadeIds survives an A↔B mutual-parent folder cycle', () => {
    const state = { list: [mk(1, true, 0), mk(2, true, 1), mk(3, false, 2)] }
    // Corrupt: B's folderId points at itself too (self-parent) and a cycle A→B→A
    state.list[1].folderId = 1 // B parented under itself
    state.list[0].folderId = 2 // A parented under B (cycle)
    const ids = collectCascadeIds(state, 1)
    assert.deepEqual([...new Set(ids)], ids, 'no duplicate ids emitted')
    assert.ok(ids.includes(1) && ids.includes(2) && ids.includes(3), 'whole cycle + leaf collected')
  })

  test('markCascade survives an A↔B mutual-parent cycle and marks every victim', () => {
    const state = { list: [mk(1, true, 0), mk(2, true, 1), mk(3, false, 2), mk(4, false, 1)] }
    state.list[0].folderId = 2 // A parented under B: cycle
    cat.mutations.markCascade(state, 1)
    for (const c of state.list) {
      assert.equal(c.delete, true, 'category ' + c.categoryId + ' marked deleted')
      assert.ok(c.deletedAt, 'deletedAt stamped for ' + c.categoryId)
    }
  })

  test('normal tree cascade unchanged by the visited guard', () => {
    const state = { list: [mk(1, true, 0), mk(2, true, 1), mk(3, false, 2)] }
    assert.deepEqual(collectCascadeIds(state, 1), [1, 2, 3])
    cat.mutations.markCascade(state, 1)
    assert.equal(state.list.filter(c => c.delete).length, 3)
  })
})

describe("category-dead-add-action-removed", () => {
  const category = __u1_category
  test('category store no longer exposes the always-true `add` action', () => {
    assert.equal(category.actions.add, undefined, 'dead always-true action removed')
    assert.equal(typeof category.actions.addCategory, 'function', 'awaited addCategory channel intact')
  })

  test('addCategory still routes through the real doAddCategory body (duplicate-name guard)', async () => {
    // behavior probe: the unique-name guard throws a coded error BEFORE any persist — proving the
    // channel runs the hoisted body, not a stub that unconditionally returns true.
    const state = { list: [{ categoryId: 'c1', categoryName: 'Work', categoryColor: '#123456', delete: false }] }
    await assert.rejects(
      () => category.actions.addCategory({ state }, { categoryName: 'work' }),
      e => e.code === 'CATEGORY_EXISTS'
    )
    assert.equal(state.list.length, 1, 'no row added for the rejected duplicate')
  })
})

describe("category-write-guard", () => {
  const normKey = __u2_normKey
  const makeDoUpdateCategory = __u2_makeDoUpdateCategory
  const rowOf = c => ({
    categoryId: c.id,
    categoryName: c.name,
    folderIs: !!c.isFolder,
    folderId: c.parentId || 0, // the store's root convention: folderId 0 = no parent
    delete: !!c.deleted
  })

  /** state.list shaped like the store's rows; stateRowView mirrors store/category.js: a
   *  FINDER factory (list -> id -> guard view), with string-wise id compare and 0 = no parent. */
  function makeState (rows) {
    const state = { list: rows.map(rowOf) }
    return {
      state,
      stateRowView: list => id => {
        const r = (list || []).find(c => c && String(c.categoryId) === String(id))
        return r ? { id: r.categoryId, isFolder: !!r.folderIs, deleted: !!r.delete, parentId: r.folderId || 0 } : null
      }
    }
  }

  function makeHarness (rows) {
    const { state, stateRowView } = makeState(rows)
    const persisted = []
    const persist = async list => { persisted.push(list.map(r => ({ ...r }))); return true }
    const doUpdateCategory = makeDoUpdateCategory({ persist, stateRowView })
    return { state, doUpdateCategory, persisted }
  }

  test('normKey folds NFKC, case and exotic whitespace into one comparison key', () => {
    assert.equal(normKey('Work'), 'work')
    assert.equal(normKey('Ｗｏｒｋ'), 'work', 'full-width letters fold to ASCII via NFKC')
    assert.equal(normKey('Work\u00A0'), 'work', 'NBSP is stripped')
    assert.equal(normKey('\u3000work\u200B'), 'work', 'ideographic + zero-width spaces are stripped')
    assert.equal(normKey('a\u2003b'), 'ab', 'em space is stripped')
    assert.equal(normKey(null), 'null', 'null coerces through String() instead of throwing')
    assert.equal(normKey(42), '42', 'numbers stringify')
  })

  test('a rename colliding with a live sibling after normalization throws coded CATEGORY_EXISTS', () => {
    const h = makeHarness([{ id: 1, name: 'Work' }, { id: 2, name: 'Play' }])
    assert.throws(
      () => h.doUpdateCategory(h.state, { categoryId: 2, categoryName: '  work ' }),
      e => e.code === 'CATEGORY_EXISTS',
      'the normalized compare catches the case/space-folded duplicate'
    )
    assert.equal(h.state.list[1].categoryName, 'Play', 'the list is untouched by the failed patch')
    assert.deepEqual(h.persisted, [], 'nothing persisted on the failure')
  })

  test('the uniqueness guard ignores tombstoned rows and the row being renamed itself', () => {
    const h = makeHarness([{ id: 1, name: 'work' }, { id: 2, name: 'x', deleted: true }])
    // renaming row 1 to its own normalized name is not a clash with itself
    return h.doUpdateCategory(h.state, { categoryId: 1, categoryName: 'WORK' }).then(ok => {
      assert.equal(ok, true, 'persist confirms the write')
      assert.equal(h.state.list[0].categoryName, 'WORK')
      assert.equal(h.state.list[1].categoryName, 'x', 'a tombstoned same-name row does not block the rename')
    })
  })

  test('a non-folder parent raises CATEGORY_NOT_FOLDER before the list mutates', () => {
    const h = makeHarness([{ id: 1, name: 'c0', isFolder: false }, { id: 2, name: 'c1', isFolder: false }])
    assert.throws(
      () => h.doUpdateCategory(h.state, { categoryId: 2, categoryName: 'c1', folderId: 1 }),
      e => e.code === 'CATEGORY_NOT_FOLDER'
    )
    assert.equal(h.state.list[1].folderId, 0, 'the refused patch leaves folderId untouched')
    assert.deepEqual(h.persisted, [], 'nothing persisted on the failure')
  })

  test('a folder parent that has no row is allowed (buffered sync children), then the patch lands', () => {
    const h = makeHarness([{ id: 1, name: 'c0', isFolder: false }])
    return h.doUpdateCategory(h.state, { categoryId: 1, categoryName: 'renamed', folderId: 'ghost' }).then(ok => {
      assert.equal(ok, true)
      assert.equal(h.state.list[0].folderId, 'ghost', 'the dangling parent rides through by contract')
      assert.equal(h.state.list[0].categoryName, 'renamed')
      assert.equal(h.persisted.length, 1, 'one persist confirmed the write')
    })
  })

  test('a nested folder patch is refused with CATEGORY_NESTED_FOLDER', () => {
    const h = makeHarness([{ id: 1, name: 'f1', isFolder: true }])
    assert.throws(
      () => h.doUpdateCategory(h.state, { categoryId: 1, folderId: 'f1' }),
      e => e.code === 'CATEGORY_NESTED_FOLDER'
    )
  })

  test('a self-parent folder is refused with CATEGORY_CYCLE', () => {
    const h = makeHarness([{ id: 1, name: 'f1', isFolder: true }])
    assert.throws(
      () => h.doUpdateCategory(h.state, { categoryId: 1, folderId: 1 }),
      e => e.code === 'CATEGORY_CYCLE'
    )
  })

  test('a patch for an unknown categoryId is a no-op resolving true', () => {
    const h = makeHarness([{ id: 1, name: 'c0' }])
    return h.doUpdateCategory(h.state, { categoryId: 99, categoryName: 'ghost patch' }).then(ok => {
      assert.equal(ok, true, 'the mutation resolves true without persisting')
      assert.deepEqual(h.persisted, [], 'no persist for a row that does not exist')
      assert.equal(h.state.list.length, 1)
    })
  })

  test('a name-less patch (folder only) skips the uniqueness guard and still persists', () => {
    const h = makeHarness([{ id: 1, name: 'c0' }])
    return h.doUpdateCategory(h.state, { categoryId: 1, folderIs: true }).then(ok => {
      assert.equal(ok, true)
      assert.equal(h.state.list[0].folderIs, true, 'the row became a folder')
      assert.equal(h.state.list[0].categoryName, 'c0', 'the name is untouched')
    })
  })
})

describe("cross-midnight-view-regroup", () => {
  const todo = __u3_todo
  const buildViews = __u3_buildViews
  const DAY = 86400000
  const midnightOf = ts => { const d = new Date(ts); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() }
  const today0 = midnightOf(Date.now())

  const T = (over = {}) => ({
    taskId: 't' + Math.random().toString(36).slice(2),
    taskContent: '任务', dayStart: today0, todoTime: today0, createTime: Date.now(),
    updateTime: Date.now(), complete: false, delete: false, taskSort: 0,
    ...over
  })

  const settings = { recycleBinAutoDeleteDays: 30 }
  const viewsOf = todoState => buildViews(todoState, settings)

  test('buildViews groups by the reactive todayTimestamp: a midnight flip alone re-buckets today rows into overdue', () => {
    const row = T({ taskId: 'a', dayStart: today0 })
    const before = viewsOf({ todoList: [row], recycleList: [], todayTimestamp: today0 })
    assert.deepEqual(before.todayTodoList.map(t => t.taskId), ['a'], 'precondition: on today\'s caliber the row is Today')
    // Quiet midnight: no row write, only the store's todayTimestamp rolls to the new day.
    const after = viewsOf({ todoList: [row], recycleList: [], todayTimestamp: today0 + DAY })
    assert.deepEqual(after.todayTodoList, [], 'the row left Today after the midnight flip')
    assert.ok(after.recent.expiredUncompleted.some(t => t.taskId === 'a'), 'the un-done row is now overdue')
    // 2026-12-06: the Today (Lab) view was retired — the retired x-next group must not linger.
    assert.ok(!('todayXNext' in after) && !('todayXOpen' in after), 'the retired TodayX groups are gone from buildViews output')
  })

  test('buildViews normalizes a non-midnight todayTimestamp to its own day (setTodayTs caliber)', () => {
    const row = T({ taskId: 'a', dayStart: today0 })
    const v = viewsOf({ todoList: [row], recycleList: [], todayTimestamp: today0 + 3600000 })
    assert.deepEqual(v.todayTodoList.map(t => t.taskId), ['a'], 'a same-day non-midnight basis still buckets as Today')
  })

  test('computeViews day-tick commits setTodayTs and bumps the viewEpoch invalidation token', async () => {
    const todoState = { todoList: [], recycleList: [], todayTimestamp: today0, viewEpoch: 0, holidayList: [] }
    const applied = []
    const ctx = {
      commit (name, payload) {
        applied.push(name)
        // apply the REAL mutations, the way the store would — the observable effect is the state change
        if (name === 'setTodayTs') todo.mutations.setTodayTs(todoState, payload)
        if (name === 'bumpViewEpoch') todo.mutations.bumpViewEpoch(todoState)
      },
      dispatch () { return Promise.resolve() },
      state: { todo: todoState, recycleList: todoState.recycleList }
    }
    await todo.actions.computeViews.call({ state: { todo: todoState } }, ctx)
    assert.ok(applied.includes('setTodayTs'), 'the grouping basis (todayTimestamp) is refreshed')
    assert.ok(applied.includes('bumpViewEpoch'), 'the explicit invalidation token is bumped')
    assert.equal(todoState.viewEpoch, 1, 'viewEpoch moved from 0 (a later getter read re-derives)')
    assert.equal(todoState.todayTimestamp, midnightOf(Date.now()), 'todayTimestamp is normalized to local midnight')
  })
})

describe("data-review-metrics-and-insights", () => {
  const buildReviewMetrics = __u4_buildReviewMetrics
  const indexTodosByTaskId = __u4_indexTodosByTaskId
  const pctDiff = __u4_pctDiff
  const doneTsOf = __u4_doneTsOf
  const composeReview = __u4_composeReview
  const kpiDelta = __u4_kpiDelta
  const dayjs = __u4_dayjs
  const DAY_MS = __u4_DAY_MS
  const catNameOf = id => ({ 1: '学习', 2: '工作' }[id] || '未分类')

  /** Builds a "this week" period (Monday 00:00 ~ now) */
  function thisWeek (now = dayjs()) {
    const start = +now.startOf('isoWeek').subtract(7, 'day')
    return { start, end: start + 7 * DAY_MS, label: '上周' }
  }

  const todo = (over = {}) => Object.assign({
    taskId: 't' + Math.random().toString(36).slice(2, 8),
    complete: false, completedAt: 0, updateTime: 0, createTime: 0,
    dayStart: 0, todoTime: 0, categoryId: 1, delete: false
  }, over)

  const record = (over = {}) => Object.assign({
    tomatoId: 'r' + Math.random().toString(36).slice(2, 8),
    endTime: 0, focusDuration: 25, restDuration: 5, succeed: true, focusTaskId: null
  }, over)

  test('pctDiff: null without a baseline; normal/zero-baseline/clamping', () => {
    assert.equal(pctDiff(10, null), null)
    assert.equal(pctDiff(10, 0), null)
    assert.equal(pctDiff(12, 10), 20)
    assert.equal(pctDiff(8, 10), -20)
    assert.equal(pctDiff(1000, 10), 199) // clamped
  })

  test('doneTsOf: completedAt takes precedence over updateTime', () => {
    assert.equal(doneTsOf({ completedAt: 2, updateTime: 3 }), 2)
    assert.equal(doneTsOf({ updateTime: 3 }), 3)
  })

  test('buildReviewMetrics: a normal week of data', () => {
    const now = dayjs()
    const start = +now.startOf('isoWeek').subtract(7, 'day')
    const todos = [
      todo({ complete: true, completedAt: start + DAY_MS, categoryId: 1 }),
      todo({ complete: true, completedAt: start + 2 * DAY_MS, categoryId: 2 }),
      todo({ complete: true, completedAt: start - 40 * DAY_MS }), // outside the period (history, used for the baseline)
      todo({ createTime: start + DAY_MS, dayStart: 0 }),          // added, incomplete
      todo({ delete: true, complete: true, completedAt: start + DAY_MS }) // deleted, not counted
    ]
    const records = [
      record({ endTime: start + 9 * 3600000 + 25 * 60000, focusDuration: 25, focusTaskId: 'x' }),
      record({ endTime: start + 10 * 3600000 + 25 * 60000, focusDuration: 25, focusTaskId: 'x' }),
      record({ endTime: start + 15 * 3600000 + 25 * 60000, focusDuration: 25, succeed: false })
    ]
    const m = buildReviewMetrics({ todos, records, catNameOf }, thisWeek(now))
    assert.equal(m.done, 2)
    assert.equal(m.added, 1)
    assert.equal(m.focusMins, 50)
    assert.equal(m.tomatoCount, 2)
    assert.equal(m.giveUps, 1)
    assert.ok(m.planned >= 0)
    assert.equal(m.catFocus[0].label, '未分类') // focusTaskId has no matching task
    assert.ok(m.doneByDay.length >= 1 && m.doneByDay.length <= 7)
    assert.ok(m.hourDist[9] === 25 && m.hourDist[10] === 25)
  })

  test('buildReviewMetrics: empty data does not throw; baseline is null', () => {
    const m = buildReviewMetrics({ todos: [], records: [], catNameOf }, thisWeek())
    assert.equal(m.done, 0)
    assert.equal(m.focusMins, 0)
    assert.equal(m.baseline.done, null)
    assert.equal(m.peakHours, null)
    assert.equal(m.doneRate, null)
  })

  test('buildReviewMetrics: baseline = the mean daily value of the previous 4 equal-length windows (last-7-days convention)', () => {
    const now = dayjs()
    const start = +now.subtract(7, 'day').startOf('day')
    const period = { start, end: +now, label: '近7天' }
    // The previous 4 equal-length 7-day windows each completed 10 -> baseline daily mean 10/7
    const todos = []
    for (let w = 1; w <= 4; w++) {
      const ws = start - w * 7 * DAY_MS
      for (let i = 0; i < 10; i++) todos.push(todo({ complete: true, completedAt: ws + i * 3600000 }))
    }
    const m = buildReviewMetrics({ todos, records: [], catNameOf }, period)
    const days = dayjs(period.end - 1).startOf('day').diff(dayjs(period.start).startOf('day'), 'day') + 1 // same convention as the implementation (end-1ms: partial today included, exclusive-midnight end excluded)
    assert.equal(m.days, days)
    assert.ok(Math.abs(m.baseline.done - 10 / days) < 0.01)
    const d = pctDiff(0, m.baseline.done)
    assert.equal(d, -100)
  })

  test('buildReviewMetrics: peak-hour identification', () => {
    const now = dayjs()
    const start = +now.startOf('isoWeek').subtract(7, 'day')
    const records = []
    for (let i = 0; i < 6; i++) records.push(record({ endTime: start + 9 * 3600000 + i * 3600000, focusDuration: 25 }))
    for (let i = 0; i < 1; i++) records.push(record({ endTime: start + 22 * 3600000 + i * 3600000, focusDuration: 25 }))
    const m = buildReviewMetrics({ todos: [], records, catNameOf }, thisWeek(now))
    // B14 (2026-10-02): peak = 2-hour window (2 bins, exclusive end). 6x25min spread over hours
    // 9-14 peaks at the (9,10) window = 50min of the 175min total; the former 3-bin sum (75min,
    // share ~43%) no longer matches the "2-hour window" copy the UI shows.
    assert.ok(m.peakHours)
    assert.equal(m.peakHours.startHour, 9)
    assert.equal(m.peakHours.endHour, 11, 'endHour is exclusive (h+2)')
    assert.equal(m.peakHours.share, 29)
  })

  test('composeReview: a calm period outputs a gentle summary with no fabricated insights', () => {
    const now = dayjs()
    const m = buildReviewMetrics({ todos: [], records: [], catNameOf }, thisWeek(now))
    const r = composeReview(m)
    // Architecture: composeReview returns i18n keys (resolved by the view layer); assert structure, not copy
    assert.equal(r.headline.toneKey, 'statsA.Insights.headlineRest')
    assert.ok(r.insights.some(i => i.id === 'quiet'))
    assert.equal(r.advice.length, 0)
  })

  test('composeReview: a too-low completion rate triggers the overload suggestion; insights <=5, suggestions <=2', () => {
    const now = dayjs()
    const start = +now.startOf('isoWeek').subtract(7, 'day')
    const todos = []
    for (let i = 0; i < 10; i++) {
      todos.push(todo({ dayStart: start + i * DAY_MS, createTime: start + i * DAY_MS }))
      if (i < 2) todos.push(todo({ dayStart: start + i * DAY_MS, complete: true, completedAt: start + i * DAY_MS + 3600000 }))
    }
    const m = buildReviewMetrics({ todos, records: [], catNameOf }, { start, end: +now, label: '本周' })
    const r = composeReview(m)
    assert.ok(r.insights.length <= 5)
    assert.ok(r.advice.length <= 2)
    assert.ok(r.advice.some(a => a.id === 'overload'))
  })

  test('composeReview: the streak rule triggers gently', () => {
    const now = dayjs()
    const todos = []
    for (let i = 0; i < 5; i++) todos.push(todo({ complete: true, completedAt: +now.startOf('day') - i * DAY_MS + 3600000 }))
    const m = buildReviewMetrics({ todos, records: [], catNameOf }, thisWeek(now))
    const r = composeReview(m)
    assert.ok(r.insights.some(i => i.id === 'streak'))
  })

  test('kpiDelta: returns null below the significance threshold (avoids noise)', () => {
    assert.equal(kpiDelta(103, 100), null) // +3% is not significant
    const d = kpiDelta(120, 100)
    assert.equal(d.dir, 'up')
    assert.match(d.pct, /^\+20%$/)
  })

  test('day-count conventions for a complete "last week" vs a partial "this week" period', () => {
    const now = dayjs()
    const s = +now.subtract(1, 'week').startOf('isoWeek').subtract(7, 'day')
    const lastWeek = { start: s, end: s + 7 * DAY_MS, label: '上周' }
    const m = buildReviewMetrics({ todos: [], records: [], catNameOf }, lastWeek)
    assert.equal(m.days, 7)
  })

  /* ---------- 番茄×完成交叉口径（taskFocus / giveupNotes / 交叉洞察）---------- */

  test('buildReviewMetrics: task-level focus aggregation (unlinked goes into the _free bucket)', () => {
    const now = dayjs()
    const start = +now.startOf('isoWeek').subtract(7, 'day')
    const records = [
      record({ endTime: start + 9 * 3600000, focusDuration: 25, focusTaskId: 'a' }),
      record({ endTime: start + 10 * 3600000, focusDuration: 25, focusTaskId: 'a' }),
      record({ endTime: start + 11 * 3600000, focusDuration: 25, focusTaskId: 'b' }),
      record({ endTime: start + 12 * 3600000, focusDuration: 25, focusTaskId: null })
    ]
    const m = buildReviewMetrics({ todos: [], records, catNameOf }, thisWeek(now))
    const byLabel = Object.fromEntries(m.taskFocus.map(i => [i.label, i.value]))
    assert.equal(byLabel.a, 50)
    assert.equal(byLabel.b, 25)
    assert.equal(byLabel._free, 25) // unlinked focus is listed separately, not lost
  })

  test('buildReviewMetrics: give-up notes collect non-empty abandon reasons with dates', () => {
    const now = dayjs()
    const start = +now.startOf('isoWeek').subtract(7, 'day')
    const records = [
      record({ tomatoId: 'gk1', endTime: start + 9 * 3600000, succeed: false, abandonReason: '被会议打断' }),
      record({ tomatoId: 'gk2', endTime: start + 10 * 3600000, succeed: false, abandonReason: '  ' }), // blank reason not recorded
      record({ tomatoId: 'gk3', endTime: start + 11 * 3600000, succeed: false }) // no reason field not recorded
    ]
    const m = buildReviewMetrics({ todos: [], records, catNameOf }, thisWeek(now))
    assert.equal(m.giveUps, 3)
    assert.equal(m.giveupNotes.length, 1)
    assert.equal(m.giveupNotes[0].text, '被会议打断')
    assert.match(m.giveupNotes[0].label, /^\d{2}\/\d{2}$/)
    // Stable per-record key (round3-ux-perf-finding-14): the view must not key these rows by index
    assert.equal(m.giveupNotes[0].key, 'gk1')
  })

  test('buildReviewMetrics: cross-metric days (focus≥25min counts as a focus day)', () => {
    const now = dayjs()
    const start = +now.startOf('isoWeek').subtract(7, 'day')
    const todos = [
      todo({ complete: true, completedAt: start + DAY_MS + 3600000 }),
      todo({ complete: true, completedAt: start + DAY_MS + 7200000 }),
      todo({ complete: true, completedAt: start + 3 * DAY_MS + 3600000 })
    ]
    const records = [
      // Day 1: 50 minutes focused + 2 completions; Day 2: 30 minutes focused + 0 completions; Day 3: 0 focus + 1 completion
      record({ endTime: start + DAY_MS + 9 * 3600000, focusDuration: 25 }),
      record({ endTime: start + DAY_MS + 10 * 3600000, focusDuration: 25 }),
      record({ endTime: start + 2 * DAY_MS + 9 * 3600000, focusDuration: 30 })
    ]
    const m = buildReviewMetrics({ todos, records, catNameOf }, thisWeek(now))
    assert.equal(m.focusNoDoneDays, 1)
    assert.equal(m.focusDaysAvgDone, 1)   // (2+0)/2
    assert.equal(m.noFocusDaysAvgDone, 1) // 1/1
  })

  test('composeReview: giveup-rate triggers on a high absolute abort ratio (no baseline needed)', () => {
    const now = dayjs()
    const start = +now.startOf('isoWeek').subtract(7, 'day')
    const records = [
      record({ endTime: start + 9 * 3600000, focusDuration: 25 }),
      record({ endTime: start + 10 * 3600000, succeed: false }),
      record({ endTime: start + 11 * 3600000, succeed: false }),
      record({ endTime: start + 12 * 3600000, succeed: false })
    ]
    const m = buildReviewMetrics({ todos: [], records, catNameOf }, thisWeek(now))
    const r = composeReview(m)
    assert.ok(r.insights.some(i => i.id === 'giveup-rate'))
  })

  test('composeReview: focus-no-done triggers when focus days leave no completions', () => {
    const now = dayjs()
    const start = +now.startOf('isoWeek').subtract(7, 'day')
    const records = []
    for (let i = 1; i <= 3; i++) records.push(record({ endTime: start + i * DAY_MS + 9 * 3600000, focusDuration: 25 }))
    const m = buildReviewMetrics({ todos: [], records, catNameOf }, thisWeek(now))
    assert.equal(m.focusNoDoneDays, 3)
    const r = composeReview(m)
    assert.ok(r.insights.some(i => i.id === 'focus-no-done'))
  })

  test('indexTodosByTaskId/windowCounts: duplicate taskIds resolve first-match (Array.find parity)', () => {
    // Regression: windowCounts used todos.find per record (O(R*T)). The first-wins Map must keep
    // exact Array.find first-match semantics when duplicate taskIds exist.
    const now = dayjs()
    const start = +now.startOf('isoWeek').subtract(7, 'day')
    const first = todo({ taskId: 'dup', categoryId: 1 })
    const second = todo({ taskId: 'dup', categoryId: 2 })
    const m = buildReviewMetrics({
      todos: [first, second, todo({ taskId: 'solo', categoryId: 2 })],
      records: [
        record({ endTime: start + 9 * 3600000, focusDuration: 25, focusTaskId: 'dup' }),
        record({ endTime: start + 10 * 3600000, focusDuration: 25, focusTaskId: 'solo' }),
        record({ endTime: start + 11 * 3600000, focusDuration: 25, focusTaskId: null })
      ],
      catNameOf
    }, thisWeek(now))
    const byLabel = Object.fromEntries(m.catFocus.map(i => [i.label, i.value]))
    // 'dup' focus (25min) is attributed to the FIRST task's category (学习=cat 1), not the later duplicate's
    assert.equal(byLabel['学习'], 25)
    // 'solo' (25min) hits the second todo's category; unlinked 25min goes to 未分类
    assert.equal(byLabel['工作'], 25)
    assert.equal(byLabel['未分类'], 25)
    // The index itself: first-wins on duplicates, present for every key
    const idx = indexTodosByTaskId([first, second])
    assert.equal(idx.get('dup'), first)
    assert.equal(idx.size, 1)
  })

  test('composeReview: sync-up triggers when focus days clearly out-complete no-focus days', () => {
    const now = dayjs()
    const start = +now.startOf('isoWeek').subtract(7, 'day')
    const todos = [
      // Focus day (Day 1): 3 completions; no-focus day (Day 2): 1 completion → avg 1
      todo({ complete: true, completedAt: start + DAY_MS + 3600000 }),
      todo({ complete: true, completedAt: start + DAY_MS + 7200000 }),
      todo({ complete: true, completedAt: start + DAY_MS + 10800000 }),
      todo({ complete: true, completedAt: start + 2 * DAY_MS + 3600000 })
    ]
    const records = [record({ endTime: start + DAY_MS + 9 * 3600000, focusDuration: 25 })]
    const m = buildReviewMetrics({ todos, records, catNameOf }, thisWeek(now))
    assert.equal(m.focusDaysAvgDone, 3)
    assert.equal(m.noFocusDaysAvgDone, 1)
    const r = composeReview(m)
    assert.ok(r.insights.some(i => i.id === 'sync-up'))
  })

  // D19: the delta rules must respect the same significance guard as the headline. A
  // small POSITIVE delta used to fall through to the "down" copy ("focus down 5%").
  const baseMetrics = over => Object.assign({
    label: "test", done: 3, added: 3, focusMins: 105, tomatoCount: 4, giveUps: 0,
    planned: 6, doneRate: 0.9, days: 1, doneByDay: [], hourDist: [], peakHours: null,
    catFocus: [], taskFocus: [], giveupNotes: [], focusDaysAvgDone: 0, noFocusDaysAvgDone: 0,
    baseline: { hasHistory: true, focus: 100, done: 3 }
  }, over)

  test("composeReview: delta rules honor the significance threshold and pick copy by sign", () => {
    // +5% (positive but below SIG=15): no delta insight at all, neutral headline
    const small = composeReview(baseMetrics())
    assert.ok(!small.insights.some(i => i.id === "focus-delta"))
    assert.equal(small.headline.toneKey, null)
    // +25%: up copy with the positive delta
    const up = composeReview(baseMetrics({ focusMins: 125 }))
    const upIns = up.insights.find(i => i.id === "focus-delta")
    assert.ok(upIns && upIns.mainKey.endsWith("focusDeltaUp"))
    assert.equal(upIns.mainParams.d, 25)
    // -25%: down copy with the magnitude (not the negative raw value)
    const down = composeReview(baseMetrics({ focusMins: 75 }))
    const dnIns = down.insights.find(i => i.id === "focus-delta")
    assert.ok(dnIns && dnIns.mainKey.endsWith("focusDeltaDown"))
    assert.equal(dnIns.mainParams.d, 25)
    // done-delta behaves the same way
    assert.ok(!composeReview(baseMetrics({ done: 3 })).insights.some(i => i.id === "done-delta" && true))
    const doneUp = composeReview(baseMetrics({ done: 5, baseline: { hasHistory: true, focus: 100, done: 4 } }))
    assert.ok(doneUp.insights.some(i => i.id === "done-delta" && i.mainKey.endsWith("doneDeltaUp")))
  })
})

describe("fmt-date-key-helpers", () => {
  const FMT = __u5_FMT
  const ROOT = path.resolve(import.meta.dirname, '../../..')
  const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

  test('FMT carries the dateKey and time members used by non-view files', () => {
    assert.equal(FMT.date, 'YYYY-MM-DD')
    assert.equal(FMT.time, 'HH:mm')
  })

  test('non-view migrated files contain no inline dateKey/time format literals', () => {
    for (const file of ['renderer/js/store/helpers/planChips.js', 'renderer/js/demo-data.js']) {
      const src = read(file)
      assert.ok(!src.includes("format('YYYY-MM-DD')"), `${file}: inline 'YYYY-MM-DD' must use FMT.date`)
      assert.ok(!src.includes("format('HH:mm')"), `${file}: inline 'HH:mm' must use FMT.time`)
    }
  })

  test('the migrated helpers still produce identical output through FMT', async () => {
    const { fmtChipDay } = await import(pathToFileURL(path.join(ROOT, 'renderer/js/store/helpers/planChips.js')).href)
    assert.equal(fmtChipDay(new Date('2026-09-12T08:30:00').getTime()), '2026-09-12')
  })
})

describe("format-mmss-contract", () => {
  const rendererFormatMMSS = __u6_rendererFormatMMSS
  const require = createRequire(import.meta.url)
  const { formatMMSS: mainFormatMMSS } = require('../../../shared/format-mmss.cjs')

  test('contract mirror: renderer formatMMSS matches shared/format-mmss.cjs exactly', () => {
    const fixtures = [
      0,
      75,
      3725, // mm may exceed 59 (taskbar semantics)
      5999,
      60,
      -1, // the finding: old tray copy rendered "-1:-1"
      -0.5,
      0.5, // fractional seconds floored
      1.999,
      'abc',
      NaN,
      undefined,
      null,
      '',
      '90', // numeric string coerces via Number()
      Number.MAX_SAFE_INTEGER,
    ]
    for (const f of fixtures) {
      assert.equal(rendererFormatMMSS(f), mainFormatMMSS(f),
        `formatMMSS twins diverged on ${String(f)}: renderer=${rendererFormatMMSS(f)} main=${mainFormatMMSS(f)}`)
    }
  })
})

describe("giveup-follows-shared-rest-state", () => {
  const tomato = __u7_tomato
  const LS_KEY = 'tomatoState'
  const CLAIM_KEY = 'tomatoLastPhaseDone'

  function seedShared (blob) {
    globalThis.localStorage.setItem(LS_KEY, JSON.stringify(Object.assign({ schemaV: 1 }, blob)))
  }

  function makeCtx (statePatch = {}) {
    const state = Object.assign({}, tomato.state, {
      status: 'default', startedAt: 0,
      tomatoTime: 25, restTime: 5, enableNotification: false,
      attachTodo: null, tomatoRecordList: [], todayTomatoCount: 0
    }, statePatch)
    const ctx = {
      state,
      rootState: { todo: { todoList: [] }, settings: {} },
      commit (m, p) { tomato.mutations[m] && tomato.mutations[m](state, p) },
      dispatch () { return Promise.resolve() }
    }
    return { ctx, state }
  }

  test('giveUp: 本窗陈旧 default、他窗已进入休息时,跟随共享休息态而不是杀掉它', async () => {
    globalThis.localStorage.removeItem(CLAIM_KEY)
    const restStartedAt = Date.now() - 30000 // 休息进行中(5 分钟休息刚开 30s)
    seedShared({ status: 'startRestTime', startedAt: restStartedAt, tomatoTime: 25, restTime: 5, remainSec: 270 })
    const { ctx, state } = makeCtx() // 本窗副本还是 default(storage 事件未达)
    await tomato.actions.giveUp(ctx, { record: true, reason: '想取消专注' })
    assert.equal(state.status, 'startRestTime', '刚开的休息不被盲写 default 杀掉')
    assert.equal(state.startedAt, restStartedAt, '跟随共享 startedAt')
    assert.equal(state.tomatoRecordList.length, 0, '休息期 giveUp 不产生任何账目')
  })

  test('giveUp: 本窗陈旧 default、他窗专注进行中时,原 startTomatoTime 分支行为保留(记放弃账)', async () => {
    globalThis.localStorage.removeItem(CLAIM_KEY)
    const startedAt = Date.now() - 10 * 60000
    seedShared({ status: 'startTomatoTime', startedAt, tomatoTime: 25, restTime: 5 })
    const { ctx, state } = makeCtx()
    await tomato.actions.giveUp(ctx, { record: true, reason: '测试' })
    assert.equal(state.tomatoRecordList.length, 1)
    assert.equal(state.tomatoRecordList[0].tomatoId, 'tmt_a_' + startedAt)
    assert.equal(state.tomatoRecordList[0].succeed, false)
    assert.equal(state.status, 'default')
  })
})

describe("insights-baseline-scaling", () => {
  const composeReview = __u8_composeReview
  const makeWeekMetrics = (over = {}) => Object.assign({
    label: 'This week',
    days: 7,
    done: 14,
    added: 14,
    focusMins: 350,
    tomatoCount: 14,
    giveUps: 0,
    planned: 14,
    doneRate: 1.0,
    doneByDay: [],
    hourDist: [],
    peakHours: null,
    catFocus: [],
    taskFocus: [],
    giveupNotes: [],
    focusNoDoneDays: 0,
    focusDaysAvgDone: null,
    noFocusDaysAvgDone: null,
    streak: 0,
    // Daily averages from metrics.js: 50 mins/day * 7 = 350, 2 done/day * 7 = 14
    baseline: { hasHistory: true, focus: 50, done: 2, giveUps: 0.5, doneRate: 1.0 }
  }, over)

  test('flat 7-day week against equal daily-average baseline produces no false delta insights or headline tone', () => {
    const res = composeReview(makeWeekMetrics())
    assert.equal(res.insights.find(i => i.id === 'focus-delta'), undefined)
    assert.equal(res.insights.find(i => i.id === 'done-delta'), undefined)
    assert.equal(res.insights.find(i => i.id === 'giveup-spike'), undefined)
    assert.equal(res.headline.toneKey, null)
  })

  test('genuine +25% 7-day focus and done deltas compute against scaled period baseline', () => {
    // 50 * 7 = 350 -> 438 (+25%); 2 * 7 = 14 -> 18 (+29%)
    const res = composeReview(makeWeekMetrics({ focusMins: 438, done: 18 }))
    const focusIns = res.insights.find(i => i.id === 'focus-delta')
    const doneIns = res.insights.find(i => i.id === 'done-delta')
    assert.ok(focusIns && focusIns.mainKey.endsWith('focusDeltaUp'))
    assert.equal(focusIns.mainParams.d, 25)
    assert.ok(doneIns && doneIns.mainKey.endsWith('doneDeltaUp'))
    assert.equal(doneIns.mainParams.d, 29)
    assert.ok(res.headline.toneKey && res.headline.toneKey.endsWith('headlineMore'))
  })

  test('giveup-spike compares period giveUps against daily-average baseline * days', () => {
    // Daily avg 0.5 * 7 = 3.5; 3 giveUps in the week is BELOW baseline -> no spike
    const normal = composeReview(makeWeekMetrics({ giveUps: 3 }))
    assert.equal(normal.insights.find(i => i.id === 'giveup-spike'), undefined)
    // 6 giveUps vs 3.5 baseline = +71% (>= 50%) -> spike fires
    const spike = composeReview(makeWeekMetrics({ giveUps: 6 }))
    assert.ok(spike.insights.find(i => i.id === 'giveup-spike'))
  })
})

describe("plan-chips-facade-identity", () => {
  const ROOT = path.resolve(import.meta.dirname, '../../..')
  const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

  test('planChips facade re-exports are the same function objects as utils/dayPlans', async () => {
    const facade = await import(pathToFileURL(path.join(ROOT, 'renderer/js/store/helpers/planChips.js')).href)
    const dayPlans = await import(pathToFileURL(path.join(ROOT, 'renderer/js/utils/dayPlans.js')).href)
    for (const name of ['moveTaskChips', 'clearTaskChips', 'snapshotForDelete', 'restoreSnapshot']) {
      assert.equal(typeof facade[name], 'function', `facade exports ${name}`)
      assert.equal(facade[name], dayPlans[name], `facade.${name} must be dayPlans' implementation (single source, no duplicate)`)
    }
  })

  test('undo.js and todo.js import the chip ops from the planChips facade, not dayPlans directly', () => {
    const OP_NAMES = ['moveTaskChips', 'clearTaskChips', 'snapshotForDelete', 'restoreSnapshot']
    for (const file of ['renderer/js/store/helpers/undo.js', 'renderer/js/store/todo.js']) {
      const src = read(file)
      for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*'([^']+)'/g)) {
        const names = m[1].split(',').map(s => s.trim()).filter(Boolean)
        const from = m[2]
        const hits = names.filter(n => OP_NAMES.includes(n))
        if (!hits.length) continue
        assert.ok(
          from.endsWith('planChips.js'),
          `${file} imports chip ops [${hits.join(', ')}] from '${from}' — must come from the planChips facade`
        )
      }
    }
    // The facade itself is the only store-layer module allowed to import the duplicated names from dayPlans
    const facadeSrc = read('renderer/js/store/helpers/planChips.js')
    assert.match(facadeSrc, /import\s*\{[^}]*moveTaskChips[^}]*\}\s*from\s*'\.\.\/\.\.\/utils\/dayPlans\.js'/)
  })
})

describe("quickadd-effective-date", () => {
  const resolveQuickAddDate = __u10_resolveQuickAddDate
  const reminderTsFromParse = __u10_reminderTsFromParse
  const TODAY = 1756500000000

  test('quickadd: user explicitly chooses no date -> 0; NL parsing no longer applies', () => {
    assert.equal(resolveQuickAddDate({ pickedDate: 0, parsedTs: 123, inTodoBox: false, todayTs: TODAY }), 0)
    assert.equal(resolveQuickAddDate({ pickedDate: 0, parsedTs: 123, inTodoBox: true, todayTs: TODAY }), 0)
  })

  test('quickadd: an explicitly picked date wins', () => {
    assert.equal(resolveQuickAddDate({ pickedDate: 999, parsedTs: 123, inTodoBox: false, todayTs: TODAY }), 999)
  })

  test('quickadd: the NL-parsed date applies when nothing is explicitly picked', () => {
    assert.equal(resolveQuickAddDate({ pickedDate: null, parsedTs: 777, inTodoBox: false, todayTs: TODAY }), 777)
  })

  test('quickadd: nothing specified - the inbox page defaults to 0 (into the inbox); other pages default to today', () => {
    assert.equal(resolveQuickAddDate({ pickedDate: null, parsedTs: null, inTodoBox: true, todayTs: TODAY }), 0)
    assert.equal(resolveQuickAddDate({ pickedDate: null, parsedTs: null, inTodoBox: false, todayTs: TODAY }), TODAY)
  })

  // [J1 journey-audit 2026-10-22] Selected non-today day in the today view is the add target:
  // the day view's empty state promises "add a task to this day"; defaulting to today silently
  // moved the row off the screen the user was looking at.
  test('quickadd: a selected non-today view day becomes the default target (no explicit date)', () => {
    const YESTERDAY = TODAY - 86400000
    const TOMORROW = TODAY + 86400000
    assert.equal(resolveQuickAddDate({ pickedDate: null, parsedTs: null, inTodoBox: false, todayTs: TODAY, viewDayTs: YESTERDAY }), YESTERDAY)
    assert.equal(resolveQuickAddDate({ pickedDate: null, parsedTs: null, inTodoBox: false, todayTs: TODAY, viewDayTs: TOMORROW }), TOMORROW)
  })

  test('quickadd: view day defaults keep every existing override intact', () => {
    const TOMORROW = TODAY + 86400000
    // explicit "no date" still wins (box/undated behavior unchanged)
    assert.equal(resolveQuickAddDate({ pickedDate: 0, parsedTs: 123, inTodoBox: false, todayTs: TODAY, viewDayTs: TOMORROW }), 0)
    // explicit pick still wins
    assert.equal(resolveQuickAddDate({ pickedDate: 999, parsedTs: null, inTodoBox: false, todayTs: TODAY, viewDayTs: TOMORROW }), 999)
    // NL-parsed date still wins
    assert.equal(resolveQuickAddDate({ pickedDate: null, parsedTs: 777, inTodoBox: false, todayTs: TODAY, viewDayTs: TOMORROW }), 777)
    // inbox page stays undated even with a view day selected
    assert.equal(resolveQuickAddDate({ pickedDate: null, parsedTs: null, inTodoBox: true, todayTs: TODAY, viewDayTs: TOMORROW }), 0)
    // a view day equal to today is a no-op
    assert.equal(resolveQuickAddDate({ pickedDate: null, parsedTs: null, inTodoBox: false, todayTs: TODAY, viewDayTs: TODAY }), TODAY)
    // absent/0 view day (other routes) keeps today
    assert.equal(resolveQuickAddDate({ pickedDate: null, parsedTs: null, inTodoBox: false, todayTs: TODAY, viewDayTs: 0 }), TODAY)
    assert.equal(resolveQuickAddDate({ pickedDate: null, parsedTs: null, inTodoBox: false, todayTs: TODAY }), TODAY)
  })

  // [P2 config-surface 2026-10-22] A time-bearing NL parse shows the time in the chip ("后天 09:30"),
  // so the created task must carry it as reminderTime — the old hardcoded todoReminderTime: 0 made
  // the quick-add silently promise a reminder it never set. The label gains a trailing 'HH:mm'
  // exactly when a parser branch consumed a time-of-day phrase.
  test('quickadd reminder: a time-bearing parse wires the reminder ts', () => {
    const TS = 1792704600000
    assert.equal(reminderTsFromParse({ pickedDate: null, parsed: { date: { valueOf: () => TS }, label: '后天 09:30' } }), TS)
    // time-only Chinese parse (no date words): same handoff
    assert.equal(reminderTsFromParse({ pickedDate: null, parsed: { date: { valueOf: () => TS }, label: '09:30' } }), TS)
    // English time phrase ('tomorrow 3pm' → 'tomorrow 15:00')
    assert.equal(reminderTsFromParse({ pickedDate: null, parsed: { date: { valueOf: () => TS }, label: 'tomorrow 15:00' } }), TS)
  })

  test('quickadd reminder: date-only parses and manual chips stay at 0', () => {
    const TS = 1792704600000
    // date-only parse: label has no trailing HH:mm
    assert.equal(reminderTsFromParse({ pickedDate: null, parsed: { date: { valueOf: () => TS }, label: '明天' } }), 0)
    assert.equal(reminderTsFromParse({ pickedDate: null, parsed: { date: { valueOf: () => TS }, label: '10月30日' } }), 0)
    assert.equal(reminderTsFromParse({ pickedDate: null, parsed: { date: { valueOf: () => TS }, label: 'next friday' } }), 0)
    // manual chip (any value, incl. explicit-clear 0) overrides the parsed date → no NL reminder
    assert.equal(reminderTsFromParse({ pickedDate: 123, parsed: { date: { valueOf: () => TS }, label: '明天 15:00' } }), 0)
    assert.equal(reminderTsFromParse({ pickedDate: 0, parsed: { date: { valueOf: () => TS }, label: '明天 15:00' } }), 0)
    // no parse at all
    assert.equal(reminderTsFromParse({ pickedDate: null, parsed: null }), 0)
    assert.equal(reminderTsFromParse({ pickedDate: null, parsed: { date: null, label: '' } }), 0)
  })
})

describe("repeat-defaults-null-tombstone", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  let seq = 0
  const importMod = () => import(pathToFileURL(path.join(ROOT, 'renderer/js/store/repeatSettings.js')).href + '?w24rep=' + (++seq))

  test('sanitize: null 键回落到声明的默认值(数组默认克隆,不共享引用)', async () => {
    const { sanitizeRepeatDefaults, REPEAT_DEFAULT_SETTINGS } = await importMod()
    const out = sanitizeRepeatDefaults({ repeatType: null, repeatWeekDays: null, repeatInterval: 3 })
    assert.equal(out.repeatType, REPEAT_DEFAULT_SETTINGS.repeatType, 'null repeatType → default enum')
    assert.deepEqual(out.repeatWeekDays, REPEAT_DEFAULT_SETTINGS.repeatWeekDays, 'null repeatWeekDays → default days')
    assert.notEqual(out.repeatWeekDays, REPEAT_DEFAULT_SETTINGS.repeatWeekDays, 'array default is CLONED (live-state mutation can never corrupt the module default)')
    assert.equal(out.repeatInterval, 3, 'a normal value passes through untouched')
  })

  test('sanitize: 全 null blob → 输出全部回落默认(等价于键缺席)', async () => {
    const { sanitizeRepeatDefaults, REPEAT_DEFAULT_SETTINGS } = await importMod()
    const blob = {}
    for (const k of Object.keys(REPEAT_DEFAULT_SETTINGS)) blob[k] = null
    const out = sanitizeRepeatDefaults(blob)
    for (const k of Object.keys(REPEAT_DEFAULT_SETTINGS)) {
      assert.deepEqual(out[k], REPEAT_DEFAULT_SETTINGS[k], `${k} resets to its declared default`)
    }
  })

  test('sanitize: 既有白名单语义不回归(未知键丢、undefined 丢、正常 blob 原样)', async () => {
    const { sanitizeRepeatDefaults } = await importMod()
    assert.deepEqual(sanitizeRepeatDefaults({ evilJunk: 1, schemaV: 9, repeatType: 'week' }), { repeatType: 'week' })
    assert.deepEqual(sanitizeRepeatDefaults({ repeatType: undefined, repeatInterval: 2 }), { repeatInterval: 2 })
    const good = { repeatType: 'month', repeatMonthDays: [1, 15], skipWeekends: true }
    assert.deepEqual(sanitizeRepeatDefaults(good), good)
    assert.deepEqual(sanitizeRepeatDefaults(null), {})
    assert.deepEqual(sanitizeRepeatDefaults('junk'), {})
    assert.deepEqual(sanitizeRepeatDefaults([1, 2]), {})
  })

  test('updateFromBlob: null 键把已座state 的用户值重置回默认(而非让 null 入座)', async () => {
    const mod = await importMod()
    const state = mod.default.state()
    state.repeatWeekCount = 10 // user value currently seated
    mod.default.mutations.updateFromBlob(state, { repeatWeekCount: null })
    assert.equal(state.repeatWeekCount, 52, 'null tombstone resets to the declared default (REPEAT_DEFAULTS.repeatWeekCount)')
    assert.equal(state.repeatWeekCount !== null, true, 'null never seats in live state')
  })
})

describe("rest-settle-cross-window-by-row-id", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  let seq = 0
  // fresh module instance per scenario (tomato.js carries the module-level _lastBookedFocus pointer)
  const importTomato = () => import(pathToFileURL(path.join(ROOT, 'renderer/js/store/tomato.js')).href + '?w24rest=' + (++seq))

  const LS_KEY = 'tomatoState'
  const CLAIM_KEY = 'tomatoLastPhaseDone'

  function seedShared (blob) {
    globalThis.localStorage.setItem(LS_KEY, JSON.stringify(Object.assign({ schemaV: 1 }, blob)))
  }

  function makeCtx (tomato, statePatch = {}) {
    const state = Object.assign({}, tomato.state, {
      status: 'default', startedAt: 0,
      tomatoTime: 25, restTime: 5, enableNotification: false,
      attachTodo: null, tomatoRecordList: [], todayTomatoCount: 0
    }, statePatch)
    const ctx = {
      state,
      rootState: { todo: { todoList: [] }, settings: {} },
      commit (m, p) { tomato.mutations[m] && tomato.mutations[m](state, p) },
      dispatch () { return Promise.resolve() }
    }
    return { ctx, state }
  }

  /** The booked focus row's endTime sits restStartedAt + 5s — OUTSIDE the ±2000ms scan window,
   *  i.e. exactly the gap the old fallback could not bridge. */
  function scenario () {
    const restStartedAt = Date.now() - 120000 // rest ran ~2 minutes → measured settle = 2
    const focusId = 'tmt_f_' + (restStartedAt - 60000) // plain-node mints are unsalted; deterministic
    return { restStartedAt, focusId, row: {
      tomatoId: focusId, endTime: restStartedAt + 5000, dateKey: '2026-10-31',
      focus: '', focusTaskId: null, focusDuration: 25, rest: 5, restDuration: 5, succeed: true, status: 'local'
    } }
  }

  test('结算窗带 blob 相位 id(_pendingRestRowId)时,5s 落差的行按 id 精确命中并结算', async () => {
    globalThis.localStorage.removeItem(CLAIM_KEY)
    const tomato = (await importTomato()).default
    const { restStartedAt, focusId, row } = scenario()
    // The phase blob as the CLOSED window A left it: rest phase + the booked row's id.
    seedShared({ status: 'startRestTime', startedAt: restStartedAt, tomatoTime: 25, restTime: 5, remainSec: 180, _pendingRestRowId: focusId })
    // The settling window's Vuex state as syncFromStorage left it: the blob's id applied (LOCAL_KEYS
    // don't cover it) plus the ledger copy reloaded from the DB broadcast.
    const { ctx, state } = makeCtx(tomato, { status: 'startRestTime', startedAt: restStartedAt, _pendingRestRowId: focusId, tomatoRecordList: [row] })
    await tomato.actions.finishRest(ctx)
    assert.equal(state.status, 'default', 'the rest phase finishes normally')
    assert.equal(state.tomatoRecordList[0].restDuration, 2, 'restDuration settled to the MEASURED value (was stuck at the planned 5)')
    assert.equal(state._pendingRestRowId, null, 'the pending id is consumed after the settle')
  })

  test('无 id(旧 blob)且 5s 落差时保持旧行为 — 时间窗兜底落空,不误结算', async () => {
    globalThis.localStorage.removeItem(CLAIM_KEY)
    const tomato = (await importTomato()).default
    const { restStartedAt, row } = scenario()
    seedShared({ status: 'startRestTime', startedAt: restStartedAt, tomatoTime: 25, restTime: 5, remainSec: 180 })
    const { ctx, state } = makeCtx(tomato, { status: 'startRestTime', startedAt: restStartedAt, tomatoRecordList: [row] })
    await tomato.actions.finishRest(ctx)
    assert.equal(state.status, 'default')
    assert.equal(state.tomatoRecordList[0].restDuration, 5, 'no id + outside the ±2000ms window → not settled (the documented old-blob gap)')
  })

  test('completeFocus 把 tomatoId 写进 LS 相位 blob(跨窗携带的证据)', async () => {
    globalThis.localStorage.removeItem(CLAIM_KEY)
    const tomato = (await importTomato()).default
    const startedAt = Date.now() - 10 * 60000
    seedShared({ status: 'startTomatoTime', startedAt, tomatoTime: 25, restTime: 5 })
    const { ctx, state } = makeCtx(tomato, { status: 'startTomatoTime', startedAt })
    await tomato.actions.completeFocus(ctx)
    const focusRow = state.tomatoRecordList.find(r => r && r.succeed === true)
    assert.ok(focusRow, 'the focus was booked')
    const blob = JSON.parse(globalThis.localStorage.getItem(LS_KEY))
    assert.equal(blob._pendingRestRowId, focusRow.tomatoId, 'the phase blob carries the booked row\'s tomatoId')
    assert.equal(blob.status, 'startRestTime')
  })
})

describe("settings-ui-todo-views-store", () => {
  const todayMidnightMs = __u13_todayMidnightMs
  const settings = __u13_settings
  const ui = __u13_ui
  const todo = __u13_todo
  const buildViews = __u13_buildViews
  const DAY = 86400000
  const today0 = todayMidnightMs() // D4 clock determinism: noon-anchored via tests/support/clock.mjs

  /* ---------- settings: merge and persistence ---------- */

  test('settings: updateSettings merges the patch and writes localStorage', async () => {
    const state = { ...settings.state }
    settings.mutations.updateSettings(state, { weatherEnabled: true, weatherCity: '上海' })
    assert.equal(state.weatherEnabled, true)
    assert.equal(state.weatherCity, '上海')
    // persist is a 150ms debounced write
    // [load-budget 2026-10-25] predicate poll (was sleep(250) = 1.67x on the 150ms debounce):
    // under load the debounce lands later than 250ms and the assert false-opped. Budget 3s.
    { const dl = Date.now() + 3000; while (!(globalThis.localStorage.getItem('settingsState') || '').includes('上海') && Date.now() < dl) await new Promise(r => setTimeout(r, 50)) }
    const saved = JSON.parse(globalThis.localStorage.getItem('settingsState'))
    assert.equal(saved.weatherCity, '上海')
  })

  test('settings: restore merges with DEFAULT_SETTINGS as the backstop', () => {
    const state = {}
    settings.mutations.restore(state, { colorMode: 'dark' })
    assert.equal(state.colorMode, 'dark')
    assert.equal(typeof state.recycleBinAutoDeleteDays, 'number')
    assert.equal(state.weekStartDay, 'mon')
  })

  test('settings: defaults - weather off by default, source open-meteo', () => {
    assert.equal(settings.state.weatherEnabled, false)
    assert.equal(settings.state.weatherSource, 'open-meteo')
  })

  /* ---------- ui: settings modal toggling (gear -> toggleSettings -> v-if) ---------- */

  test('ui: toggleSettings set-true/toggle/string-arg safety', () => {
    const s = { showSettingsModal: false }
    ui.mutations.toggleSettings(s, true)
    assert.equal(s.showSettingsModal, true)
    ui.mutations.toggleSettings(s, undefined)
    assert.equal(s.showSettingsModal, false)
    ui.mutations.toggleSettings(s, false)
    assert.equal(s.showSettingsModal, false)
  })

  /* ---------- todo: computeViews view-grouping semantics (driven by fake this/ctx) ---------- */

  function makeTodoCtx (todoState, settingsPatch = {}) {
    const committed = []
    const dispatched = []
    const resolved = { ...settings.state, recycleBinAutoDeleteDays: 30, ...settingsPatch }
    const ctx = {
      commit (name, payload) { committed.push([name, payload]) },
      dispatch (name, payload) { dispatched.push([name, payload]) },
      state: { todo: todoState, recycleList: todoState.recycleList },
      rootState: { settings: resolved }
    }
    const fakeThis = { state: { todo: todoState } }
    // The groups are a pure function now (they used to arrive as a `setViews` commit), so a test
    // reads them the same way the store's getter does.
    return { committed, dispatched, views: () => buildViews(todoState, resolved), run: () => todo.actions.computeViews.call(fakeThis, ctx) }
  }

  const baseTodoState = (todoList, recycleList = []) => ({
    todoList, recycleList, todayTimestamp: Date.now(), holidayList: []
  })
  const T = (over = {}) => ({
    taskId: 't' + Math.random().toString(36).slice(2),
    taskContent: '任务', dayStart: today0, todoTime: today0, createTime: Date.now(),
    updateTime: Date.now(), complete: false, delete: false, taskSort: 0,
    ...over
  })

  test('todo: computeViews - groups today/tomorrow/day-after/future/no-date/overdue-incomplete', async () => {
    const list = [
      T({ taskId: 'a', dayStart: today0 }),
      T({ taskId: 'b', dayStart: today0 + DAY }),
      T({ taskId: 'c', dayStart: today0 + 2 * DAY }),
      T({ taskId: 'd', dayStart: today0 + 10 * DAY }),
      T({ taskId: 'e', dayStart: 0 }),                       // no date
      T({ taskId: 'f', dayStart: today0 - 3 * DAY })         // overdue, incomplete
    ]
    const { dispatched, views, run } = makeTodoCtx(baseTodoState(list))
    await run()
    const v = views()
    assert.deepEqual(v.todayTodoList.map(t => t.taskId), ['a'])
    assert.equal(v.recent.tomorrow[0].taskId, 'b')
    assert.equal(v.recent.dayAfterTomorrow[0].taskId, 'c')
    assert.equal(v.recent.upcoming[0].taskId, 'd')
    assert.equal(v.recent.noDate[0].taskId, 'e')
    assert.equal(v.recent.expiredUncompleted[0].taskId, 'f')
    assert.equal(v.recent.expiredCompleted.length, 0)
    // purgeExpiredRecycle was triggered
    assert.ok(dispatched.some(([n]) => n === 'purgeExpiredRecycle'))
  })

  test('todo: today-completed grouped by completedAt (due yesterday, completed today -> completed today)', async () => {
    const list = [
      T({ taskId: 'done-today', dayStart: today0 - DAY, complete: true, completedAt: today0 + 3600000 }),
      T({ taskId: 'done-old', dayStart: today0 - 5 * DAY, complete: true, completedAt: today0 - 4 * DAY })
    ]
    const { views, run } = makeTodoCtx(baseTodoState(list))
    await run()
    const v = views()
    assert.deepEqual(v.todayDoneList.map(t => t.taskId), ['done-today'])
    // Expired-completed: dayStart < today and completion time within the retention window.
    // D5 2026-09-20 dedupe: done-today is already in todayDoneList, so it is excluded here.
    assert.deepEqual(v.recent.expiredCompleted.map(t => t.taskId), ['done-old']) // ascending by dayStart
  })

  test('todo: retention range "today" semantics', async () => {
    const twoDaysAgoDone = T({ taskId: 'old', dayStart: today0 - 2 * DAY, complete: true, completedAt: today0 - 2 * DAY })
    const { views, run } = makeTodoCtx(baseTodoState([twoDaysAgoDone]), { expiredCompletedTodoRange: 'today' })
    await run()
    assert.equal(views().recent.expiredCompleted.length, 0)

    const second = makeTodoCtx(baseTodoState([twoDaysAgoDone]), { expiredCompletedTodoRange: '7d' })
    await second.run()
    assert.equal(second.views().recent.expiredCompleted.length, 1)
  })

  test('todo: recycle-bin view sorted by update time descending + soft-deleted tasks stay out of live views', async () => {
    const list = [T({ taskId: 'live', dayStart: today0 })]
    const recycle = [
      T({ taskId: 'r1', delete: true, updateTime: 100 }),
      T({ taskId: 'r2', delete: true, updateTime: 200 })
    ]
    const { views, run } = makeTodoCtx(baseTodoState(list, recycle))
    await run()
    const v = views()
    assert.deepEqual(v.recycleBin.map(t => t.taskId), ['r2', 'r1'])
    assert.ok(!v.todayTodoList.some(t => t.taskId.startsWith('r')))
  })

  test('todo: purgeExpiredRecycle - only clears recycled tasks past retention; days=0 (never) is a no-op', async () => {
    const old = T({ taskId: 'old', delete: true, deletedAt: today0 - 31 * DAY })
    const fresh = T({ taskId: 'fresh', delete: true, deletedAt: today0 - DAY })
    {
      const dispatched = []
      const ctx = { state: { recycleList: [old, fresh] }, commit () {}, dispatch: async (n, p) => dispatched.push([n, p]), rootState: { settings: { recycleBinAutoDeleteDays: 30 } } }
      await todo.actions.purgeExpiredRecycle.call({}, ctx)
      const purge = dispatched.find(([n]) => n === 'purgeIds')
      assert.deepEqual(purge[1], ['old'])
    }
    {
      const dispatched = []
      const ctx = { state: { recycleList: [old] }, commit () {}, dispatch: async (n, p) => dispatched.push([n, p]), rootState: { settings: { recycleBinAutoDeleteDays: 0 } } }
      await todo.actions.purgeExpiredRecycle.call({}, ctx)
      assert.equal(dispatched.length, 0)
    }
  })

  test('todo: inbox sorting (by creation date descending) and count stats', async () => {
    const list = [
      T({ taskId: 'n1', dayStart: 0, createTime: 100 }),
      T({ taskId: 'n2', dayStart: 0, createTime: 300 }),
      T({ taskId: 'n3', dayStart: 0, createTime: 200 })
    ]
    const { views, run } = makeTodoCtx(baseTodoState(list), { todoBoxCategoryId: -1 })
    await run()
    const v = views()
    assert.deepEqual(v.todoBox.map(t => t.taskId), ['n2', 'n3', 'n1'])
    assert.equal(v.todoBoxCount, 3)
  })
})

describe("tomato-complete-focus-dedup-and-format", () => {
  const tomato = __u14_tomato
  // The i18n shim provides VueI18n; completeFocus's internal tt() uses the real lexicon
  // Audio does not exist in Node - completeFocus's try/catch swallows it, no stub needed

  function makeCtx (statePatch = {}) {
    const state = Object.assign({}, tomato.state, {
      status: 'startTomatoTime', startedAt: Date.now(),
      tomatoTime: 25, restTime: 5, enableNotification: false,
      attachTodo: { taskId: 't1', taskContent: '写周报' },
      tomatoRecordList: [], unSyncTomatoRecordList: [], todayTomatoCount: 0
    }, statePatch)
    const committed = []
    const dispatched = []
    const ctx = {
      state,
      rootState: { todo: { todoList: [{ taskId: 't1', estimate: 0 }] }, settings: {} },
      commit (m, p) {
        committed.push([m, p])
        tomato.mutations[m] && tomato.mutations[m](state, p)
      },
      dispatch (path, payload) {
        dispatched.push([path, payload])
        return Promise.resolve()
      }
    }
    return { ctx, state, committed, dispatched }
  }

  test('tomato: completeFocus dual-window concurrency books only one (CLAIM token + deterministic tomatoId)', async () => {
    globalThis.localStorage.removeItem('tomatoLastPhaseDone')
    const startedAt = Date.now()
    // Window A: completes first (advancing to the rest state)
    const a = makeCtx({ startedAt })
    await tomato.actions.completeFocus(a.ctx)
    assert.equal(a.state.tomatoRecordList.length, 1)
    assert.equal(a.state.tomatoRecordList[0].tomatoId, 'tmt_f_' + startedAt)
    assert.equal(a.state.todayTomatoCount, 1)
    assert.equal(a.state.status, 'startRestTime', 'enters rest after completion')
    // Window B: still holds the pre-completion old state (same startedAt); re-triggering in the same phase must be blocked by the token
    const b = makeCtx({ startedAt })
    await tomato.actions.completeFocus(b.ctx)
    assert.equal(b.state.tomatoRecordList.length, 0, 'the second window in the same phase is blocked by the CLAIM token')
    // A new phase (new startedAt) has a different token -> can book again
    globalThis.localStorage.removeItem('tomatoLastPhaseDone')
    const { ctx: ctx2, state: s2 } = makeCtx({ startedAt: Date.now() + 10 })
    await tomato.actions.completeFocus(ctx2)
    assert.equal(s2.tomatoRecordList.length, 1, 'a new focus phase is a new token and books normally')
  })

  test('tomato: addRecord dedups directly on the same tomatoId', () => {
    const state = { tomatoRecordList: [], unSyncTomatoRecordList: [] }
    tomato.mutations.addRecord(state, { tomatoId: 'x1', succeed: true })
    tomato.mutations.addRecord(state, { tomatoId: 'x1', succeed: true })
    assert.equal(state.tomatoRecordList.length, 1)
  })

  test('tomato: giveUp——idle 放弃不记账', () => {
    globalThis.localStorage.removeItem('tomatoLastPhaseDone')
    // 旧"暂停后放弃按已专注分钟记账"分支随 _paused 一起退役:status=default 时 giveUp 只重置,不产生记录
    const { ctx, state } = makeCtx({
      status: 'default', _wasResting: false,
      remainSec: 20 * 60, startedAt: 0
    })
    tomato.actions.giveUp(ctx, { record: true, reason: '临时有事' })
    assert.equal(state.tomatoRecordList.length, 0, '暂停态已不存在:idle giveUp 不记账')
    // idle state give up -> no booking
    globalThis.localStorage.removeItem('tomatoLastPhaseDone')
    const idle = makeCtx({ status: 'default', startedAt: 0 })
    tomato.actions.giveUp(idle.ctx, {})
    assert.equal(idle.state.tomatoRecordList.length, 0, 'nothing focused in the idle state to give up')
  })

  test('tomato: tick expiry flip goes through the shared decision (pure function already unit-tested; here the action wiring is verified)', async () => {
    const startedAt = Date.now() - 26 * 60000 // more than 25 minutes ago
    const { ctx, dispatched } = makeCtx({ startedAt })
    globalThis.localStorage.removeItem('tomatoLastPhaseDone')
    await tomato.actions.tick(ctx)
    assert.ok(dispatched.some(([p]) => p === 'completeFocus'), 'an expired focus triggers completeFocus')
    // Does not trigger before expiry
    const fresh = makeCtx({ startedAt: Date.now() })
    await tomato.actions.tick(fresh.ctx)
    assert.ok(!fresh.dispatched.some(([p]) => p === 'completeFocus'), 'does not trigger before expiry')
  })

  test('tomato: formatMMSS unified countdown copy (0/59/3600/negative boundaries)', async () => {
    const { formatMMSS } = await import('../../../renderer/js/utils/tomatoShared.js')
    assert.equal(formatMMSS(0), '00:00')
    assert.equal(formatMMSS(59), '00:59')
    assert.equal(formatMMSS(60), '01:00')
    assert.equal(formatMMSS(3600), '60:00', 'over 1 hour accumulates by minutes (historical pomodoro-bar convention)')
    assert.equal(formatMMSS(-5), '00:00', 'negatives clamp to 0, no minus sign')
    assert.equal(formatMMSS(undefined), '00:00')
  })

  test('tomato: remainSecOf click-instant time boundary - negative elapsed time must never gain a phantom extra second', async () => {
    const { remainSecOf } = await import('../../../renderer/js/utils/tomatoShared.js')
    const t0 = 1756344000000
    const TOTAL = 25 * 60
    // Exactly t=0: must be exactly the full 1500 seconds (25:00), not 1501
    assert.equal(remainSecOf('startTomatoTime', t0, 25, 5, t0), TOTAL)
    // The incident itself: now earlier than startedAt (display-layer tick timestamp lag) floored the negative fraction to -1 -> once flashed 25:01
    assert.equal(remainSecOf('startTomatoTime', t0, 25, 5, t0 - 1), TOTAL)
    assert.equal(remainSecOf('startTomatoTime', t0, 25, 5, t0 - 999), TOTAL)
    assert.equal(remainSecOf('startRestTime', t0, 25, 5, t0 - 500), 5 * 60, 'same-phase rest clamps to 0')
    // Within the first second: floor semantics kept (999ms still shows the full second; 1000ms decrements by 1)
    assert.equal(remainSecOf('startTomatoTime', t0, 25, 5, t0 + 999), TOTAL)
    assert.equal(remainSecOf('startTomatoTime', t0, 25, 5, t0 + 1000), TOTAL - 1)
    // Invariant sweep: for any millisecond offset within ±3s the remaining value never exceeds the total and never goes negative
    for (let off = -3000; off <= 3000; off++) {
      const r = remainSecOf('startTomatoTime', t0, 25, 5, t0 + off)
      assert.ok(r <= TOTAL && r >= 0, `offset=${off}ms out of range: ${r}`)
    }
  })

  test('tomato: formatMMSS(full seconds) must be 25:00 - the visible contract of the first frame after clicking start', async () => {
    const { formatMMSS } = await import('../../../renderer/js/utils/tomatoShared.js')
    assert.equal(formatMMSS(25 * 60), '25:00')
    assert.equal(formatMMSS(25 * 60 + 1), '25:01', 'over-total input is still displayed faithfully (defense lives elsewhere)')
  })
})

describe("tomato-completion-claim-per-phase", () => {
  const tomato = __u15_tomato
  const CLAIM_KEY = 'tomatoLastPhaseDone'

  function makeCtx (statePatch = {}) {
    const state = Object.assign({}, tomato.state, {
      status: 'startTomatoTime', startedAt: Date.now(),
      tomatoTime: 25, restTime: 5, enableNotification: false,
      attachTodo: null,
      tomatoRecordList: [], todayTomatoCount: 0
    }, statePatch)
    const dispatched = []
    const ctx = {
      state,
      rootState: { todo: { todoList: [] }, settings: {} },
      commit (m, p) { tomato.mutations[m] && tomato.mutations[m](state, p) },
      dispatch (path) { dispatched.push(path); return Promise.resolve() }
    }
    return { ctx, state, dispatched }
  }

  test('claim: 同相位认领标记是状态槽位——预置的陈旧认领(远超 1.5s)仍拒绝二次认领', async () => {
    globalThis.localStorage.removeItem(CLAIM_KEY)
    const startedAt = Date.now() - 60000 // 浮窗节流:tick 晚到 60s,远超旧 1.5s 窗
    // 模拟另一窗已在 >1.5s 前认领了同一相位(新格式即裸相位串)
    globalThis.localStorage.setItem(CLAIM_KEY, 'startTomatoTime:' + startedAt)
    const { ctx, state } = makeCtx({ startedAt })
    await tomato.actions.completeFocus(ctx)
    assert.equal(state.tomatoRecordList.length, 0, '同相位无论过多久都不能二次认领(旧时间窗代码此处会记 1 条)')
    assert.equal(state.todayTomatoCount, 0, '积分不入账(saveSnowGain 不触发)')
  })

  test('claim: 新相位正常认领;完成后同相位 giveUp 不产生第二条账目', async () => {
    globalThis.localStorage.removeItem(CLAIM_KEY)
    const startedAt = Date.now()
    const a = makeCtx({ startedAt })
    await tomato.actions.completeFocus(a.ctx)
    assert.equal(a.state.tomatoRecordList.length, 1)
    assert.equal(a.state.tomatoRecordList[0].tomatoId, 'tmt_f_' + startedAt)
    // 到点完成与用户点放弃同相位竞态:giveUp 的 claim 必须失败,且跟随他窗进入的休息态,不得追加放弃账
    const b = makeCtx({ startedAt }) // 模拟仍持有完成前瞬态的浮窗
    b.state.status = 'startTomatoTime'
    await tomato.actions.giveUp(b.ctx, { record: true, reason: '迟到 tick 的放弃' })
    const ids = b.state.tomatoRecordList.map(r => r.tomatoId)
    assert.ok(!ids.includes('tmt_a_' + startedAt), '同相位的 giveUp 不得再记放弃账(双保险:claim + 确定性 id)')
    // 新 startedAt = 新相位,可正常认领
    globalThis.localStorage.removeItem(CLAIM_KEY)
    const c = makeCtx({ startedAt: startedAt + 1000 })
    await tomato.actions.completeFocus(c.ctx)
    assert.equal(c.state.tomatoRecordList.length, 1, '新相位正常记账')
  })
})

describe("tomato-record-zero-minute", () => {
  const tomato = __u16_tomato
  const FOCUS_MAX_MINUTES = __u16_FOCUS_MAX_MINUTES
  function makeState (focusDuration = 25) {
    return {
      tomatoRecordList: [{
        tomatoId: 'tmt_f_1', endTime: Date.now(), dateKey: globalThis.window.dayjs(Date.now()).format('YYYY-MM-DD'),
        focusDuration, restDuration: 5, succeed: true
      }]
    }
  }

  test('updateRecord: a 0-minute focus correction stays 0 (giveUp ledger caliber)', () => {
    const s = makeState()
    tomato.mutations.updateRecord(s, { tomatoId: 'tmt_f_1', patch: { focusDuration: 0 } })
    assert.equal(s.tomatoRecordList[0].focusDuration, 0, '0 must not be inflated to 1')
  })

  test('updateRecord: sub-minute and negative corrections clamp down to 0, not 1', () => {
    for (const v of [0.2, 0.4, -3]) {
      const s = makeState()
      tomato.mutations.updateRecord(s, { tomatoId: 'tmt_f_1', patch: { focusDuration: v } })
      assert.equal(s.tomatoRecordList[0].focusDuration, 0, 'value ' + v + ' floors to 0')
    }
  })

  test('updateRecord: normal durations and the upper clamp are unchanged', () => {
    const s = makeState()
    tomato.mutations.updateRecord(s, { tomatoId: 'tmt_f_1', patch: { focusDuration: 30.6 } })
    assert.equal(s.tomatoRecordList[0].focusDuration, 31, 'rounding preserved')
    const s2 = makeState()
    tomato.mutations.updateRecord(s2, { tomatoId: 'tmt_f_1', patch: { focusDuration: FOCUS_MAX_MINUTES + 500 } })
    assert.equal(s2.tomatoRecordList[0].focusDuration, FOCUS_MAX_MINUTES, 'DB-layer parity cap intact')
    const s3 = makeState()
    tomato.mutations.updateRecord(s3, { tomatoId: 'tmt_f_1', patch: { focusDuration: null } })
    assert.equal(s3.tomatoRecordList[0].focusDuration, 25, 'absent patch leaves the field alone')
  })
})

describe("undo-barrier-local-create-tombstone", () => {
  const historyPush = __u17_historyPush
  const historyBarrierCore = __u17_historyBarrierCore
  const historyUndoPop = __u17_historyUndoPop
  const historyRedoPush = __u17_historyRedoPush
  const persistSnapshotDiffCore = __u17_persistSnapshotDiffCore
  const undoStep = __u17_undoStep
  const snapOf = s => JSON.stringify({ todoList: s.todoList, recycleList: s.recycleList })

  function makeState (rows) {
    return {
      todoList: rows, recycleList: [],
      undoStack: [], redoStack: [],
      _histBytes: 0, _histRedoBytes: 0, _histLastPushAt: 0, _histEpoch: 0
    }
  }

  /** Wire undoStep to a real (pure-function) state object with a persist collector — no Vuex. */
  function makeCtx (s, persisted) {
    return {
      state: s,
      commit (m, p) {
        if (m === 'historyUndoPop') historyUndoPop(s)
        else if (m === 'historyRedoPush') historyRedoPush(s, p)
        else if (m === 'historyRestore') { s.todoList = p.todoList; s.recycleList = p.recycleList }
        else if (m === 'historyPushKeepRedo') { s.undoStack.push(p) }
      },
      dispatch (action, payload) {
        if (action === 'persistSnapshotDiff') {
          return persistSnapshotDiffCore({ commit: () => {} }, payload, row => persisted.push(row))
        }
        return Promise.resolve()
      }
    }
  }

  test('undo across a barrier still tombstones a locally created task (stale baseline, id absent from the barrier snapshot)', async () => {
    const A1 = { taskId: 'A', taskContent: 'a v1', updateTime: 1000, version: 1, delete: false }
    const s = makeState([JSON.parse(JSON.stringify(A1))])
    // 1. Stale pre-reload baseline (epoch 0): snapshot of the A-only table
    historyPush(s, snapOf(s))

    // 2. Peer creates B; LAN-sync reloads with preserveHistory → barrier (epoch 1, barrier ids {A, B})
    const B = { taskId: 'B', taskContent: 'peer task', updateTime: 2000, version: 3, delete: false }
    s.todoList = [JSON.parse(JSON.stringify(A1)), B]
    historyBarrierCore(s)
    assert.equal(s._histEpoch, 1)
    assert.ok(s._histBarrierIds.has('A') && s._histBarrierIds.has('B'), 'the barrier records the post-reload id set')

    // 3. User creates C locally AFTER the reload, with no surviving pre-create undo step (the
    //    400ms merge-window skip swallows it) — C exists only in the live table, not in any snapshot.
    const C = { taskId: 'C', taskContent: 'my new task', updateTime: 3000, version: 1, delete: false }
    s.todoList = [JSON.parse(JSON.stringify(A1)), JSON.parse(JSON.stringify(B)), C]

    // 4. Undo crosses the barrier: pops the stale epoch-0 entry. C is absent from the stale
    //    baseline AND absent from the barrier id set → the tombstone must fire.
    const persisted = []
    const ctx = makeCtx(s, persisted)
    const r = await undoStep(ctx, ctx)
    assert.ok(r && r.ok)
    const tombstone = persisted.find(row => row.taskId === 'C')
    assert.ok(tombstone && tombstone.delete === true && tombstone.status === 'delete',
      'the locally created (post-reload) task gets its propagating soft-delete tombstone even on a stale-epoch undo')
    assert.ok(s.todoList.some(t => t.taskId === 'A'), 'the stale baseline restores A in memory (undo still works)')
    assert.equal(s.todoList.some(t => t.taskId === 'B'), true, 'the peer-created row stays live in the table')
    assert.ok(!persisted.some(row => row.taskId === 'B'), 'the peer-created row is never written by the stale undo')
    assert.equal(s.todoList.some(t => t.taskId === 'C'), false, 'C is durably gone, not just hidden in memory')
  })

  test('undo across a barrier still skips peer-delivered ids (peer protection intact)', async () => {
    const A1 = { taskId: 'A', taskContent: 'a v1', updateTime: 1000, version: 1, delete: false }
    const s = makeState([JSON.parse(JSON.stringify(A1))])
    historyPush(s, snapOf(s))
    const B = { taskId: 'B', taskContent: 'peer task', updateTime: 2000, version: 3, delete: false }
    s.todoList = [JSON.parse(JSON.stringify(A1)), B]
    historyBarrierCore(s)
    // No post-reload pushes: undo immediately pops the stale epoch-0 baseline (B present in the
    // barrier id set → protected even though the baseline never saw it).
    const persisted = []
    const ctx = makeCtx(s, persisted)
    await undoStep(ctx, ctx)
    assert.equal(persisted.find(row => row.taskId === 'B'), undefined,
      'a peer-delivered id seen by the barrier snapshot stays protected on a stale-epoch undo')
  })

  test('persistSnapshotDiffCore without barrierIds keeps the plain allowDeletes gate (call-shape compatible)', async () => {
    const from = { todoList: [{ taskId: 'X', updateTime: 2, dayStart: 0 }], recycleList: [] }
    const to = { todoList: [], recycleList: [] }
    const writes = []
    await persistSnapshotDiffCore({ commit: () => {} }, { from, to, allowDeletes: false }, r => writes.push(r))
    assert.equal(writes.length, 0, 'no barrier context + stale epoch = no tombstone (old contract)')
  })
})

describe("undo-create-redelete-resets-version", () => {
  const persistSnapshotDiffCore = __u18_persistSnapshotDiffCore
  function makeCtx () {
    const upserted = []
    const persisted = []
    const ctx = {
      commit (m, row) { if (m === 'upsertLocal') upserted.push(row) },
      state: {}
    }
    const safeUpsert = row => persisted.push(row)
    return { ctx, safeUpsert, upserted, persisted }
  }

  test('undo-of-create re-delete resets version to 0 so the delete propagates through syncTodos', async () => {
    const { ctx, safeUpsert, upserted, persisted } = makeCtx()
    // The task was created on the server (version acked > 0), then the undo snapshot drops it
    const from = { todoList: [{ taskId: 'T1', taskContent: 'x', delete: false, version: 5, updateTime: 1 }], recycleList: [] }
    const to = { todoList: [], recycleList: [] }
    await persistSnapshotDiffCore.call(ctx, ctx, { from, to }, safeUpsert)
    assert.equal(persisted.length, 1, 'the dropped row is soft-deleted exactly once')
    assert.equal(persisted[0].delete, true)
    assert.equal(persisted[0].status, 'delete')
    assert.equal(persisted[0].version, 0, 'version reset to 0 (was: kept 5 → syncTodos filter excluded the delete forever)')
    assert.equal(upserted[0].version, 0, 'the local merge carries the same reset')
  })
})

describe("undo-reload-barrier-protects-peer-tasks", () => {
  const historyPush = __u19_historyPush
  const historyBarrierCore = __u19_historyBarrierCore
  const historyUndoPop = __u19_historyUndoPop
  const historyRedoPush = __u19_historyRedoPush
  const persistSnapshotDiffCore = __u19_persistSnapshotDiffCore
  const undoStep = __u19_undoStep
  const snapOf = s => JSON.stringify({ todoList: s.todoList, recycleList: s.recycleList })

  function makeState (rows) {
    return {
      todoList: rows, recycleList: [],
      undoStack: [], redoStack: [],
      _histBytes: 0, _histRedoBytes: 0, _histLastPushAt: 0, _histEpoch: 0
    }
  }

  /** Wire undoStep to a real (pure-function) state object with a persist collector — no Vuex. */
  function makeCtx (s, persisted) {
    return {
      state: s,
      commit (m, p) {
        if (m === 'historyUndoPop') historyUndoPop(s)
        else if (m === 'historyRedoPush') historyRedoPush(s, p)
        else if (m === 'historyRestore') { s.todoList = p.todoList; s.recycleList = p.recycleList }
        else if (m === 'historyPushKeepRedo') { s.undoStack.push(p) } // length bookkeeping not needed here
      },
      dispatch (action, payload) {
        if (action === 'persistSnapshotDiff') {
          return persistSnapshotDiffCore({ commit: () => {} }, payload, row => persisted.push(row))
        }
        return Promise.resolve()
      }
    }
  }

  test('undo across a preserveHistory reload does NOT tombstone the peer-created task', async () => {
    const A1 = { taskId: 'A', taskContent: 'a v1', updateTime: 1000, version: 1, delete: false }
    const s = makeState([JSON.parse(JSON.stringify(A1))])
    // 1. Local edit history BEFORE the inbound sync: snapshot taken of A-only table (stale baseline)
    historyPush(s, snapOf(s))
    assert.equal(s.undoStack.length, 1)

    // 2. Peer creates task B; LAN-sync applies it and reloads with preserveHistory → barrier
    const B = { taskId: 'B', taskContent: 'peer task', updateTime: 2000, version: 3, delete: false }
    s.todoList = [JSON.parse(JSON.stringify(A1)), B]
    historyBarrierCore(s)
    assert.equal(s._histEpoch, 1, 'barrier bumps the reload epoch')
    assert.equal(s.redoStack.length, 0, 'barrier clears the (meaningless) redo stack')
    assert.equal(JSON.parse(s.undoStack.at(-1))._e, 1, 'barrier entry is tagged with the new epoch')

    // 3. User edits A locally after the reload (snapshot pushed BEFORE the edit, like subscribeAction), then hits undo twice
    const A2 = { ...A1, taskContent: 'a v2', updateTime: 3000, version: 2 }
    historyPush(s, snapOf(s)) // pre-edit snapshot
    s.todoList = [A2, JSON.parse(JSON.stringify(B))]
    assert.equal(JSON.parse(s.undoStack.at(-1))._e, 1, 'post-barrier pushes carry the current epoch')

    const persisted = []
    const ctx = makeCtx(s, persisted)

    // First undo: pops the post-barrier entry → restores A v1; B untouched, no deletes at all
    const r1 = await undoStep(ctx, ctx)
    assert.ok(r1 && r1.ok)
    assert.equal(s.todoList.some(t => t.taskId === 'B'), true, 'B still live in the table after first undo')
    assert.ok(!persisted.some(r => r.taskId === 'B'), 'B never persisted')
    assert.ok(persisted.some(r => r.taskId === 'A' && !r.delete), 'local edit A still undoable (A restored)')

    // Second undo: pops the STALE pre-sync entry (epoch 0 ≠ 1). B must NOT be tombstoned.
    persisted.length = 0
    const r2 = await undoStep(ctx, ctx)
    assert.ok(r2 && r2.ok)
    assert.equal(s.todoList.some(t => t.taskId === 'B'), true, 'B still live in the table after stale undo')
    const bRow = persisted.find(r => r.taskId === 'B')
    assert.equal(bRow, undefined,
      'stale-epoch baseline must not emit a delete:true tombstone for the peer-created id')
  })

  test('plain offline undo-of-create still soft-deletes (no barrier in session)', async () => {
    const s = makeState([])
    const C = { taskId: 'C', taskContent: 'created', updateTime: 10, version: 0, delete: false }
    // Snapshot taken before the create (untagged → epoch 0 = current, no barrier ever happened)
    historyPush(s, snapOf(s))
    s.todoList = [JSON.parse(JSON.stringify(C))]
    const persisted = []
    const ctx = makeCtx(s, persisted)
    await undoStep(ctx, ctx)
    const del = persisted.find(r => r.taskId === 'C')
    assert.ok(del && del.delete === true && del.version === 0,
      'offline undo-of-create keeps its propagating soft delete (G1 semantics intact)')
  })

  test('redo stack entries never survive a barrier into a stale epoch', async () => {
    const s = makeState([{ taskId: 'X', taskContent: 'x', updateTime: 1, version: 1, delete: false }])
    historyPush(s, snapOf(s))
    historyRedoPush(s, snapOf(s)) // simulate a leftover redo entry
    s.todoList = [] // peer deleted X; reload
    historyBarrierCore(s)
    assert.equal(s.redoStack.length, 0, 'redo across an inbound sync is voided at the barrier')
  })
})

describe("unit-settings-schema", () => {
  const SETTING_ENUMS = __u20_SETTING_ENUMS
  const DEFAULT_SETTINGS = __u20_DEFAULT_SETTINGS
  test('SETTING_ENUMS covers every enum key in DEFAULT_SETTINGS and the defaults are valid', () => {
    for (const [key, options] of Object.entries(SETTING_ENUMS)) {
      const values = options.map(o => o.v)
      assert.ok(values.length >= 2, `${key} enum needs at least 2 options`)
      if (DEFAULT_SETTINGS[key] !== undefined && DEFAULT_SETTINGS[key] !== '') {
        assert.ok(values.includes(DEFAULT_SETTINGS[key]), `${key} default ${DEFAULT_SETTINGS[key]} is not within [${values}]`)
      }
      for (const o of options) assert.ok(o.l, `${key} option ${o.v} is missing its copy key`)
    }
  })

  test('every enum option v is unique (dropdowns/radios must not repeat values)', () => {
    for (const [key, options] of Object.entries(SETTING_ENUMS)) {
      assert.equal(new Set(options.map(o => o.v)).size, options.length, `${key} has duplicate enum values`)
    }
  })
})

describe("update-record-rejects-invalid-endtime", () => {
  const tomato = __u21_tomato
  const DAY = 86400000

  function makeState () {
    return {
      tomatoRecordList: [{
        tomatoId: 'tmt_f_1', endTime: Date.now(), dateKey: tomatoSafe(), focusDuration: 25, restDuration: 5, succeed: true
      }]
    }
  }
  // dateKey 与 endTime 同日(用被测模块同款 dayjs 约定)
  function tomatoSafe () {
    return tomatoDayjs(Date.now())
  }
  function tomatoDayjs (ts) {
    return globalThis.window.dayjs(ts).format('YYYY-MM-DD')
  }

  test('updateRecord: endTime 无效值(0/负数/NaN)整字段拒绝,不产生 1970 桶', () => {
    for (const bad of [0, -5, NaN]) {
      const s = makeState()
      const before = s.tomatoRecordList[0]
      tomato.mutations.updateRecord(s, { tomatoId: 'tmt_f_1', patch: { endTime: bad, focusDuration: 30 } })
      const rec = s.tomatoRecordList[0]
      assert.equal(rec.endTime, before.endTime, 'endTime=' + bad + ' 被拒绝,原值保留')
      assert.equal(rec.dateKey, before.dateKey, 'dateKey 不被重导到 1970 桶')
      assert.equal(rec.focusDuration, 30, '同一 patch 里的有效字段照常生效')
    }
  })

  test('updateRecord: 有效 endTime 照常更新并重导 dateKey(原行为保留)', () => {
    const s = makeState()
    const yesterday = Date.now() - DAY
    tomato.mutations.updateRecord(s, { tomatoId: 'tmt_f_1', patch: { endTime: yesterday } })
    const rec = s.tomatoRecordList[0]
    assert.equal(rec.endTime, Math.round(yesterday))
    assert.equal(rec.dateKey, tomatoDayjs(yesterday), 'dateKey 跟随新 endTime')
  })
})

describe("week-model", () => {
  const buildReviewMetrics = __u22_buildReviewMetrics
  const DAY = 86400000
  const today = new Date(); today.setHours(12, 0, 0, 0)
  const end = +today + DAY
  const start = end - 7 * DAY
  const todos = [
    { taskId: 'a', taskContent: 'A', complete: true, delete: false, dayStart: start, completedAt: start + 3600000, createTime: start - DAY, categoryId: 0, todoTime: start, status: 'sync', version: 1 },
    { taskId: 'b', taskContent: 'B', complete: true, delete: false, dayStart: start + DAY, completedAt: start + DAY + 7200000, createTime: start, categoryId: 0, todoTime: start + DAY, status: 'sync', version: 1 }
  ]
  const records = [
    { tomatoId: 't1', endTime: start + 7200000, startTime: start + 5400000, focusDuration: 25, succeed: true },
    { tomatoId: 't2', endTime: start + DAY + 10800000, startTime: start + DAY + 9000000, focusDuration: 25, succeed: true }
  ]

  test('buildReviewMetrics returns a 7-element week distribution (regression: focusByWeekday undefined blanked the statistics page)', () => {
    const m = buildReviewMetrics({ todos, records, catNameOf: () => 'x' }, { start, end, label: '本周' })
    assert.ok(Array.isArray(m.doneByWeekday) && m.doneByWeekday.length === 7)
    assert.ok(Array.isArray(m.focusByWeekday) && m.focusByWeekday.length === 7)
  })

  test('week distribution counts correctly', () => {
    const m = buildReviewMetrics({ todos, records, catNameOf: () => 'x' }, { start, end, label: '本周' })
    assert.equal(m.doneByWeekday.reduce((s, v) => s + v, 0), 2)
    assert.equal(m.focusByWeekday.reduce((s, v) => s + v, 0), 50)
  })
})
