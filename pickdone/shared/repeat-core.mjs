/**
 * Shared repeat engine — the single source of truth for expandRepeatDates, used by BOTH the
 * renderer (renderer/js/utils/repeat.js) and the main process/CLI (src/main/core/todo-core.js).
 * Replaces the hand-maintained line-by-line port that had already drifted semantically:
 *   (a) month branch — the main process still did `if (md > dim) continue` while the renderer
 *       clamps effDay = min(md, dim); a monthly 31-day task lost its occurrence in every short
 *       month on the main-process side.
 *   (b) week branch — the renderer dedupes repeatWeekDays with a Set, the main process did not,
 *       so duplicated weekday entries produced duplicate instances on the main-process side.
 * The alignment to the renderer's clamp+dedupe semantics is a deliberate behavior fix.
 *
 * Pure module: the dayjs factory and the lunar conversion are injected by the caller
 * (browser passes the UMD global, Node passes require('dayjs')), same pattern as
 * shared/limits.mjs / shared/parse-date.mjs.
 */

export const REPEAT_DEFAULTS = {
  repeatType: 'day',  // enum: day/week/month/year; legacy values '天'/'周'/'月'/'年' kept compatible via normalizeRepeatType
  repeatInterval: 1,
  repeatDayCount: 90,
  repeatWeekCount: 52,
  repeatMonthCount: 24,
  repeatYearCount: 5,
  repeatWeekDays: [1, 2, 3, 4, 5],
  repeatMonthDays: [1],
  repeatYearMonth: 1,
  repeatYearMonthDay: 1,
  repeatYearType: '公历',
  skipStatutoryHolidays: false,
  skipWeekends: false,
  statutoryWorkdays: false
}

/** Legacy Chinese → new English enum mapping (with historical fault tolerance); new code uniformly uses day/week/month/year, both renderer and CLI pass through here before writing */
const REPEAT_TYPE_MAP = { '天': 'day', '周': 'week', '月': 'month', '年': 'year', 'day': 'day', 'week': 'week', 'month': 'month', 'year': 'year' }
const REPEAT_YEAR_TYPE_MAP = { '公历': 'gregorian', '农历': 'lunar', 'gregorian': 'gregorian', 'lunar': 'lunar' }
// Unknown values always fall back to defaults: a past `|| v` passthrough meant the main process
// silently produced an empty sequence for dirty values, breaking the chain, while the renderer
// expanded by day — the two sides diverged.
export function normalizeRepeatType (s) { return REPEAT_TYPE_MAP[s] || 'day' }
export function normalizeYearType (s) { return REPEAT_YEAR_TYPE_MAP[s] || 'gregorian' }

export function isWeekend (d) { return d.isoWeekday() > 5 }

/** Lunar (y,m,d) → solar dayjs; returns null when the library is missing or the date is invalid
 *  (e.g. a non-existent 29th lunar day). lunarLib is the ISC solarlunar module (UMD/default shaped). */
export function makeLunarToSolar (dayjs, lunarLib) {
  return function lunarToSolar (y, m, d) {
    if (!lunarLib || !lunarLib.lunar2solar) return null
    try {
      const r = lunarLib.lunar2solar(y, m, d)
      if (!r || !r.cYear) return null
      const [yy, mm, dd] = [r.cYear, r.cMonth, r.cDay]
      const t = dayjs(`${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`)
      // Round-trip validation: dayjs silently carries over non-existent dates, must reject
      if (+t.date() !== dd || +(t.month() + 1) !== mm) return null
      return t
    } catch { return null }
  }
}

/* ================= Repeat-group renewal (single source for CLI + renderer) ================= */

/**
 * Is the completed instance the last (latest) one in its repeat group? Only the last instance
 * renews; future instances must be left untouched. No-date instances (dayStart=0) never renew
 * (they would expand a bogus 1970 chain).
 * @param completedTodo the instance that was completed
 * @param group all active instances in the group (repeatId === rid, not deleted)
 */
export function isLastRepeatInstance (completedTodo, group) {
  if (!completedTodo || !completedTodo.dayStart) return false
  const valid = (group || []).filter(t => t.dayStart > 0)
  if (!valid.length) return false
  const lastDay = Math.max(...valid.map(t => t.dayStart))
  return completedTodo.dayStart >= lastDay
}

