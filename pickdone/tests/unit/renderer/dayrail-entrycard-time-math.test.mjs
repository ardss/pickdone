/**
 * DayRail entry-card pure time math (components/day-rail/entryCard.js) — the correction panel's
 * minute↔Date↔HH:mm conversions, the [W76 F1] anchor save semantics, the draft builders and the
 * owning-task candidate pool.
 *
 * Behavior asserted directly on the exported functions (extracted-function style, no Vue mount):
 *  - minToDate/dateToMin/hhmmToMin clamp to the 0..1439 minute domain;
 *  - railMinuteFromRect maps a click Y to a rail minute with edge clamps;
 *  - entryCardTimestamps applies user deltas to the TRUE anchor ts, so a clamped cross-midnight
 *    display minute no longer shifts the record on a zero-edit save ([W76 F1] regression);
 *  - buildEditDraft keeps the anchor + the clamped display minute side by side;
 *  - buildCreatedRecord re-dates the record to the card's dayKey and gives failed pomodoros no rest;
 *  - entryCandidates accepts drifted/string dayStart values via startOf('day') normalization ([w18])
 *    and ranks incomplete tasks first.
 *
 * Run: node --test tests/unit/renderer/dayrail-entrycard-time-math.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import dayjs from 'dayjs'

/* window/dayjs globals BEFORE the renderer import: core.js resolves the dayjs UMD global off
 * window at load and its i18n guard degrades to a lookup stub with a bare window. */
globalThis.window = globalThis
globalThis.dayjs = dayjs

const {
  minToDate, dateToMin, hhmmToMin, railMinuteFromRect,
  entryCardTimestamps, buildEditDraft, buildCreateDraft, buildCreatedRecord, entryCandidates
} = await import('../../../renderer/js/components/day-rail/entryCard.js')

const MIN = 60000
// a fixed ordinary day: 2026-03-05 local midnight
const DAY0 = dayjs('2026-03-05').startOf('day').valueOf()

/* ---------------- minute ↔ date ↔ hh:mm conversions ---------------- */

test('minToDate clamps into the 0..1439 domain and rounds fractional minutes', () => {
  assert.equal(minToDate(0).getHours(), 0)
  assert.equal(minToDate(0).getMinutes(), 0)
  assert.equal(minToDate(75).getHours(), 1, '75min = 01:h')
  assert.equal(minToDate(75).getMinutes(), 15, '75min = :15')
  assert.equal(minToDate(90.6).getMinutes(), 31, 'fractional minutes round (90.6 -> 91)')
  assert.equal(minToDate(1500).getHours(), 23, 'above-domain input clamps to 23:')
  assert.equal(minToDate(1500).getMinutes(), 59, '...:59')
  assert.equal(minToDate(-20).getHours(), 0, 'negative input clamps to 00:')
  assert.equal(minToDate(-20).getMinutes(), 0)
})

test('dateToMin reads h*60+m off a Date and rejects non-Date input with 0', () => {
  assert.equal(dateToMin(new Date(2026, 2, 5, 2, 30)), 150)
  assert.equal(dateToMin(new Date(2026, 2, 5, 23, 59)), 1439)
  assert.equal(dateToMin(new Date(2026, 2, 5, 2, 30, 45)), 150, 'seconds never leak into minutes')
  assert.equal(dateToMin('02:30'), 0, 'a string is not a Date -> 0')
  assert.equal(dateToMin(null), 0)
})

test('hhmmToMin parses HH:mm strings and clamps into the day', () => {
  assert.equal(hhmmToMin('02:30'), 150)
  assert.equal(hhmmToMin('23:59'), 1439)
  assert.equal(hhmmToMin('25:70'), 1439, '25:70 = 1570min clamps to the day end')
  assert.equal(hhmmToMin('7:5'), 425, 'single-digit fields still parse')
  assert.equal(hhmmToMin(''), 0, 'empty string -> 0')
  assert.equal(hhmmToMin(null), 0, 'null -> 0')
  assert.equal(hhmmToMin('abc'), 0, 'non-numeric head -> 0')
})

