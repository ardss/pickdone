/**
 * Pins EpReminders.addRemindRow: when the +30min stagger wraps past midnight, the date moves
 * forward one day (23:30 + 30min -> 00:00 of the NEXT day). A non-wrapping stagger keeps the same
 * date, and undated rows stay undated across a wrap.
 * The shipped addRemindRow body is extracted from the SFC and compiled, not re-typed.
 * Run: node --test tests/unit/components/epreminders-midnight-wrap.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'module'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const require_ = createRequire(import.meta.url)
const dayjs = require_('dayjs')
const mmToHHmm = n => String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0')

// Extract the shipped addRemindRow body from the SFC (compile it, not a re-typed copy)
const src = fs.readFileSync(path.join(ROOT, 'renderer/js/components/edit-panel/EpReminders.vue'), 'utf8')
const start = src.indexOf('addRemindRow () {')
assert.ok(start > -1, 'addRemindRow found in EpReminders.vue')
const bodyStart = src.indexOf('{', start) + 1
const end = src.indexOf('\n    },', bodyStart)
assert.ok(end > bodyStart, 'addRemindRow body closed')
const makeAddRemindRow = new Function('dayjs', 'mmToHHmm',
  'return function addRemindRow () {' + src.slice(bodyStart, end) + '\n}'
)(dayjs, mmToHHmm)

const DAY = 86400000
const DAY0 = dayjs().startOf('day').valueOf()

function ctxWith (rows, dateTs) {
  const ctx = { remindRows: rows, remindRowSeq: 100, task: { taskId: 't1', dateTs }, defaultRemindTime: () => '09:00' }
  return { ctx, run: () => makeAddRemindRow.call(ctx) }
}

test('23:30 + stagger wraps to 00:00 of the NEXT day (not the same day)', () => {
  const { ctx, run } = ctxWith([{ _id: 1, date: DAY0, time: '23:30' }], DAY0)
  run()
  const row = ctx.remindRows[1]
  assert.equal(row.time, '00:00')
  assert.equal(row.date, DAY0 + DAY, 'date moves forward one day across the wrap')
})

test('23:45 + stagger wraps to 00:15 of the NEXT day', () => {
  const { ctx, run } = ctxWith([{ _id: 1, date: DAY0, time: '23:45' }], DAY0)
  run()
  const row = ctx.remindRows[1]
  assert.equal(row.time, '00:15')
  assert.equal(row.date, DAY0 + DAY)
})

test('non-wrap stagger keeps the same date (unchanged behavior)', () => {
  const { ctx, run } = ctxWith([{ _id: 1, date: DAY0, time: '09:00' }], DAY0)
  run()
  const row = ctx.remindRows[1]
  assert.equal(row.time, '09:30')
  assert.equal(row.date, DAY0)
})

test('undated rows stay undated across a wrap (no date invented)', () => {
  const { ctx, run } = ctxWith([{ _id: 1, date: null, time: '23:30' }], null)
  run()
  const row = ctx.remindRows[1]
  assert.equal(row.time, '00:00')
  assert.equal(row.date, null)
})
