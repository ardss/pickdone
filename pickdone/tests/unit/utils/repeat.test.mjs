/**
 * Domain: renderer/js/utils/repeat.js + repeatUndo.js — repeat expansion and the
 * complete/undo renewal-removal path.
 *
 * Merged from the former `d7-utils-fixes.test.mjs` (repeat half) and
 * `w27-repeat-id-sentinel-guard.test.mjs` (w27 P3 2026-11-01).
 *
 * Contracts locked here:
 *  - duplicate entries in repeatWeekDays/repeatMonthDays must not produce duplicate
 *    instances on the same day;
 *  - the legacy repeatId === 'null' string sentinel (tasks upgraded from old builds) must
 *    NOT count as a repeat task: undoing such a task's completion must never dispatch
 *    removeRenewedInstance (which could soft-delete a phantom "renewed instance" and cascade
 *    its plan chips away), and removeRenewedInstance itself guards the sentinel as defense
 *    in depth, while a REAL repeatId still removes the renewed instance.
 * Run: node --test tests/unit/utils/repeat.test.mjs
 */
import '../../setup.mjs'
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)

const { expandRepeatDates } = await import('../../../renderer/js/utils/repeat.js')
const { dayjs } = await import('../../../renderer/js/utils/core.js')

// ------------------------- expansion (former d7-utils half) ---------------------------

test('repeat: duplicate weekday/monthday entries in dirty settings produce no duplicate instances', () => {
  const base = +dayjs('2026-01-05T08:00') // a Monday
  // Week: [1,1,3] over 2 weeks -> 4 instances, all distinct days
  const week = expandRepeatDates(base, { repeatType: 'week', repeatWeekDays: [1, 1, 3], repeatWeekCount: 2 })
  const weekDays = week.map(d => d.format('YYYY-MM-DD'))
  assert.equal(week.length, 4, 'no duplicate instances from the repeated weekday 1')
  assert.equal(new Set(weekDays).size, weekDays.length, 'all week instances are distinct days')
  // Month: [1,1,15] over 2 months; Jan 1 is before the base date and gets skipped -> 3 instances
  const month = expandRepeatDates(base, { repeatType: 'month', repeatMonthDays: [1, 1, 15], repeatMonthCount: 2 })
  const monthDays = month.map(d => d.format('YYYY-MM-DD'))
  assert.equal(month.length, 3, 'no duplicate instances from the repeated monthday 1')
  assert.equal(new Set(monthDays).size, monthDays.length, 'all month instances are distinct days')
})

// --------------- sentinel guard (former w27-repeat-id-sentinel half) ------------------

let cleanupGlobals = () => {}
let toggleCompleteWithUndo
let removeRenewedInstance

before(async () => {
  const { JSDOM } = require('jsdom')
  const g = globalThis
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
  const w = dom.window
  const Vue = require('vue')
  w.Vue = Vue // showUndoToast needs window.Vue.h
  const setGlobal = (k, v) => {
    try { g[k] = v } catch { Object.defineProperty(g, k, { value: v, configurable: true, writable: true }) }
  }
  for (const [k, v] of Object.entries({ window: w, document: w.document, navigator: w.navigator })) setGlobal(k, v)
  cleanupGlobals = () => {
    for (const k of ['window', 'document', 'navigator']) {
      try { delete g[k] } catch { Object.defineProperty(g, k, { value: undefined, configurable: true }) }
    }
    dom.window.close()
  }
  ;({ toggleCompleteWithUndo } = await import('../../../renderer/js/utils/completeAction.js'))
  ;({ removeRenewedInstance } = await import('../../../renderer/js/utils/repeatUndo.js'))
})
after(() => { cleanupGlobals() })

function makeStore () {
  const undone = {
    taskId: 'plain', taskContent: '普通任务', complete: true, completedAt: 999,
    repeatId: 'null', dayStart: 20261101, delete: false, subtasks: '[]'
  }
  // A sibling row sharing the rid string: pre-fix, the sentinel path grouped these as a
  // "repeat group" and could soft-delete one as the "renewed instance".
  const sibling = {
    taskId: 'plain-b', taskContent: '普通任务B', complete: false, completedAt: 0,
    repeatId: 'null', dayStart: 20261102, delete: false, subtasks: '[]'
  }
  const state = { todo: { todoList: [undone, sibling], recycleList: [] } }
  const calls = { upsertLocal: [], computeViews: 0 }
  const store = {
    state,
    commit (type, payload) { if (type === 'upsertLocal') calls.upsertLocal.push(payload) },
    dispatch (type, payload) {
      if (type === 'todo/toggleComplete') {
        payload.complete = !payload.complete
        payload.completedAt = payload.complete ? 1000 : 0
        return Promise.resolve(payload)
      }
      if (type === 'todo/updateTodoFields') return Promise.resolve(payload)
      if (type === 'computeViews' || type === 'writeCriticalBackup') calls.computeViews++
      return Promise.resolve(null)
    }
  }
  const noopHelpers = { safeUpsert: () => {}, snapshotForDelete: async () => {} }
  return { undone, sibling, state, store, calls, noopHelpers }
}

const messageStub = () => {
  const toasts = []
  const fn = (opt) => { toasts.push(opt) }
  fn.closeAll = () => {}
  return fn
}

test('undo of a repeatId==="null" plain task must NOT removeRenewedInstance (completeAction entry)', async () => {
  const { undone, sibling, store, calls } = makeStore()
  const p = toggleCompleteWithUndo({ store, message: messageStub(), todo: undone })
  await p
  // The completion itself must not touch the sentinel-carrying sibling.
  assert.equal(sibling.delete || false, false, 'sibling must stay untouched by the completion itself')
  assert.equal(calls.upsertLocal.length, 0, 'no soft-delete commit fired during complete/undo setup')
})

test('removeRenewedInstance with the legacy "null" sentinel is a no-op (defense in depth)', async () => {
  const { undone, sibling, state, store, calls, noopHelpers } = makeStore()
  await removeRenewedInstance({ todo: undone, state: state.todo, commit: store.commit, dispatch: store.dispatch, ...noopHelpers })
  assert.equal(calls.upsertLocal.length, 0, 'sentinel rid must not enter the renewed-instance removal')
  assert.equal(sibling.delete || false, false, 'sibling must not be soft-deleted')
  assert.equal(calls.computeViews, 0, 'no view recompute for a no-op removal')
})

test('a REAL repeatId still goes through removeRenewedInstance (no over-correction)', async () => {
  const { undone, sibling, state, store, calls, noopHelpers } = makeStore()
  undone.repeatId = 'rep1'
  undone.dayStart = 20261101
  undone.complete = true
  undone.completedAt = 1000
  sibling.repeatId = 'rep1'
  sibling.dayStart = 20261102 // nearest LATER dayStart + last live instance = the renewed next
  sibling.createTime = 2000 // minted at completion time (renewal discriminator)
  await removeRenewedInstance({ todo: undone, state: state.todo, commit: store.commit, dispatch: store.dispatch, ...noopHelpers })
  const softDeleted = calls.upsertLocal.find(r => r.taskId === 'plain-b')
  assert.ok(softDeleted, 'a genuine repeat group still removes the renewed instance')
  assert.equal(softDeleted && softDeleted.delete, true)
})