test('railMinuteFromRect maps the click Y proportionally and clamps both ends', () => {
  const rect = { top: 100, height: 720 }
  assert.equal(railMinuteFromRect(100, rect), 0, 'at the rail top -> minute 0')
  assert.equal(railMinuteFromRect(460, rect), 720, 'mid-rail click -> noon')
  assert.equal(railMinuteFromRect(820, rect), 1439, 'at the rail bottom -> last minute')
  assert.equal(railMinuteFromRect(40, rect), 0, 'click above the rail clamps to minute 0')
  assert.equal(railMinuteFromRect(2000, rect), 1439, 'click below the rail clamps to minute 1439')
})

/* ---------------- entryCardTimestamps: [W76 F1] anchor semantics ---------------- */

test('create cards keep base math: base + startMin, duration at least one minute', () => {
  const d = { create: true, startMin: 540, dur: 25 }
  const { startTs, endTs } = entryCardTimestamps(d, DAY0)
  assert.equal(startTs, DAY0 + 540 * MIN)
  assert.equal(endTs, DAY0 + 540 * MIN + 25 * MIN)
  const zeroDur = entryCardTimestamps({ create: true, startMin: 10, dur: 0 }, DAY0)
  assert.equal(zeroDur.endTs - zeroDur.startTs, MIN, 'a 0-minute card still lasts one minute')
})

test('a zero-edit save on a cross-midnight record keeps the TRUE anchor (clamped minute ignored)', () => {
  // record starts at the NEXT local midnight (minute 1440 of the selected day); the card's
  // display startMin clamps to 1439 — recomputing from base would pull the start back a minute
  const anchor = DAY0 + 1440 * MIN
  const d = { create: false, anchorStartTs: anchor, origStartMin: 1439, startMin: 1439, dur: 25 }
  const { startTs, endTs } = entryCardTimestamps(d, DAY0)
  assert.equal(startTs, anchor, 'start rides the anchor, not base + clamped startMin')
  assert.equal(endTs, anchor + 25 * MIN)
})

test('a user edit applies the delta to the anchor, not to the clamped base minute', () => {
  const anchor = DAY0 + 1440 * MIN
  const d = { create: false, anchorStartTs: anchor, origStartMin: 1439, startMin: 1439 - 15, dur: 25 }
  const { startTs } = entryCardTimestamps(d, DAY0)
  assert.equal(startTs, anchor - 15 * MIN, 'the -15min edit moves the anchor itself')
})

test('a draft without origStartMin applies a zero delta to its anchor', () => {
  const anchor = DAY0 + 500 * MIN
  const { startTs } = entryCardTimestamps({ create: false, anchorStartTs: anchor, startMin: 480, dur: 25 }, DAY0)
  assert.equal(startTs, anchor, 'missing origStartMin falls back to startMin -> delta 0')
})

/* ---------------- draft builders ---------------- */

test('buildEditDraft derives the clamped startMin and keeps the true anchor next to it', () => {
  const selTs = DAY0
  const rec = { tomatoId: 't9', endTime: selTs + 25 * MIN, focusDuration: 25, restDuration: 5 }
  const draft = buildEditDraft(rec, selTs)
  assert.equal(draft.create, false)
  assert.equal(draft.tomatoId, 't9')
  assert.equal(draft.dayTs, selTs, 'card anchored to the day it was opened on ([W54 F1])')
  assert.equal(draft.anchorStartTs, selTs, 'anchor = endTime - focusDuration')
  assert.equal(draft.startMin, 0, '00:25 end minus 25min focus starts at minute 0')
  assert.equal(draft.origStartMin, 0)
  assert.equal(draft.dur, 25)
  assert.equal(draft.rest, 5)
  assert.equal(draft.succeed, true, 'missing succeed defaults to true (rec.succeed !== false)')
  assert.equal(draft.taskId, '', 'missing focusTaskId normalizes to empty string')
  assert.equal(draft.manual, false)
})

test('buildEditDraft clamps a cross-midnight record into the visible day but keeps the anchor', () => {
  const rec = { tomatoId: 't10', endTime: DAY0 + 1440 * MIN + 25 * MIN, focusDuration: 25, restDuration: 0 }
  const draft = buildEditDraft(rec, DAY0)
  assert.equal(draft.startMin, 1439, 'next-day start minute clamps into the visible day')
  assert.equal(draft.origStartMin, 1439)
  assert.equal(draft.anchorStartTs, DAY0 + 1440 * MIN, 'anchor survives unclamped for the save path')
})