/**
 * Fields a renewed instance carries over from the instance being renewed (P2-4 single source —
 * the CLI twin (cli/lib.js renewal) and the renderer twin (store/todo.js ensureNextRepeatInstance
 * → addTodo payload) must agree on exactly this set; the D5 parity fixes had to be applied twice
 * before this was extracted). `t.x || 0` semantics are the established contract on both ends.
 *
 * D18-DOM2 (B6 carry-set convergence, 2026-10-02): the two ends used to carry DIVERGENT halves —
 * the CLI renewal kept priority/important/urgent/deadlineTs/reminderExtra but dropped attachments
 * (image/files hard-nulled), while the App's RepeatModal generation kept todoImage/fileList but
 * dropped the quadrant/extra attributes. Converged on the SUPERSET (attachments AND quadrant/extra):
 * a repeated task is a user-authored template, and silently losing either half of it on renewal is
 * a data-loss surprise. Both the CLI expansion (cli/lib-repeat.cjs buildRenewalInstance) and the
 * App's RepeatModal generation payload (renderer/js/components/RepeatModal.vue) now consume this
 * exact set — do NOT re-diverge one end without changing both.
 */
export function renewalCarryFields (t, next) {
  // D20-DOMB3 (2026-10-02, behavior CHOSEN = SHIFT, not drop): reminderExtra are ABSOLUTE
  // timestamps anchored to the instance's day; carrying them verbatim onto a renewed instance
  // dated dayDiff days later kept every extra stuck in the past forever, and each generation
  // added another stale entry — past-dated extras force the scheduler's needsCatchUp full
  // reloads. Shift each extra by the renewal day-diff (next.todoTime - t.dayStart), the same
  // re-anchor semantic as cli/lib-date.cjs dateChangeReminderPatch (edit --date) and the
  // EditPanel date change. When the anchor is unknown (no dayStart on either side) the extras
  // are DROPPED rather than carried at a wrong day; non-finite/non-positive junk is filtered.
  // [P1 2026-10-09, ROOT fix of the 2026-10-08 timed-renewal propagation miss] dayDiff must be a
  // PURE day diff: since nextRepeatInstance re-anchored the renewal base from midnight to the
  // completed instance's full todoTime (line ~140), next.todoTime carries a time-of-day offset.
  // `next.todoTime - t.dayStart` used to include that offset, so every reminderExtra timestamp
  // drifted FORWARD by the instance's time-of-day on every generation (14:30 → +14.5h per gen).
  // Normalize next.todoTime to its LOCAL midnight (the same primitive dayjs startOf('day') uses;
  // this module has no dayjs import, Date#setHours is the equivalent) before subtracting t.dayStart
  // (t.dayStart is local midnight by contract).
  const nextDayStart = next && next.todoTime > 0 ? new Date(next.todoTime).setHours(0, 0, 0, 0) : 0
  const dayDiff = (nextDayStart > 0 && t.dayStart > 0) ? nextDayStart - t.dayStart : null
  const extras = Array.isArray(t.reminderExtra) ? t.reminderExtra : []
  // [P2 2026-10-15] deadlineTs is ALSO an absolute timestamp anchored to the instance's day — the
  // old `t.deadlineTs || 0` verbatim carry kept the deadline on the OLD instance's date while the
  // renewed instance moved dayDiff days later: the new instance was born overdue and the stale
  // deadline accumulated generation after generation. Shift it by the same pure dayDiff used for
  // reminderExtra above; when the anchor is unknown (dayDiff == null) there is no correct target
  // day, so fall back to the historical verbatim carry rather than silently zeroing a real deadline.
  const deadlineTs = (dayDiff != null && t.deadlineTs > 0) ? t.deadlineTs + dayDiff : (t.deadlineTs || 0)
  return {
    reminderTime: next.reminderTime,
    reminderOffsets: Array.isArray(t.reminderOffsets) ? t.reminderOffsets : [],
    reminderExtra: dayDiff == null ? [] : extras.filter(v => Number.isFinite(v) && v > 0).map(v => v + dayDiff),
    difficulty: t.difficulty || 0,
    priority: t.priority || 0,
    deadlineTs,
    important: t.important || 0,
    urgent: t.urgent || 0,
    image: t.image || null,
    files: t.files || null,
    repeatId: t.repeatId
  }
}

