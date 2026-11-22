/** DayRail entry-card (unified correction panel) pure time math — extracted from DayRail.vue
 *  (structure-size ratchet). Minute↔Date↔HH:mm conversions and the save-time start/end
 *  computation (W76 F1 anchor semantics): no component state, no DOM. */

import { dayjs } from '../../utils/core.js'

export function minToDate (m) { const d = new Date(); d.setHours(0, 0, 0, 0); d.setMinutes(Math.max(0, Math.min(1439, Math.round(m)))); return d }

export function dateToMin (d) { if (!(d instanceof Date)) return 0; return d.getHours() * 60 + d.getMinutes() }

export function hhmmToMin (v) { const p = String(v || '').split(':'); const m = (parseInt(p[0], 10) || 0) * 60 + (parseInt(p[1], 10) || 0); return Math.max(0, Math.min(1439, m)) }

export function railMinuteFromRect (clientY, railRect) {
  return Math.round(Math.max(0, Math.min(1, (clientY - railRect.top) / railRect.height)) * 1439)
}

/** Save-time timestamps for the entry card.
 *  [W76 F1] edit path: apply the user's start delta to the TRUE anchor ts captured at openEntry —
 *  the card's startMin is the CLAMPED display value, so recomputing base + startMin*60000 used to
 *  shift a cross-midnight record's start (and end) by the clamp offset even on a zero-edit save.
 *  Create cards have no anchor: base math unchanged.
 *  `base` = the day the card was opened on ([W54 F1] dayTs anchor). */
export function entryCardTimestamps (d, base) {
  const startTs = d.create || d.anchorStartTs == null
    ? base + d.startMin * 60000
    : d.anchorStartTs + (d.startMin - (d.origStartMin != null ? d.origStartMin : d.startMin)) * 60000
  const endTs = startTs + Math.max(1, d.dur) * 60000
  return { startTs, endTs }
}

/** [W76 F1] Edit-card draft: derive the clamped display startMin and keep the TRUE anchor ts
 *  so saveEntry applies user deltas to the anchor instead of the clamped value. */
export function buildEditDraft (rec, selTs) {
  const dur = Number(rec.focusDuration || 0)
  const anchorStartTs = Number(rec.endTime) - dur * 60000
  const startMin = Math.max(0, Math.min(1439, Math.round((anchorStartTs - selTs) / 60000)))
  return {
    create: false, tomatoId: rec.tomatoId,
    // [W54 F1] anchor the card to the day it was opened on: selTs can change while the card stays open
    dayTs: selTs,
    anchorStartTs, origStartMin: startMin,
    startMin,
    dur, rest: Number(rec.restDuration || 0),
    succeed: rec.succeed !== false, taskId: rec.focusTaskId || '', manual: !!rec.manual
  }
}

/** Create-card draft: backfill at the clicked minute (caller applies the future clamp). */
export function buildCreateDraft (selTs, startMin) {
  return { create: true, tomatoId: null, dayTs: selTs, startMin, dur: 25, rest: 5, succeed: true, taskId: '', manual: true }
}

/** New manual focus record for tomato/addRecord (dateKey derives from endTime: the DB layer
 *  unconditionally re-derives it, so a 23:50+25min card used to land on different days in
 *  memory vs DB; the random tail keeps same-minute/same-length entries out of idempotent
 *  dedup — same fix as TaskAccountModal). */
export function buildCreatedRecord (d, startTs, endTs, dayKey) {
  return {
    tomatoId: 'tmt_m_' + startTs + '_' + d.dur + '_' + Math.random().toString(36).slice(2, 7), endTime: endTs,
    dateKey: dayKey,
    focus: '', focusTaskId: d.taskId || null, focusDuration: d.dur,
    rest: d.succeed ? d.rest : 0, restDuration: d.succeed ? d.rest : 0,
    succeed: d.succeed, status: 'local', manual: true
  }
}

/** Entry-card owning-task candidates: tasks anchored to the selected day (dayStart or todoTime
 *  normalized to midnight — [w18] a drifted/string dayStart failed strict equality and the row
 *  vanished); incomplete first. */
export function entryCandidates (todoList, day) {
  const cands = (todoList || []).filter(t => {
    if (t.delete) return false
    return (t.dayStart ? +dayjs(t.dayStart).startOf('day') === day : false) || (t.todoTime ? +dayjs(t.todoTime).startOf('day') === day : false)
  })
  const rank = t => (t.complete ? 1 : 0)
  return cands.sort((a, b) => rank(a) - rank(b))
}
