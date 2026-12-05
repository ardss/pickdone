/**
 * [W86 F1] RepeatModal instance generation must carry deadlineTs / reminderExtra by CALENDAR
 * day stepping (dayShift from renderer/js/utils/todayBounds.js), not by raw ms day-diff.
 *
 * The old code computed carryDayDiff as a difference of two local-midnight ms values; across a
 * DST transition that delta is 23h/25h, so every carried absolute timestamp landed ±1h off the
 * instance's wall-clock time (deadline drifted to 23:xx of the previous day / 01:xx of the next).
 * The shared renewal path (shared/repeat-core.mjs renewalCarryFields) has the same caliber and
 * already steps by calendar days.
 *
 * Behavior is driven through the real generate() flow with a stubbed store: the observable is
 * the addTodo payload (deadlineTs / todoReminderExtra values) — no source mirroring.
 * Run: node --test tests/unit/renderer/repeat-instance-carry-calendar-dayshift.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
globalThis.window = { location: { hash: '' } }
globalThis.window.dayjs = (await import('dayjs')).default // core.js resolves dayjs off window

const core = await import('../../../renderer/js/utils/core.js')
const bounds = await import('../../../renderer/js/utils/todayBounds.js')
const dayjs = (await import('dayjs')).default
const { dayStart, dayShift } = bounds

/** Evaluate RepeatModal's <script> with imports/stubs injected (lang="ts" annotations stripped,
 *  same harness family as maint-0926-domainD). */
function loadRepeatModal () {
  const script = read('renderer/js/components/RepeatModal.vue')
    .match(/<script[^>]*>([\s\S]*?)<\/script>/)[1]
    .replace(/^\s*import\s.*$\n?/gm, '')
    .replace(/\s+as any\b/g, '')
    .replace(/export\s+default\s*\{/, 'return {')
  return new Function('dayjs', 'FMT', 'expandRepeatDates', 'dialogA11y', 'commitCommand', 'dayStart', 'dayShift', script)(
    core.dayjs, core.FMT, null, {}, async () => {}, dayStart, dayShift
  )
}

const RM = loadRepeatModal()

/** Drive generate() with a stubbed store; return the captured addTodo payloads. */
async function generateWith ({ todoTime, deadlineTs, reminderExtra, dates }) {
  const payloads = []
  const commits = []
  const toasts = []
  const ctx = {
    templateTodo: { taskId: 'tpl1', todoTime, deadlineTs, reminderExtra, repeatId: null },
    form: { repeatType: 'week', repeatWeekdays: [1] },
    editingSeries: true, // skip the global-default write; not under test here
    generating: false,
    genCancelled: false,
    maxRepeat: 50,
    effectiveDates: dates,
    $store: {
      commit: (a, b) => commits.push([a, b]),
      dispatch: async (a, p) => { if (a === 'todo/addTodo') payloads.push(p) }
    },
    $message: { warning: m => toasts.push(m), success: () => {} },
    $t: k => k
  }
  await RM.methods.generate.call(ctx)
  return { payloads, toasts }
}

test('carried deadlineTs and reminderExtra step by calendar days via dayShift (same wall time on the instance day)', async () => {
  // Template scheduled 2026-06-01 14:00 local; instances 1 and 3 calendar days later.
  const todoTime = dayjs('2026-06-01T14:00:00').valueOf()
  const deadlineTs = dayjs('2026-06-02T10:30:00').valueOf() // next-day 10:30 deadline
  const reminderExtra = [dayjs('2026-06-01T09:00:00').valueOf(), dayjs('2026-06-03T08:15:00').valueOf(), -5, NaN]
  const dates = [dayjs('2026-06-02T09:00:00').valueOf(), dayjs('2026-06-04T09:00:00').valueOf()]
  const { payloads, toasts } = await generateWith({ todoTime, deadlineTs, reminderExtra, dates })
  assert.equal(payloads.length, 2, 'both instances generated')
  assert.equal(toasts.length, 0, 'clean generation reports no failure toast')
  for (let i = 0; i < payloads.length; i++) {
    const dayDiff = dayjs(dates[i]).startOf('day').diff(dayjs(todoTime).startOf('day'), 'day')
    // The carried deadline keeps its wall-clock time on the instance's day: exactly dayShift output.
    assert.equal(payloads[i].deadlineTs, dayShift(deadlineTs, dayDiff),
      'deadlineTs re-anchored by calendar day stepping, preserving wall time')
    assert.deepEqual(payloads[i].todoReminderExtra,
      reminderExtra.filter(v => Number.isFinite(v) && v > 0).map(v => dayShift(v, dayDiff)),
      'reminderExtra entries shift by the same calendar day count; non-positive/NaN entries dropped')
  }
})

test('instance without a template deadline carries no deadline (0) and keeps extras stepping', async () => {
  const todoTime = dayjs('2026-06-01T08:00:00').valueOf()
  const { payloads } = await generateWith({
    todoTime, deadlineTs: 0, reminderExtra: [dayjs('2026-06-01T07:00:00').valueOf()],
    dates: [dayjs('2026-06-08T09:00:00').valueOf()]
  })
  assert.equal(payloads.length, 1)
  assert.equal(payloads[0].deadlineTs, 0, 'no deadline in, no deadline out')
  assert.equal(payloads[0].todoReminderExtra[0], dayShift(dayjs('2026-06-01T07:00:00').valueOf(), 7))
})