/**
 * Repeat-group renewal computation (pure): when the last instance in the group is completed,
 * returns the next instance's {todoTime, reminderTime} per the rule; null when no renewal is needed.
 * @param deps { dayjs, lunarToSolar } — same injection as expandRepeatDates
 */
export function nextRepeatInstance (completedTodo, group, rule, holidayList = [], deps) {
  if (!rule) return null
  if (!isLastRepeatInstance(completedTodo, group)) return null
  const { dayjs } = deps
  const valid = group.filter(t => t.dayStart > 0)
  const lastDay = Math.max(...valid.map(t => t.dayStart))
  // [P1 2026-10-08] lastDay is a local midnight (isLastRepeatInstance keys on dayStart), so a TIMED
  // instance (14:30) renewed on completion used to expand from 00:00 — the new instance dropped to
  // all-day and STAYED all-day for every subsequent generation, diverging from RepeatModal's
  // generation (RepeatModal expands from the timed todoTime). Anchor at the completed instance's
  // full todoTime: expandRepeatDates reads its time-of-day (hour/minute) while the day branches
  // only compare startOf('day'), so a timed instance renews at the same time-of-day and an
  // all-day instance (todoTime === dayStart midnight) stays all-day. Both consumers (renderer
  // store/todo.js ensureNextRepeatInstance and CLI cli/lib-repeat.cjs renewRepeatAfterComplete)
  // go through this single source.
  const dates = expandRepeatDates(completedTodo.todoTime || lastDay, rule, holidayList, deps)
  // Next occurrence must be on a day AFTER the completed day (strictly), matching the old
  // midnight-base semantics: with the old `ts > completedTodo.dayStart` filter a midnight base
  // excluded the base day by equality, but a timed base makes the base day's own occurrence
  // (e.g. today 14:30 > today 00:00) pass that filter — re-minting today's already-completed
  // instance. Compare start-of-day instead, so day/week/month branches keep excluding the
  // completed day while time-of-day now survives the expansion.
  const next = dates.map(d => +d).find(ts => +deps.dayjs(ts).startOf('day') > (completedTodo.dayStart || 0))
  if (!next) return null
  let remind = 0
  if (completedTodo.reminderTime > 0 && completedTodo.dayStart) {
    const r = dayjs(completedTodo.reminderTime)
    remind = dayjs(next).hour(r.hour()).minute(r.minute()).second(0).valueOf()
  }
  return {
    todoTime: next,
    reminderTime: remind,
    reminderOffsets: Array.isArray(completedTodo.reminderOffsets) ? completedTodo.reminderOffsets : [],
    reminderExtra: Array.isArray(completedTodo.reminderExtra) ? completedTodo.reminderExtra : []
  }
}

/**
 * Generate the repeating date sequence
 * @param baseTs first entry's timestamp
 * @param settings repeatSettingsV2
 * @param holidayList [{dateString:'YYYY-MM-DD', holiday:true|false}]
 * @param deps { dayjs, lunarToSolar } — injected (browser UMD global vs Node require; lunar optional)
 * @returns [dayjs...] including the first day, ascending
 */
