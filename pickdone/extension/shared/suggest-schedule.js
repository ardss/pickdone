// PickDone capture extension — scheduling suggestion heuristic ("watching -> scheduled").
// Pure functions: inputs in, suggestion out. No chrome.*, no clock reads inside the pure
// helpers (callers pass `now`), fully unit-tested in Node.
//
// Day rule: if the item is captured at/after 20:00 local time it lands on TOMORROW,
// otherwise on TODAY. Minute estimate: page duration rounded UP to whole minutes
// (a 90-second short is worth at least 1 minute of the user's day; the user can always
// edit the number in the popup).

const EVENING_HOUR = 20 // local hour at/after which captures are scheduled for tomorrow
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

/** Local calendar day 'YYYY-MM-DD' of a Date (no UTC shifting, no dependencies). */
export function formatLocalDay (date) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/**
 * The suggested schedule day for a capture happening at `now` (Date or ms or
 * parseable date string). Returns { day: 'YYYY-MM-DD', boundary: 'today'|'tomorrow' }.
 */
export function suggestDay (now = new Date()) {
  const at = now instanceof Date ? now : new Date(now)
  const day = new Date(at.getFullYear(), at.getMonth(), at.getDate())
  let boundary = 'today'
  if (at.getHours() >= EVENING_HOUR) {
    day.setDate(day.getDate() + 1) // Date arithmetic handles month/year rollover
    boundary = 'tomorrow'
  }
  return { day: formatLocalDay(day), boundary }
}

/**
 * Suggest minutes + day for one detected item.
 * @param {object} input
 * @param {string} [input.site]      detector site id (youtube/bilibili/douyin/generic)
 * @param {string} [input.kind]      detector kind ('video'|'note'|'page')
 * @param {number|null} [input.durationSeconds] page duration estimate (null = unknown)
 * @param {Date|number|string} [input.now] capture time (defaults to call time in the popup)
 * @returns {{ suggestedMinutes: number|null, suggestedDay: string, reason: string }}
 */
export function suggestSchedule ({ site = '', kind = 'page', durationSeconds = null, now = new Date() } = {}) {
  const { day, boundary } = suggestDay(now)
  // Only video/note kinds are estimable from a page duration; generic pages never are.
  const estimable = kind === 'video' || kind === 'note'
  let suggestedMinutes = null
  if (estimable && Number.isFinite(durationSeconds) && durationSeconds > 0) {
    suggestedMinutes = Math.max(1, Math.ceil(durationSeconds / 60))
  }
  const when = boundary === 'tomorrow'
    ? 'captured at or after 20:00, scheduled for tomorrow'
    : 'captured before 20:00, scheduled for today'
  const reason = suggestedMinutes != null
    ? `About ${suggestedMinutes} min based on the ${site || 'video'} page duration; ${when}.`
    : `No duration found on the page — type the minutes you need; ${when}.`
  return { suggestedMinutes, suggestedDay: day, reason }
}

/**
 * The stable schedule note appended to the captured task content when the desktop
 * capture door has no dedicated due/estimate fields:
 *   'Suggested: 25 min · due 2026-12-04'   (with a minute estimate)
 *   'Suggested: due 2026-12-04'            (estimate unknown)
 */
export function formatScheduleNote ({ minutes = null, day } = {}) {
  if (!DAY_RE.test(String(day || ''))) throw new TypeError('day must be a YYYY-MM-DD string')
  const min = Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes) : null
  return min != null
    ? `Suggested: ${min} min · due ${day}`
    : `Suggested: due ${day}`
}
