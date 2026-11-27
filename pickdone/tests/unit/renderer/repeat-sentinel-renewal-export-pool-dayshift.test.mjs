/* W90 F1 regression batch — behavior tests (node:test; extracted-function + direct-import style,
 * no Vue mount and no source assertions: every case executes the fixed code and asserts output).
 *
 * Covered:
 *   1. todo.js completion renewal gate: the legacy 'null' repeatId string sentinel must NOT
 *      renew — the gate routes through the shared isRepeatTask predicate (confirm.js), same as
 *      completeAction siblings (RepeatModal / binRestore). Tested twice: the predicate semantics
 *      directly (imported), and the extracted gate expression wired in todo.js (dispatched args).
 *   2. exportRepeatRules.repeatRuleCell: legacy 'null' sentinel exports an empty cell (was a
 *      literal "null" string in xlsx column K); real rules/ids still render.
 *   3. tomatoFloatComputed.taskPool: the fallback pool reads the REACTIVE store todayTimestamp —
 *      after a simulated midnight rollover it must follow the store value, not a frozen dayjs()
 *      wall-clock read.
 *   4. demo-data at(): sibling days step through dayShift (todayBounds) — across a DST
 *      spring-forward boundary the next day keeps its wall-clock hour (raw 86400000 drifts).
 *
 * Run: node --test tests/unit/renderer/f1-w90-sentinel-crossmidnight-fixes.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')

/* window stub BEFORE any renderer import (core.js touches window.pinyinPro at load) */
globalThis.window = globalThis

const { isRepeatTask } = await import('../../../renderer/js/utils/confirm.js')
const { repeatRuleCell } = await import('../../../renderer/js/utils/exportRepeatRules.js')
const { tomatoFloatComputed } = await import('../../../renderer/js/views/tomatoFloatComputed.js')
const { dayShift, dayStart } = await import('../../../renderer/js/utils/todayBounds.js')

/* ---------------- 1. renewal gate ignores the 'null' sentinel ---------------- */

test('isRepeatTask: legacy "null" string sentinel is NOT a repeat task', () => {
  assert.equal(isRepeatTask({ repeatId: 'null' }), false)
  assert.equal(isRepeatTask({ repeatId: null }), false)
  assert.equal(isRepeatTask({}), false)
  assert.equal(isRepeatTask({ repeatId: 'r42' }), true)
})

test('todo.js completion gate: "null"-sentinel task completes without dispatching a renewal', async () => {
  // Extract the exact gate line from the store action and execute it with the shared predicate injected.
  const src = read('renderer/js/store/todo.js')
  const m = src.match(/if \(target && (.+)\) \/\* M: renewal only after the completion write landed/)
  assert.ok(m, 'renewal gate line found in todo.js')
  const dispatched = []
  const dispatch = (action, payload) => dispatched.push({ action, payload })
  const gate = new Function('target', 'todo', 'r', 'dispatch', 'isRepeatTask',
    `if (target && ${m[1]}) dispatch('ensureNextRepeatInstance', { ...todo, complete: true })`)
  const plainTask = { taskId: 't1', repeatId: 'null', complete: false }
  gate(true, plainTask, { taskId: 't1' }, dispatch, isRepeatTask)
  assert.equal(dispatched.length, 0, '"null" sentinel must not mint a ghost repeat instance')
  const realRepeat = { taskId: 't2', repeatId: 'r42', complete: false }
  gate(true, realRepeat, { taskId: 't2' }, dispatch, isRepeatTask)
  assert.equal(dispatched.length, 1, 'a real repeatId still renews')
  assert.equal(dispatched[0].payload.repeatId, 'r42')
  gate(false, realRepeat, { taskId: 't2' }, dispatch, isRepeatTask)
  gate(true, realRepeat, { notFound: true }, dispatch, isRepeatTask)
  assert.equal(dispatched.length, 1, 'uncheck and notFound still skip renewal')
})

/* ---------------- 2. xlsx export column K sentinel ---------------- */

test('repeatRuleCell: legacy "null" sentinel exports empty cell, real rules still render', () => {
  assert.equal(repeatRuleCell({ repeatId: 'null' }), '')
  assert.equal(repeatRuleCell({ repeatId: null }), '')
  assert.equal(repeatRuleCell({}), '')
  assert.equal(repeatRuleCell({ repeatId: 'r7' }, { r7: '{"freq":"daily"}' }), '{"freq":"daily"}',
    'known rule wins')
  assert.equal(repeatRuleCell({ repeatId: 'r7' }), 'r7', 'orphan id falls back to the bare rid')
})

/* ---------------- 3. taskPool follows the reactive todayTimestamp ---------------- */

test('taskPool: fallback pool filters against the reactive store todayTimestamp, not a frozen dayjs wall clock', () => {
  const STORE_TODAY = dayStart(new Date(2026, 10, 27).getTime()) // the store already rolled to the new day
  const FROZEN_YESTERDAY = dayStart(new Date(2026, 10, 26).getTime())
  // window.dayjs is stubbed to a stale wall clock (pre-midnight capture): the old code returned yesterday's tasks forever
  globalThis.window.dayjs = () => ({ startOf: () => ({ valueOf: () => FROZEN_YESTERDAY }) })
  const makeTask = (id, dayStartTs, extra = {}) => ({ taskId: id, delete: false, complete: false, dayStart: dayStartTs, ...extra })
  const ctx = {
    $store: {
      state: {
        todo: {
          todayTimestamp: STORE_TODAY,
          views: {}, // no todayTodoList → exercise the fallback pool
          todoList: [
            makeTask('newDay', STORE_TODAY),
            makeTask('yesterdayRow', FROZEN_YESTERDAY),
            makeTask('deleted', STORE_TODAY, { delete: true }),
            makeTask('done', STORE_TODAY, { complete: true })
          ]
        }
      }
    }
  }
  const pool = tomatoFloatComputed.taskPool.call(ctx)
  assert.ok(pool.some(t => t.taskId === 'newDay'), 'today (store caliber) task is in the pool despite the frozen dayjs stub')
  assert.ok(!pool.some(t => t.taskId === 'yesterdayRow'), 'yesterday task is excluded')
  assert.ok(!pool.some(t => t.taskId === 'done'), 'completed tasks are excluded')
  assert.ok(!pool.some(t => t.taskId === 'deleted'), 'soft-deleted tasks are excluded')
})

/* ---------------- 4. demo-data at() steps calendar days via dayShift ---------------- */

test('demo at(): across a DST spring-forward boundary the next day keeps its wall-clock hour', () => {
  const src = read('renderer/js/demo-data.js')
  const m = src.match(/const at = ([^\n]+)/)
  assert.ok(m, 'at() helper found in demo-data.js')
  // Sunday 2026-03-08 (US DST spring-forward): raw 86400000 stepping lands 2026-03-09 09:00 at 08:00 wall clock
  const today = dayStart(new Date(2026, 2, 8).getTime())
  const at = new Function('dayShift', 'today', `return (${m[1]})`)(dayShift, today)
  const nextDay9am = at(1, 9, 30)
  const d = new Date(nextDay9am)
  assert.equal(d.getFullYear(), 2026)
  assert.equal(d.getMonth(), 2)
  assert.equal(d.getDate(), 9, 'steps to the next calendar day')
  assert.equal(d.getHours(), 9, 'wall-clock hour preserved across the DST boundary (raw ms math drifts to 8)')
  assert.equal(d.getMinutes(), 30)
  // backward stepping too
  const back = new Date(at(-2, 14))
  assert.equal(back.getDate(), 6)
  assert.equal(back.getHours(), 14)
})