export function expandRepeatDates (baseTs, settings, holidayList = [], deps) {
  const { dayjs, lunarToSolar } = deps
  if (typeof dayjs !== 'function') throw new Error('expandRepeatDates: dayjs dependency must be injected')
  const s = Object.assign({}, REPEAT_DEFAULTS, settings, { repeatType: normalizeRepeatType(settings.repeatType || REPEAT_DEFAULTS.repeatType), repeatYearType: normalizeYearType(settings.repeatYearType || REPEAT_DEFAULTS.repeatYearType) })
  const holSet = new Set(holidayList.filter(h => h.holiday).map(h => h.dateString))
  const workdaySet = new Set(holidayList.filter(h => !h.holiday).map(h => h.dateString))

  const isWknd = d => d.isoWeekday() > 5
  const FMT_DATE = 'YYYY-MM-DD'
  const skipDate = d => {
    if (s.statutoryWorkdays) {
      if (holSet.has(d.format(FMT_DATE))) return true
      if (isWknd(d) && !workdaySet.has(d.format(FMT_DATE))) return true
    } else {
      if (s.skipStatutoryHolidays && holSet.has(d.format(FMT_DATE))) return true
      if (s.skipWeekends && isWknd(d)) return true
    }
    return false
  }

  const out = []
  const pushDay = i => dayjs(baseTs).add(i * s.repeatInterval, 'day')

  switch (s.repeatType) {
    case 'day':
      for (let i = 0; i < s.repeatDayCount; i++) {
        const d = pushDay(i)
        if (!skipDate(d)) out.push(d)
      }
      break
    case 'week': {
      let anchor = dayjs(baseTs)
      for (let w = 0; w < s.repeatWeekCount; w++) {
        // Set dedupe: duplicated weekday entries must not produce duplicate instances
        // Range guard (dirty-data defense, same clamp convention as the month branch): wd=0 or wd=8
        // used to cross into adjacent weeks via `wd - 1` offsets and mint extra instances.
        for (const wd of [...new Set(s.repeatWeekDays || [])].filter(w => w >= 1 && w <= 7).sort((a, b) => a - b)) {
          // Weekdays within the current week that are >= the anchor day; then jumps one week at a time
          const startOfWeek = anchor.startOf('isoWeek')
          const target = startOfWeek.add(wd - 1, 'day')
          if (target.isBefore(dayjs(baseTs).startOf('day'))) continue
          if (!skipDate(target)) out.push(target.hour(dayjs(baseTs).hour()).minute(dayjs(baseTs).minute()))
        }
        anchor = anchor.add(s.repeatInterval, 'week')
      }
      break
    }
    case 'month': {
      let cursor = dayjs(baseTs).date(1)
      for (let mi = 0; mi < s.repeatMonthCount; mi++) {
        for (const md of [...new Set(s.repeatMonthDays || [])].sort((a, b) => a - b)) {
          const dim = cursor.daysInMonth()
          // End-of-month clamp: the 31st in a 30-day month falls onto the month's last day
          // (universal calendar semantics); the old main-process `if (md > dim) continue` made a
          // 1-31 monthly repeat silently vanish for entire 2/4/6/9/11 months
          // Lower-bound guard first: md=0 used to hit dayjs date(0) = the PREVIOUS month's last day.
          const effDay = Math.min(Math.max(md, 1), dim)
          const target = cursor.date(effDay)
          if (target.isBefore(dayjs(baseTs).startOf('day'))) continue
          if (!skipDate(target)) out.push(target.hour(dayjs(baseTs).hour()).minute(dayjs(baseTs).minute()))
        }
        cursor = cursor.add(s.repeatInterval, 'month')
      }
      break
    }
    case 'year': {
      const y = dayjs(baseTs).year()
      const years = Math.max(1, s.repeatYearCount)
      for (let yi = 0; yi < years; yi++) {
        const yy = y + yi * s.repeatInterval
        if (s.repeatYearType === 'gregorian') {
          // Same end-of-month clamp as the month branch above: a Feb-29 yearly repeat must land on
          // Feb 28 in non-leap years instead of the whole year's instance silently vanishing
          // (the old `if (dd > dim) skip` lost entire years for leap-day rules).
          const mm = String(s.repeatYearMonth).padStart(2, '0')
          const dim = dayjs(`${yy}-${mm}-01`).daysInMonth()
          // W91 F3 (P3): lower-bound guard mirrors the month branch above — a dirty synced
          // blob with repeatYearMonthDay=0 used to build dayjs(yy,mm,0) (invalid/previous-month
          // day), silently skipping the whole year's occurrence EVERY year.
          const effDay = Math.min(Math.max(s.repeatYearMonthDay, 1), dim)
          const target = dayjs(`${yy}-${mm}-${String(effDay).padStart(2, '0')}`)
          if (target.isValid() && !target.isBefore(dayjs(baseTs).startOf('day')) && !skipDate(target)) {
              out.push(target.hour(dayjs(baseTs).hour()).minute(dayjs(baseTs).minute()))
          }
        } else if (s.repeatYearType === 'lunar') {
          // Lunar yearly: fixed lunar month/day → converted per solar year (leap month falls back to the plain month; years lacking 29th/30th lunar days are skipped automatically)
          const target = lunarToSolar ? lunarToSolar(yy, s.repeatYearMonth, s.repeatYearMonthDay) : null
          if (target && !target.isBefore(dayjs(baseTs).startOf('day')) && !skipDate(target)) {
            out.push(target.hour(dayjs(baseTs).hour()).minute(dayjs(baseTs).minute()))
          }
        }
      }
      break
    }
    default:
      break
  }
  return out.sort((a, b) => a.valueOf() - b.valueOf())
}
