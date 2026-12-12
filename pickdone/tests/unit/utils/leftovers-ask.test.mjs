/*
 * Unit tests for renderer/js/utils/leftovers.js — the leftover-from-yesterday migration:
 * asks only once per day (the syncable meta flag with the LS write-through cache),
 * targets only unfinished non-repeat tasks scheduled yesterday, counts a dismissed dialog
 * as "asked" (no re-pop on refresh), writes the flag only AFTER the move loop succeeds
 * (a mid-loop failure must leave the user askable again), and moves through the
 * single-source crossDayMovePatch (time-of-day preserved, not wiped).
 * Harness: a fresh module instance per case, stubbed window.todoAPI over a Map, a stubbed
 * $confirm dialog, and a fake store recording dispatches.
 * Run: node --test tests/unit/utils/leftovers-ask.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { dayjs } from '../../../renderer/js/utils/core.js'
import { dayShift, today0 } from '../../../renderer/js/utils/todayBounds.js'

const MOD = '../../../renderer/js/utils/leftovers.js'
let instanceSeq = 0
const fresh = () => import(MOD + '?lo-case-' + (++instanceSeq))
const tick = (ms = 25) => new Promise(r => setTimeout(r, ms))

const FLAG_KEY = 'leftoverAskDate'
const todayStart = today0()
const todayStr = dayjs(todayStart).format('YYYY-MM-DD')
const yStart = dayShift(todayStart, -1)

function makeStore (todoList) {
  const dispatches = []
  return {
    dispatches,
    state: { todo: { todoList } },
    dispatch: (m, p) => { dispatches.push([m, p]); return Promise.resolve({}) }
  }
}

function stubConfirm (impl) {
  const calls = []
  globalThis.window.appUI = { $confirm: (...args) => { calls.push(args); return impl(args) } }
  return calls
}

async function withEnv (todoList, impl, fn) {
  const ls = globalThis.localStorage
  ls.removeItem(FLAG_KEY)
  const metaMap = new Map()
  globalThis.window.todoAPI = {
    dbCall: async (op, params) => {
      if (op === 'getMeta') return metaMap.has(params) ? metaMap.get(params) : null
      if (op === 'setMeta') { metaMap.set(params[0], params[1]); return {} }
      throw new Error('unexpected op ' + op)
    }
  }
  const calls = stubConfirm(impl)
  const store = makeStore(todoList)
  const m = await fresh()
  try { await fn(m, store, calls, metaMap) } finally {
    delete globalThis.window.appUI
    ls.removeItem(FLAG_KEY)
  }
}

const leftover = over => ({ taskContent: 'yesterday task', complete: false, delete: false, dayStart: yStart, ...over })

test('a dismissed or cancelled dialog counts as asked: the flag is set and nothing moves', async () => {
  await withEnv([leftover({ taskId: 1 })], () => Promise.reject(new Error('user closed the overlay')), async (m, store, calls, metaMap) => {
    await m.maybeAskLeftovers(store)
    await tick()
    assert.equal(calls.length, 1, 'the dialog was offered once')
    assert.equal(await globalThis.window.todoAPI.dbCall('getMeta', FLAG_KEY), todayStr, 'dismiss = asked (no re-pop on refresh)')
    assert.equal(store.dispatches.length, 0, 'nothing moved on dismissal')
  })
})

test('confirming moves every leftover through updateTodoFields and marks asked only after success', async () => {
  const items = [leftover({ taskId: 1 }), leftover({ taskId: 2, taskContent: 'b' })]
  await withEnv(items, () => Promise.resolve(), async (m, store, calls, metaMap) => {
    await m.maybeAskLeftovers(store)
    await tick()
    assert.equal(store.dispatches.length, 2, 'both leftovers moved through the single-source path')
    assert.equal(store.dispatches[0][0], 'todo/updateTodoFields')
    const patch = store.dispatches[0][1].patch
    assert.ok(patch.todoTime >= todayStart, 'the move lands on today')
    assert.equal(patch.taskId, undefined, 'the patch carries fields, the id rides the envelope')
    assert.equal(metaMap.get(FLAG_KEY), todayStr, 'the flag is written after the loop succeeded')
  })
  // A dispatch failure mid-loop must leave the flag unset so the user is asked again.
  await withEnv([leftover({ taskId: 1 }), leftover({ taskId: 2 })], () => Promise.resolve(), async (m, store) => {
    store.dispatch = (mm, p) => {
      store.dispatches.push([mm, p])
      if (p.taskId === 2) return Promise.reject(new Error('dispatch blew up'))
      return Promise.resolve({})
    }
    await m.maybeAskLeftovers(store)
    await tick()
    const flag = await globalThis.window.todoAPI.dbCall('getMeta', FLAG_KEY)
    assert.notEqual(flag, todayStr, 'a failed move loop leaves the user askable')
    assert.equal(store.dispatches.length, 2, 'both moves were attempted; the rejection aborted the loop before markAsked')
  })
})

test('the ask is skipped when the meta flag (or the LS cache) already marks today', async () => {
  const ls = globalThis.localStorage
  await withEnv([leftover({ taskId: 1 })], () => Promise.resolve(), async (m, store, calls, metaMap) => {
    metaMap.set(FLAG_KEY, todayStr)
    await m.maybeAskLeftovers(store)
    assert.equal(calls.length, 0, 'meta flag: skip')
    metaMap.delete(FLAG_KEY)
    ls.setItem(FLAG_KEY, todayStr)
    await m.maybeAskLeftovers(store)
    assert.equal(calls.length, 0, 'LS cache: skip too')
    ls.removeItem(FLAG_KEY)
  })
})

test('only unfinished, non-deleted, non-repeat, yesterday-scheduled tasks are targeted; the preview caps at three', async () => {
  const items = [
    leftover({ taskId: 1, taskContent: 'A' }),
    leftover({ taskId: 2, taskContent: 'B' }),
    leftover({ taskId: 3, taskContent: 'C' }),
    leftover({ taskId: 4, taskContent: 'D' }),
    { ...leftover({ taskId: 5, taskContent: 'done' }), complete: true },
    { ...leftover({ taskId: 6, taskContent: 'deleted' }), delete: true },
    { ...leftover({ taskId: 7, taskContent: 'repeater', repeatId: 'rp1' }) },
    { ...leftover({ taskId: 8, taskContent: 'older' }), dayStart: dayShift(todayStart, -3) },
    { ...leftover({ taskId: 9, taskContent: 'today already' }), dayStart: todayStart }
  ]
  await withEnv(items, () => Promise.reject(new Error('dismiss')), async (m, store, calls) => {
    await m.maybeAskLeftovers(store)
    assert.equal(calls.length, 1)
    const [msg] = calls[0]
    assert.ok(msg.includes('《A》') && msg.includes('《C》'), 'the preview lists the first three leftovers')
    assert.ok(!msg.includes('《D》'), 'the fourth item is summarized by the count, not previewed')
    assert.ok(msg.includes('4'), 'the message carries the total count')
  })
  // No candidates at all -> no dialog.
  await withEnv([{ ...leftover({ taskId: 10 }), complete: true }], () => Promise.resolve(), async (m, store, calls) => {
    await m.maybeAskLeftovers(store)
    assert.equal(calls.length, 0, 'nothing leftover: no ask')
  })
})

test('a host without $confirm returns quietly without marking asked', async () => {
  await withEnv([leftover({ taskId: 1 })], () => Promise.resolve(), async (m, store, calls, metaMap) => {
    delete globalThis.window.appUI
    await m.maybeAskLeftovers(store)
    assert.equal(store.dispatches.length, 0)
    assert.equal(metaMap.get(FLAG_KEY), undefined, 'no dialog offered -> not marked asked')
  })
})
