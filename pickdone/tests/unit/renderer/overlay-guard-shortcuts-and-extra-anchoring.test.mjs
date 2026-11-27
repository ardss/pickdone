/**
 * W91 F1 regression guards:
 *   1. dateShift.computeDateChange shifts reminderExtra ONLY for extras anchored to the old
 *      day (two-channels-one-field: crossDayMovePatch leaves other-day extras alone) —
 *      behavior test against the exported pure computation.
 *   2. logger.js re-queues a failed flush WITH a retry timer — an idle session no longer
 *      parks the batch forever (behavior test with a stubbed logWrite bridge, real timers).
 *   3. store/tomato.js attach resolves a memory miss once via dbCall('getById') (TL-5
 *      mirror) — behavior test with a stubbed db bridge calling the action directly.
 *   4. main.js shortcut guards (pin/unpin input+modal guard, toggleAllSubtasks modal guard,
 *      focusQuickAdd mount poll) — source anchors, same idiom as
 *      f3-modal-guard-and-init-error.test.mjs: main.js boots a full app and cannot be
 *      imported under Node, so the guard wiring is pinned structurally while the guard
 *      predicate itself (modalOpen) is already behavior-covered there.
 * Run: node --test tests/unit/renderer/overlay-guard-shortcuts-and-extra-anchoring.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')
const tick = (ms = 25) => new Promise(r => setTimeout(r, ms))

/* ==================== 1. dateShift: extra anchoring (two-channels-one-field) ==================== */

const { computeDateChange } = await import('../../../renderer/js/components/edit-panel/dateShift.js')
const dayjs = globalThis.window.dayjs

test('computeDateChange shifts only extras anchored to the old day', () => {
  const oldDay = dayjs('2026-11-10T00:00:00')
  const newDay = '2026-11-12T00:00:00+08:00' // +2 days
  const e = {
    dateTs: oldDay.valueOf(),
    remindTs: dayjs('2026-11-10T09:00:00').valueOf(),
    reminderExtra: [
      dayjs('2026-11-10T15:30:00').valueOf(), // anchored to the old day → must move +2d, keep 15:30
      dayjs('2026-11-20T08:00:00').valueOf() // anchored to another day → must stay put
    ]
  }
  const r = computeDateChange(e, newDay)
  const shifted = dayjs(r.next[0])
  const untouched = dayjs(r.next[1])
  assert.equal(shifted.date(), 12, 'old-day extra moved with the date change')
  assert.equal(shifted.hour(), 15, 'shifted extra keeps its time of day')
  assert.equal(shifted.minute(), 30)
  assert.equal(untouched.date(), 20, 'other-day extra is NOT shifted (crossDayMove parity)')
  assert.equal(untouched.hour(), 8)
})

test('computeDateChange without a shift leaves all extras untouched', () => {
  const oldDay = dayjs('2026-11-10T00:00:00')
  const extra = dayjs('2026-11-10T15:30:00').valueOf()
  const r = computeDateChange({ dateTs: oldDay.valueOf(), remindTs: oldDay.hour(9).valueOf(), reminderExtra: [extra] }, oldDay.valueOf())
  assert.deepEqual(r.next, [extra])
})

test('computeDateChange clearing the date still zeroes extras (B13)', () => {
  const r = computeDateChange({ dateTs: 1, remindTs: 2, reminderExtra: [3] }, null)
  assert.deepEqual(r.next, [])
  assert.equal(r.offsetsCleared, true)
})

/* ==================== 2. logger: failed flush re-arms a retry timer ==================== */

test('a failed flush is retried by a re-armed timer without any new enqueue', async t => {
  const calls = []
  let mode = 'reject'
  globalThis.window.todoAPI = globalThis.window.todoAPI || {}
  const savedLogWrite = globalThis.window.todoAPI.logWrite
  globalThis.window.todoAPI.logWrite = (entries) => {
    calls.push(entries)
    return mode === 'reject' ? Promise.reject(new Error('bridge down')) : Promise.resolve(true)
  }
  t.after(() => { globalThis.window.todoAPI.logWrite = savedLogWrite })

  const { logger } = await import('../../../renderer/js/utils/logger.js')
  // 20 entries → immediate flush → bridge rejects → batch re-queued
  for (let i = 0; i < 20; i++) logger.error('w91 idle retry ' + i)
  await tick(50)
  assert.equal(calls.length, 1, 'first flush attempt fired on the 20-entry threshold')
  // Now heal the bridge and prove the RE-ARMED timer (not a new enqueue) delivers the batch.
  mode = 'resolve'
  await tick(2500) // first retry delay is 2000ms
  assert.ok(calls.length >= 2, 're-armed retry timer flushed the parked batch on an idle session')
  assert.equal(calls[calls.length - 1].length, 20, 'the full failed batch was delivered on retry')
  const delivered = calls[calls.length - 1][0]
  assert.match(delivered.msg, /w91 idle retry 0/, 'requeued entries keep their payload')
})