test('buildEditDraft carries an explicit failure and task binding', () => {
  const rec = { tomatoId: 't11', endTime: DAY0 + 60 * MIN, focusDuration: 30, restDuration: 0, succeed: false, focusTaskId: 't42', manual: 1 }
  const draft = buildEditDraft(rec, DAY0)
  assert.equal(draft.succeed, false)
  assert.equal(draft.taskId, 't42')
  assert.equal(draft.manual, true, 'manual is coerced to a boolean')
})

test('buildCreateDraft fills the create-card defaults around the clicked minute', () => {
  const draft = buildCreateDraft(DAY0, 610)
  assert.deepEqual(draft, {
    create: true, tomatoId: null, dayTs: DAY0, startMin: 610, dur: 25, rest: 5, succeed: true, taskId: '', manual: true
  })
})

test('buildCreatedRecord produces a manual local record dated to the card day', () => {
  const d = { dur: 25, rest: 5, succeed: true, taskId: 't42' }
  const startTs = DAY0 + 540 * MIN
  const endTs = startTs + 25 * MIN
  const rec = buildCreatedRecord(d, startTs, endTs, '2026-03-05')
  assert.equal(rec.endTime, endTs)
  assert.equal(rec.dateKey, '2026-03-05', 'the caller decides the day; the DB layer re-derives from endTime')
  assert.equal(rec.focusTaskId, 't42')
  assert.equal(rec.focusDuration, 25)
  assert.equal(rec.rest, 5, 'a success keeps its planned rest')
  assert.equal(rec.restDuration, 5)
  assert.equal(rec.succeed, true)
  assert.equal(rec.status, 'local')
  assert.equal(rec.manual, true)
  assert.match(rec.tomatoId, new RegExp('^tmt_m_' + startTs + '_25_[0-9a-z]{5}$'), 'id carries startTs + duration + a random dedup tail')
})

test('buildCreatedRecord: failed pomodoros carry no rest and the random tail dedups same-minute entries', () => {
  const d = { dur: 25, rest: 5, succeed: false, taskId: '' }
  const a = buildCreatedRecord(d, DAY0, DAY0 + 25 * MIN, '2026-03-05')
  const b = buildCreatedRecord(d, DAY0, DAY0 + 25 * MIN, '2026-03-05')
  assert.equal(a.rest, 0, 'a given-up block has no rest')
  assert.equal(a.restDuration, 0)
  assert.equal(a.focusTaskId, null, 'empty taskId normalizes to null, not ""')
  assert.notEqual(a.tomatoId, b.tomatoId, 'identical same-minute entries still get distinct ids (dedup guard)')
})

/* ---------------- entryCandidates ---------------- */

test('entryCandidates keeps tasks anchored to the selected day, incomplete first', () => {
  const day = DAY0
  const done = { taskId: 6, dayStart: day, complete: true }
  const t1 = { taskId: 1, dayStart: day }
  const t2 = { taskId: 2, dayStart: '2026-03-05', complete: false, todoTime: day + 3600000 }
  const t3 = { taskId: 3, todoTime: '2026-03-05T15:00:00', complete: false }
  const gone = { taskId: 4, dayStart: day, delete: true }
  const otherDay = { taskId: 5, dayStart: DAY0 + 86400000 }
  const cands = entryCandidates([done, t1, t2, t3, gone, otherDay], day)
  assert.deepEqual(cands.map(t => t.taskId), [1, 2, 3, 6],
    'deleted and other-day rows drop; incomplete rows sort before the completed one')
})

test('entryCandidates: a string dayStart equal to the selected day still matches ([w18])', () => {
  const day = DAY0
  const drifted = { taskId: 7, dayStart: '2026-03-05', todoTime: '2026-03-05 09:00' }
  assert.equal(dayjs(drifted.dayStart).startOf('day').valueOf(), day, 'precondition: string parses to the same local midnight')
  assert.deepEqual(entryCandidates([drifted], day).map(t => t.taskId), [7])
})

test('entryCandidates: a task with neither dayStart nor todoTime never matches', () => {
  assert.deepEqual(entryCandidates([{ taskId: 8 }], DAY0), [])
})

test('entryCandidates tolerates a null/absent list', () => {
  assert.deepEqual(entryCandidates(null, DAY0), [])
  assert.deepEqual(entryCandidates(undefined, DAY0), [])
})
