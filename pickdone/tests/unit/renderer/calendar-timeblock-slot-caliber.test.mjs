/**
 * W84-F1 P2 calendar time-block caliber regressions:
 *   1. tbPool admission accepts a drift row (dayStart inside the visible week, todoTime on
 *      another day) — the old `todoTime === dayStart` equality diverged from buildTbBuckets'
 *      "todoTime's own day" caliber and the row was invisible on both sides for a whole week.
 *   2. Bucket hour + slot ts use calendar primitives (getHours/setHours), not ms division —
 *      on a 25h DST fall-back day (and 23h spring-forward day) the old arithmetic mis-slotted
 *      every post-transition hour by one.
 * Run: node --test tests/unit/renderer/calendar-timeblock-slot-caliber.test.mjs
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
const dayStart = ts => { const d = new Date(ts); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() }

import { buildTbBuckets, tbBucketGet, tbSlotTs, indexById } from '../../../renderer/js/utils/calendarBuckets.js'

// ---- extract tbPool's filter predicate from the SFC (shipped code, not a re-typed copy) ----
const vueSrc = fs.readFileSync(path.join(ROOT, 'renderer/js/views/CalendarView.vue'), 'utf8')
const anchor = vueSrc.indexOf('todoList.filter(t => {')
assert.ok(anchor > -1, 'tbPool filter found in CalendarView.vue')
const arrowAt = vueSrc.indexOf('t => {', anchor)
const close = vueSrc.indexOf('\n      })', arrowAt)
assert.ok(close > arrowAt, 'tbPool filter closed')
// slice up to the filter's closing line, then append the arrow's own closing brace
const predicate = new Function('dayStart', 'start', 'end', 't', 'return (' + vueSrc.slice(arrowAt, close) + '\n})(t)')

const WEEK0 = dayStart(Date.now())
const HOUR = 3600000

test('tbPool admits a drift row: dayStart in week, todoTime anchored on a day outside the week', () => {
  const drift = { complete: false, delete: false, dayStart: WEEK0 + 1 * HOUR, todoTime: WEEK0 + 8 * 24 * HOUR + 5 * HOUR }
  const inWeek = predicate(dayStart, WEEK0, WEEK0 + 7 * 24 * HOUR, drift)
  assert.equal(inWeek, true, 'drift row must surface in the unscheduled pool (previously invisible all week)')
  // and the row still buckets onto todoTime's OWN day (both sides visible now)
  const buckets = buildTbBuckets([drift], dayStart)
  assert.equal(buckets.get(tbSlotTs(dayStart(drift.todoTime), 5)).includes(drift), true)
})

test('tbPool keeps unscheduled and all-day rows, rejects rows whose todoTime day is in the grid', () => {
  const start = WEEK0
  const end = WEEK0 + 7 * 24 * HOUR
  const unscheduled = { complete: false, delete: false, dayStart: start + 24 * HOUR, todoTime: undefined }
  const allDay = { complete: false, delete: false, dayStart: start + 24 * HOUR, todoTime: start + 24 * HOUR }
  const timedInWeek = { complete: false, delete: false, dayStart: start + 24 * HOUR, todoTime: start + 24 * HOUR + 9 * HOUR }
  const otherWeek = { complete: false, delete: false, dayStart: end + 24 * HOUR, todoTime: undefined }
  const done = { complete: true, delete: false, dayStart: start, todoTime: undefined }
  assert.equal(predicate(dayStart, start, end, unscheduled), true)
  assert.equal(predicate(dayStart, start, end, allDay), true)
  assert.equal(predicate(dayStart, start, end, timedInWeek), false, 'timed row whose day is rendered belongs in the grid, not the pool')
  assert.equal(predicate(dayStart, start, end, otherWeek), false)
  assert.equal(predicate(dayStart, start, end, done), false)
})

// ---- DST days: synthesized in a child process whose local timezone has transitions
// (TZ env honored by Node; the dev machine's own zone may have none) ----
const DST_CHILD = `
const mod = import(process.argv[1]).then(m => {
  const dayStart = ts => { const d = new Date(ts); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() }
  const YEAR = 2026
  const long = []; const short = []
  for (let ts = new Date(YEAR, 0, 1).getTime(); ts < new Date(YEAR + 1, 0, 1).getTime();) {
    const thisDay = dayStart(ts)
    const next = dayStart(ts + 36 * 3600000)
    const len = next - thisDay
    if (len === 25 * 3600000) long.push(thisDay)
    if (len === 23 * 3600000) short.push(thisDay)
    ts = next
  }
  const results = { long: long.length, short: short.length, slots: [], fb: null, sf: null }
  for (const dayTs of [...long, ...short]) {
    for (let h = 0; h < 24; h++) {
      const ts = m.tbSlotTs(dayTs, h)
      // h=0 is the all-day marker (todoTime === dayStart is skipped by contract) — only assert
      // the slot lands inside its own day there.
      if (h === 0) { results.slots.push(dayStart(ts) === dayTs); continue }
      // roundtrip contract: a chip stored at slot (d,h) re-buckets into exactly slot (d,h) —
      // on a spring-forward day wall 2:00 does not exist and normalizes forward, which is
      // fine as long as builder and getter agree (the old ms division broke the agreement).
      const task = { taskId: 'r' + h, complete: false, delete: false, dayStart: dayTs, todoTime: ts }
      const b = m.buildTbBuckets([task], dayStart)
      const hour = new Date(ts).getHours()
      results.slots.push(dayStart(ts) === dayTs && m.tbBucketGet(b, dayTs, hour).includes(task) && m.tbBucketGet(b, dayTs, (hour + 1) % 24).length === 0)
    }
  }
  const fbDay = long[0]
  const fbTask = { taskId: 'fb', complete: false, delete: false, dayStart: fbDay, todoTime: m.tbSlotTs(fbDay, 14) }
  const fbBuckets = m.buildTbBuckets([fbTask], dayStart)
  results.fb = {
    in14: m.tbBucketGet(fbBuckets, fbDay, 14).includes(fbTask),
    in15: m.tbBucketGet(fbBuckets, fbDay, 15).length,
    in13: m.tbBucketGet(fbBuckets, fbDay, 13).length
  }
  const sfDay = short[0]
  const sfTask = { taskId: 'sf', complete: false, delete: false, dayStart: sfDay, todoTime: m.tbSlotTs(sfDay, 3) }
  const sfBuckets = m.buildTbBuckets([sfTask], dayStart)
  results.sf = {
    in3: m.tbBucketGet(sfBuckets, sfDay, 3).includes(sfTask),
    in2: m.tbBucketGet(sfBuckets, sfDay, 2).length
  }
  console.log(JSON.stringify(results))
})
`
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
const ROOT_FILE_URL = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')).href

test('tbSlotTs + buildTbBuckets stay on wall hours across 25h/23h DST days (synthesized tz)', () => {
  const out = execFileSync(process.execPath, ['-e', DST_CHILD, ROOT_FILE_URL + '/renderer/js/utils/calendarBuckets.js'], {
    env: { ...process.env, TZ: 'America/New_York' }, encoding: 'utf8'
  })
  const r = JSON.parse(out.trim().split('\n').pop())
  assert.ok(r.long >= 1 && r.short >= 1, 'synthesized tz exposes both DST transition days')
  assert.ok(r.slots.every(Boolean), 'every slot 0..23 lands on its own wall hour inside its own day')
  assert.deepEqual(r.fb, { in14: true, in15: 0, in13: 0 }, '25h day: a 14:00 chip stays in the 14:00 row (old ms division slipped one row)')
  // 23h day: 03:00 stays in the 03:00 row; wall 2:00 does not exist that day, so slot keys 2 and 3
  // alias to the same instant (both rows show the chip — no one-hour misalignment)
  assert.equal(r.sf.in3, true, '23h day: a 03:00 chip stays in the 03:00 row')
  assert.ok(r.sf.in2 <= 1, '2:00 row can at most alias the same instant (never a shifted hour)')
})

test('tbBucketGet key agrees with the builder keys (plain non-DST day parity)', () => {
  const dayTs = dayStart(Date.now())
  const task = { taskId: 'p1', complete: false, delete: false, dayStart: dayTs, todoTime: tbSlotTs(dayTs, 9) }
  const buckets = buildTbBuckets([task], dayStart)
  assert.equal(tbBucketGet(buckets, dayTs, 9).includes(task), true)
  assert.equal(tbBucketGet(buckets, dayTs, 10).length, 0)
})

test('indexById first-wins parity is untouched by the caliber change', () => {
  const m = indexById([{ taskId: 'a', v: 1 }, { taskId: 'a', v: 2 }, { taskId: 'b', v: 3 }])
  assert.equal(m.get('a').v, 1)
  assert.equal(m.get('b').v, 3)
})