/* ==================== 3. tomato attach: TL-5 getById fallback on memory miss ==================== */

const tomato = (await import('../../../renderer/js/store/tomato.js')).default

const runAttach = async (todoList, taskId, getByIdResult) => {
  const getByIdCalls = []
  const savedDbCall = globalThis.window.todoAPI.dbCall
  globalThis.window.todoAPI.dbCall = (op, p) => {
    if (op === 'getById') { getByIdCalls.push(p); return Promise.resolve(getByIdResult) }
    return Promise.resolve(null)
  }
  try {
    const patches = []
    const fakeThis = { state: { todo: { todoList }, tomato: { status: 'default' } } }
    await tomato.actions.attach.call(fakeThis, { commit (type, payload) { patches.push(payload) }, state: { status: 'default' } }, taskId)
    return { patches, getByIdCalls }
  } finally { globalThis.window.todoAPI.dbCall = savedDbCall }
}

test('attach memory-miss resolves once via getById and attaches the durable row', async () => {
  const row = { taskId: 'tk_w91', taskContent: 'DB row' }
  const r = await runAttach([], 'tk_w91', row)
  assert.deepEqual(r.getByIdCalls, ['tk_w91'], 'exactly one getById on memory miss')
  assert.deepEqual(r.patches[0].attachTodo, { taskId: 'tk_w91', taskContent: 'DB row' })
})

test('attach attaches null when getById also misses or the row is deleted', async () => {
  const miss = await runAttach([], 'tk_gone', null)
  assert.deepEqual(miss.patches[0].attachTodo, null, 'fallback miss keeps the silent-null behavior')
  const recycled = await runAttach([], 'tk_del', { taskId: 'tk_del', taskContent: 'x', delete: true })
  assert.deepEqual(recycled.patches[0].attachTodo, null, 'delete===true rows are not attached')
})

test('attach memory hit skips the getById fallback entirely', async () => {
  const mem = { taskId: 'tk_mem', taskContent: 'Memory row' }
  const r = await runAttach([mem], 'tk_mem', { taskId: 'tk_mem', taskContent: 'DB row' })
  assert.deepEqual(r.getByIdCalls, [], 'no dbCall on memory hit')
  assert.deepEqual(r.patches[0].attachTodo, { taskId: 'tk_mem', taskContent: 'Memory row' })
})

test('attach(null) clears the link without any dbCall', async () => {
  const r = await runAttach([{ taskId: 'a' }], null, null)
  assert.deepEqual(r.getByIdCalls, [])
  assert.deepEqual(r.patches[0].attachTodo, null)
})

/* ==================== 4. main.js shortcut guards + focusQuickAdd poll (source anchors) ==================== */

const mainSrc = read('renderer/js/main.js')

test('pinEvent/unpinEvent short-circuit on input focus and open modals', () => {
  const idx = mainSrc.indexOf("case 'pinEvent': case 'unpinEvent'")
  assert.ok(idx > 0)
  const body = mainSrc.slice(idx, idx + 600)
  assert.ok(body.includes('inEditor()'), 'pin/unpin guards on editor focus like deleteEvent (shared inEditor helper)')
  assert.ok(body.includes('if (inEditor() || modalOpen()) break'))
})

test('toggleAllSubtasks short-circuits under an open modal', () => {
  const idx = mainSrc.indexOf("case 'toggleAllSubtasks'")
  assert.ok(idx > 0)
  const body = mainSrc.slice(idx, idx + 400)
  assert.ok(body.includes('if (modalOpen()) break'))
  assert.ok(body.includes('isShowSubTask'), 'the toggle itself is preserved')
})

test('focusQuickAdd polls for the QuickAdd mount instead of a fixed 120ms sleep', () => {
  const idx = mainSrc.indexOf('const focusQuickAdd = () => {')
  assert.ok(idx > 0)
  const body = mainSrc.slice(idx, idx + 1400)
  assert.ok(!body.includes('setTimeout(() => window.dispatchEvent'), 'the racy fixed 120ms sleep is gone')
  assert.ok(body.includes("querySelector('.qa-wrap')"), 'fast path still dispatches directly when mounted')
  assert.ok(/pollFocus\(\d+\)/.test(body), 'poll is capped (bounded retries)')
})
