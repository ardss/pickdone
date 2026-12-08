/* Pure helpers for the events-import path. eventKey needs the lib's dayStartOf/parseDate — passed in. */
const { FOCUS_MAX_MINUTES } = require('../shared/limits.mjs')
function eventFocusMinutes (mins) {
  // Focus duration = wall-clock duration ×0.75 (reserving breaks), rounded to 25-min whole tomatoes, minimum one tomato
  const raw = Math.max(25, Math.round(mins * 0.75 / 25) * 25)
  // Clamp to the DB-layer focus cap (FOCUS_MAX_MINUTES): an unclamped value makes backfillRecord
  // throw USAGE and importEvents rolls back the already-created task, so the event lands
  // permanently in `failed`. Truncate rather than split into several ledger rows: the row
  // represents ONE event's focus block — splitting would fabricate several tomato sessions for
  // a single wall-clock block and skew per-day focus stats; truncation keeps the row (matching
  // how estimate clamps behave).
  return Math.min(FOCUS_MAX_MINUTES, raw)
}
/** Strict HH:mm validator for the events-import path. Returns {h, m} or null — garbage such as
 *  '9:xx' or '25:99' must yield null, never NaN arithmetic (NaN durations, nonsense task times).
 *  `allow24` accepts exactly '24:00' (end-of-day sentinel, clamped to 23:59). */
function parseHHmm (s, { allow24 = false } = {}) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s == null ? '' : s).trim())
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  if (min > 59) return null
  if (h === 24 && allow24 && min === 0) return { h: 24, m: 0 }
  if (h > 23) return null
  return { h, m: min }
}
function eventEnd (e) {
  const t = parseHHmm(e.end, { allow24: true })
  if (!t) return { h: NaN, m: NaN }
  if (t.h === 24) return { h: 23, m: 59 }
  return t
}
function eventKey (e, dayStartOf, parseDate) {
  return dayStartOf(parseDate(e.date + ' ' + e.start)) + '|' + String(e.title || '').trim()
}
/** Pure parse of `netstat -ano` LISTENING output — unique numeric pids from the last column.
 *  Kept free of process spawning so it is unit-testable without netstat. Empty/garbage input → []. */
function pidsFromNetstatOutput (text) {
  return [...new Set(String(text || '').split(/\r?\n/)
    .map(l => l.trim().split(/\s+/).pop())
    .filter(p => /^\d+$/.test(p)))]
}
module.exports = { eventFocusMinutes, eventEnd, eventKey, pidsFromNetstatOutput, parseHHmm }
