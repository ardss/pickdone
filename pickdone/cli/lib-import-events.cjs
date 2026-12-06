/** Calendar-event import (importEvents): rebuild a whole day's schedule from a structured event list
 * (backfill/reconstruction scenarios). Event shape: { date, start, end|24:00, title, category,
 * important, urgent, tags, estimate }. Idempotent: dedupe by (dayStart, title).
 *
 * W96 size-ratchet split from lib.js — verbatim responsibility extraction (edit-dry-run precedent),
 * all collaborators injected (lib-* factory pattern).
 */
module.exports = ({ CliError, liveTasks, evu, dayStartOf, parseDate, eventEnd, normalizeTagName,
  isValidTagName, addTodo, setEstimate, clampEstimate, ESTIMATE_MAX, ESTIMATE_MIN, toggleComplete,
  eventFocusMinutes, backfillRecord, deleteTodo, tomatoRecords }) => {
async function importEvents (events, { onProgress = () => {} } = {}) {
  if (!Array.isArray(events) || !events.length) throw new CliError('events file must be a non-empty JSON array', 'EMPTY_EVENTS')
  const existing = liveTasks()
  const seen = new Set(existing.map(t => t.dayStart + '|' + String(t.taskContent || '').trim()))
  // cli-6: the hasRecord closure was replaced by the materialized boolean at return time (see below).
  let created = 0, skipped = 0, clamped = 0
  const createdIds = []
  const failed = []
  for (const e of events) {
    const label = (e.date || '?') + ' ' + (e.start || '') + ' ' + (e.title || '').slice(0, 24)
    // W61-F2 #4: rows created by THIS event before a mid-way failure (addTodo succeeded, then
    // toggleComplete/backfillRecord threw) are rolled back below, so a rerun retries the event
    // cleanly instead of hitting `seen` → skipped forever (the "partial import never self-heals" hole).
    let createdTaskId = null
    let createdKey = null
    try {
      if (!e.date || !e.start || !e.end || !e.title) throw new CliError('missing date/start/end/title', 'BAD_EVENT')
      // cli-5: strict HH:mm validation BEFORE anything is written — a malformed time ('9:xx',
      // '25:99') used to slip past the truthiness check and create a task with NaN-derived times.
      // Bad events now land in `failed` like every other rejected event.
      const startT = evu.parseHHmm(e.start)
      if (!startT) throw new CliError('bad start time "' + e.start + '" (expect HH:mm 00:00-23:59)', 'BAD_EVENT')
      const endT = evu.parseHHmm(e.end, { allow24: true })
      if (!endT) throw new CliError('bad end time "' + e.end + '" (expect HH:mm 00:00-23:59 or 24:00)', 'BAD_EVENT')
      const key = evu.eventKey(e, dayStartOf, parseDate)
      if (seen.has(key)) { skipped++; onProgress({ label, status: 'skipped-task' }); continue }
      const { h: h1, m: m1 } = startT
      const { h: h2, m: m2 } = eventEnd(e)
      let mins = (h2 * 60 + m2) - (h1 * 60 + m1)
      if (mins <= 0) mins += 1440
      const endClamp = (e.end === '24:00') ? '23:59' : e.end
      // W84-F2 fix 3: validate before the row exists — a separator name became a ghost tag; row-level `failed` like other BAD_EVENT checks.
      const tagNames = (e.tags || []).map(t => normalizeTagName(t))
      const badTag = tagNames.find(name => !isValidTagName(name))
      if (badTag !== undefined) throw new CliError('invalid tag "' + badTag + '" (tag names must not contain separators: space # , ， . 。 ! ！ ? ？)', 'BAD_EVENT')
      const tags = tagNames.map(t => '#' + t).join(' ')
      const t = addTodo({
        content: e.title, desc: tags, category: e.category != null ? String(e.category) : undefined,
        date: e.date + ' ' + e.start,
        important: e.important ? 1 : 0, urgent: e.urgent ? 1 : 0,
        createTime: e.date + ' ' + e.start
      })
      seen.add(key)
      // W96 F3: harden the rollback contract — a falsy row (never possible now that addTodo
      // throws instead of returning null, but kept as a guard) must abort BEFORE createdTaskId
      // is set, so the catch path can never call deleteTodo(null) → TASK_NOT_FOUND and
      // mis-report a never-created row as "could NOT be rolled back".
      if (!t || !t.taskId) throw new CliError('import event "' + e.title + '": addTodo returned no task row', 'BAD_EVENT')
      createdTaskId = t.taskId
      createdKey = key
      createdIds.push(t.taskId)
      // B14 (2026-09-24): estimate>20 is no longer clamped SILENTLY (Math.min(20, …) reported
      // success while a different estimate landed — the same failure mode backfillRecord's
      // over-cap throw fixes). The row-level clamp (setEstimate → clampEstimate) still applies;
      // the event is imported, but the clamp is surfaced via onProgress and a `clamped` count
      // in the return value (event-level `failed` would overstate — the task itself succeeded).
      // W83 F2: UNDER-minimum estimates count too — a negative value was silently zeroed by
      // clampEstimate and the report claimed an unclamped import.
      if (e.estimate) {
        const want = Number(e.estimate) || 0
        try { setEstimate(t.taskId, want) } catch (er) { /* non-fatal */ }
        if (want > ESTIMATE_MAX || want < ESTIMATE_MIN) { clamped++; onProgress({ label, status: 'estimate-clamped', wanted: want, stored: clampEstimate(want) }) }
      }
      // Behavior fix (2026-09-16): a FUTURE event used to be imported as completed + with a backfilled focus
      // record — importing next week's schedule fabricated "done + accounted" history for work not yet done.
      // Future events now only create the task; completion and the ledger row are left to the real day.
      // D11 fix (2026-09-28): compare parsed TIMESTAMPS, not raw strings — a loose date like '2026-9-28'
      // sorts before '2026-09-28' lexicographically, so an actually-future event was misjudged as past
      // and got backfilled completion + a fabricated focus ledger row. Unparseable dates (NaN) are
      // treated as future: without a real day there is no basis to fabricate "done" history.
      const evDay = dayStartOf(parseDate(e.date))
      const future = !(evDay > 0 && evDay <= dayStartOf(Date.now()))
      if (!future) {
        toggleComplete(t.taskId, true, { completedAt: parseDate(e.date + ' ' + endClamp) })
        const focusMin = eventFocusMinutes(mins)
        backfillRecord({ taskId: t.taskId, content: e.title, date: e.date, at: e.start, minutes: focusMin })
        created++
        onProgress({ label, status: 'created', focusMin })
      } else {
        created++
        onProgress({ label, status: 'created-future', focusMin: null })
      }
    } catch (er) {
      // W61-F2 #4 partial self-heal: if the event already created its task row, soft-delete it and
      // release the dedupe key so a rerun re-imports the event from scratch (a complete-but-unrecorded
      // or bare row in `seen` would be skipped forever). If the rollback itself fails, keep the row
      // and say so in failed[] so the caller can clean up manually.
      let rolledBack = false
      if (createdTaskId) {
        try {
          deleteTodo(createdTaskId)
          seen.delete(createdKey)
          rolledBack = true
        } catch (delEr) { /* keep the partial row, report it */ }
      }
      const detail = { label, error: String(er.message || er) }
      if (createdTaskId) { detail.taskId = createdTaskId; detail.rolledBack = rolledBack; if (!rolledBack) detail.error += ' (partial row ' + createdTaskId + ' could NOT be rolled back — delete it before re-importing)' }
      failed.push(detail)
      onProgress({ label, status: 'failed', error: detail.error })
    }
  }
  // cli-6: hasRecord used to be returned as a LIVE CLOSURE — a function on the result object.
  // Nothing JSON-serializes a function, so every consumer that emitted/serialized the result
  // silently dropped the field, and `res.hasRecord` reads as `function` not data. Materialize it:
  // a plain boolean re-read from the ledger at return time (the d4 re-read property is preserved — it now sees rows the import itself just created).
  const hasRecord = createdIds.some(tid => (tomatoRecords() || []).some(r => r.manual && r.focusTaskId === tid))
  return { created, skipped, clamped, failed, total: events.length, hasRecord }
}

return { importEvents }
}
