import { FMT } from './core.js'
/**
 * Natural-language date parsing — the Chinese rule set is single-sourced in
 * shared/nl-date-core.mjs (also used by cli/nl-date.cjs; architecture review
 * item 5). This file keeps only the renderer-side extras: the English NL
 * branch and the Chinese/English dispatch.
 */
import { dayjs } from './core.js'
import { parseChineseNaturalDate } from '../../../shared/nl-date-core.mjs'
import { mmToHHmm } from './tomatoShared.js'

/** English NL parsing:
 *  - today / tonight / tomorrow / yesterday
 *  - this monday / next monday / on monday / on mon (defaults to next occurrence; rolls a week if today's has passed)
 *  - this weekend (= Saturday)
 *  - in 3 days / in 1 week / in 2 months
 *  - +Nd / +Nw / +Nm (CLI-friendly syntax, reuses dayjs.add)
 *  - 2026-01-15 / 2026/1/15 / Jan 15 / Jan 15, 2026 / January 15
 *  - Time: 3pm / 3:30pm / 15:00 (parsed first in the English version; the Chinese version uses the shared core's TIME_RE)
 */
const EN_MONTHS = { jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11 }
const EN_WEEK = { sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, weds: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6 }
// [W76 F4] full weekday words only: bare SHORT forms (sat/mon/thurs...) are common English
// words/prose tokens ("we sat by the river") and must not book a date without a prefix
const FULL_EN_WEEKDAYS = new Set(['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'])
function parseEnglishDate (text, base) {
  let restText = text
  let date = null
  let label = ''
  // [w29 P3] the parsed date words carried an EXPLICIT year (2026-01-15 / Jan 15 2026 / jan 2027):
  // the time roll-forward below must NOT re-interpret the user's literal date when an explicit
  // time makes it past ("Jan 15 2020 3pm" stays Jan 15 2020, it is not nudged forward).
  let explicitYear = false

  // Step 1: strip English time words from text first (recording into h/min/hasTime)
  // This lets later "date + time" combos (e.g. tomorrow 3pm) reuse the same logic
  let h = 0, min = 0, hasTime = false
  let datePart = text
  let dateLen = 0 // length of the matched date phrase (a prefix of datePart — every step-2 pattern anchors at ^)
  const m12a = text.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i)
  if (m12a) {
    h = parseInt(m12a[1], 10)
    min = m12a[2] != null ? parseInt(m12a[2], 10) : 0
    const pm = /pm/i.test(m12a[3])
    if (pm && h < 12) h += 12
    if (!pm && h === 12) h = 0
    hasTime = true
    datePart = text.replace(m12a[0], '').trim()
    restText = datePart
  } else {
    const m24a = text.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/)
    if (m24a) {
      // [W76 F5] conservative context guard: a bare H:MM token alone is often a measurement, not
      // a reminder time ("match ended 2:45" used to book a tomorrow-02:45 reminder and strip the
      // token from the title). Only treat it as a time-of-day when a time-context keyword sits
      // near it (at/today/tonight/tomorrow/yesterday/点/上午/下午/晚上/早上/中午…) or a date word
      // accompanies it; otherwise the token stays in restText untouched. The illegal-time
      // give-up and the past-time roll-forward below keep applying to genuinely consumed times.
      const near = text.slice(Math.max(0, m24a.index - 32), m24a.index + m24a[0].length + 16)
      const hasTimeCtx = /\b(?:at|today|tonight|tomorrow|yesterday)\b|[上下]?午|早上?|晚上?|中午|凌晨|深夜|点半|\d点/.test(near)
      const hasDateWord = /\b(?:today|tonight|tomorrow|yesterday|jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|sun|sunday|mon|monday|tue|tues|tuesday|wed|weds|wednesday|thu|thur|thurs|thursday|fri|friday|sat|saturday)\b|\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\b|\d{4}\s*年/.test(text)
      if (hasTimeCtx || hasDateWord) {
        h = parseInt(m24a[1], 10)
        min = parseInt(m24a[2], 10)
        hasTime = true
        datePart = text.replace(m24a[0], '').trim()
        restText = datePart
      }
    }
  }

  // [W10 2026-10-26] Step 2: parse the date from datePart (time already stripped). Every date
  // phrase now matches UNANCHORED within datePart and records its start index — previously all
  // patterns anchored at ^, so "meeting tomorrow" parsed no date at all and "meeting tomorrow
  // 3pm" fell into the time-only fallback: silently scheduled TODAY at 15:00 with the full text
  // (date words included) left in the title. The Chinese single-source (shared/nl-date-core.mjs
  // relative loop) already matches date words anywhere — this mirrors that asymmetry fix.
  const lc = datePart.toLowerCase()
  // Relative days (before week, avoiding conflict between today and thursday)
  let dateStart = -1
  let m
  if ((m = lc.match(/\btoday\b|\btonight\b/))) { date = base.startOf('day'); label = 'today' }
  else if ((m = lc.match(/\btomorrow\b/))) { date = base.add(1, 'day').startOf('day'); label = 'tomorrow' }
  else if ((m = lc.match(/\byesterday\b/))) { date = base.subtract(1, 'day').startOf('day'); label = 'yesterday' }
  // +Nd compact syntax (CLI-friendly)
  else if ((m = lc.match(/(?<=^|\s)[+-]\d+[dwm](?=\s|$)/))) {
    const sign = m[0][0] === '-' ? -1 : 1
    const absN = Math.abs(parseInt(m[0], 10))
    const u = m[0].slice(-1)
    const n = sign * absN
    if (u === 'd') date = base.add(n, 'day').startOf('day')
    else if (u === 'w') date = base.add(n, 'week').startOf('day')
    else if (u === 'm') date = base.add(n, 'month').startOf('day')
    label = m[0]
  }
  // in N days/weeks/months/years
  else {
    m = lc.match(/\bin\s+(\d+)\s+(day|days|week|weeks|month|months|year|years)\b/)
    if (m) {
      const n = parseInt(m[1], 10)
      const u = m[2].toLowerCase()
      const unit = u.startsWith('day') ? 'day' : u.startsWith('week') ? 'week' : u.startsWith('month') ? 'month' : 'year'
      date = base.add(n, unit).startOf('day')
      label = m[0]
    } else {
      // Full numeric dates YYYY-MM-DD / YYYY/M/D / YYYY.M.D (matches datePart, not the raw text
      // that still holds the stripped time phrase, and unanchored)
      // [W88 F2] a numeric match that then FAILS range validation ("2026-13-45 next friday") no
      // longer short-circuits the month-name / weekday parsing below: the old if/else shape
      // treated "regex matched" as "date produced", so a typo'd or impossible numeric date
      // suppressed every later English date word. Fall through on a failed PRODUCTION, not
      // merely on a missed regex.
      m = datePart.match(/(?<!\d)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?=\b|$)/)
      if (m) {
        const y = +m[1]; const mo = +m[2]; const d = +m[3]
        if (mo >= 1 && mo <= 12 && d >= 1 && d <= base.year(y).month(mo - 1).daysInMonth()) {
          date = base.year(y).month(mo - 1).date(d).startOf('day')
          explicitYear = true
          label = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
        }
      }
      if (!date) {
        // Jan 15 / January 15 / Jan 15 2026 / Jan 15, 2026 — and month+year without a day
        // ("jan 2027" = Jan 1, 2027). [fix 2026-10-27] the old `(\d{1,2})(?:[,\s]+(\d{4}))?`
        // greedily ate the "20" of "2027" and left "27" stranded in the title. Now the digit
        // run is matched atomically (4-digit run = year, 1-2 digit run = day), with (?!\d)
        // boundaries so glued junk like "jan 152026" fails to match entirely instead of
        // half-matching. Matched against datePart with the /i flag (not the lowercased lc) so
        // the chip label keeps the user's original casing ("Jan 15", not "jan 15").
        m = datePart.match(/\b([A-Za-z]+)\s+(\d{4}|\d{1,2})(?!\d)(?:(?:\s+|,\s*)(\d{4})(?!\d))?/)
        if (m && EN_MONTHS[m[1].toLowerCase()] != null) {
          const mo = EN_MONTHS[m[1].toLowerCase()]
          const numRun = m[2]
          const yearOnly = numRun.length === 4 // "jan 2027": month + bare year, no day
          const d = yearOnly ? 1 : +numRun
          explicitYear = yearOnly || m[3] != null
          const y = m[3] != null ? +m[3] : (yearOnly ? +numRun : base.year())
          if (d >= 1 && d <= base.year(y).month(mo).daysInMonth()) {
            date = base.year(y).month(mo).date(d).startOf('day')
            // A bare "Jan 15" (no year) that already passed this year rolls to next year,
            // same as the Chinese core's M月D日 rule
            if (!explicitYear && date.isBefore(base, 'day')) date = date.add(1, 'year')
            label = yearOnly ? `${m[1]} ${y}` : `${m[1]} ${d}${m[3] ? ' ' + m[3] : ''}`
          }
        }
        if (!date) {
          // on/this/next <weekday>
          m = lc.match(/\b(?:(on|this|next)\s+)?(sun|sunday|mon|monday|tue|tues|tuesday|wed|weds|wednesday|thu|thur|thurs|thursday|fri|friday|sat|saturday)\b/)
          // [W76 F4] bare SHORT weekday words (sat/sun/mon/thurs...) match anywhere in Latin
          // input — "we sat by the river" booked next Saturday and rewrote the title. Short
          // forms now require an on/this/next prefix; full words (saturday) stay bare-matchable.
          if (m && !m[1] && !FULL_EN_WEEKDAYS.has(m[2])) m = null
          if (m) {
            const targetDow = EN_WEEK[m[2]]
            const baseDow = base.day() // 0=Sun
            let diff = (targetDow - baseDow + 7) % 7
            // on <weekday> defaults to next week; this <weekday> this week (next week if already past); next <weekday> always next week.
            // The prefix is read from the MATCHED span (m[1]) — the phrase may sit mid-text.
            const isNext = m[1] === 'next'
            const isOn = m[1] === 'on'
            const isThis = m[1] === 'this'
            // Bare weekday (no prefix) defaults to on = next occurrence
            if (isOn || (!isThis && !isNext)) diff = diff === 0 ? 7 : diff
            else if (isThis) { if (diff === 0) diff = 7 } else if (isNext) {
              // "next X" forces next week: the bare next occurrence is pushed out of the base's
              // calendar week when it would land inside it (next friday from a Tuesday is NEXT
              // week's Friday, never this week's; from a Tuesday, "next monday" already lands
              // next week and stays there). Previously next resolved identically to a bare
              // weekday, contradicting this file's header doc.
              if (baseDow + diff < 7) diff += 7
            }
            date = base.add(diff, 'day').startOf('day')
            label = m[0]
          } else if ((m = lc.match(/\bthis\s+weekend\b|\bweekend\b/))) {
            // This Saturday (0-6 days from now). [fix 2026-10-27] `diff || 7` pushed Saturday's
            // own "this weekend" to NEXT Saturday; diff===0 means today IS Saturday — keep it.
            const baseDow = base.day()
            const diff = (6 - baseDow + 7) % 7
            date = base.add(diff, 'day').startOf('day')
            label = 'weekend'
          }
        }
      }
    }
  }
  if (date && m) { dateStart = m.index; dateLen = m[0].length }

  // Shared contract (shared/nl-date-core.mjs): restText = the input with the date words removed.
  // At this point restText is always datePart (the step-1 time-strip branches built it from
  // datePart; the pure-date path used to leave the whole raw text, so "meeting friday" saved the
  // content "meeting friday" WITH the Friday chip set — duplicate phrase). Strip the matched
  // date phrase (anywhere in datePart since the W10 unanchor fix) and trim the junction
  // whitespace/punctuation. Pure-date input yields '' — same as the Chinese core (QuickAdd
  // falls back to the raw text when restText is empty).
  if (date && dateLen) {
    restText = (datePart.slice(0, dateStart) + ' ' + datePart.slice(dateStart + dateLen))
      .replace(/^[\s,、.]+/, '').replace(/\s{2,}/g, ' ').trim() // mid-text removal collapses the junction gap
  }

  // Time was already extracted in step 1; below only applies h/min onto date.
  // Time-only input ("3pm" / "15:00") has no date part: land on today, rolling to
  // tomorrow when the time already passed — same semantics as the Chinese core's
  // time-only branch ("3点").
  if (!date) {
    if (!hasTime) return { date: null, label: '', restText: text }
    date = base.startOf('day')
    label = 'today'
  }
  if (hasTime) {
    // Out-of-range time (25:00): give up WHOLESALE instead of half-applying. The old
    // `{ date, label, restText: text }` landed the date chip while keeping the raw text
    // in the task body — QuickAdd rendered a chip for an input the user never got.
    if (h > 23 || min > 59) return { date: null, label: '', restText: text }
    let d = date.hour(h).minute(min).second(0)
    // [w29 P3] Explicit time given: already past → roll forward one day (consistent with the
    // Chinese version) — but ONLY when the date words did not pin a year: "Jan 15 2020 3pm" is
    // the user's literal date and must not be silently nudged. After the single roll the result
    // is re-checked and KEPT even if base has moved past it (e.g. an implicit date more than a
    // day behind): one corrective roll max — we never loop into multi-day shifts the user
    // did not ask for.
    // [W41-F1] label sync: repo cross-midnight semantics (w30 [1b]) deliberately roll a past
    // time +1 even over relative date words ("今天 3pm" → tomorrow) to keep such tasks usable —
    // only year-pinned dates stay literal. The label must FOLLOW the rolled date: the old code
    // kept 'today 15:00' on tomorrow's date, chip text and date diverged.
    if (!explicitYear && d.isBefore(base)) {
      d = d.add(1, 'day')
      // [W41-F1] 'today' → 'tomorrow' so the chip label follows the rolled date.
      // [W89 F1] same contract extended to the remaining relative day words: the roll used to
      // leave 'yesterday 15:00' / 'weekend 15:00' on a TODAY/TOMORROW date. Re-derive the day
      // word from where the date actually landed (yesterday+1 → today; a Saturday-own
      // 'weekend' time rolls to Sunday → tomorrow). Labels that carry their own date words
      // ('friday', 'jan 15', '+2d') stay literal — out of scope here.
      if (label === 'today' || label === 'yesterday' || label === 'weekend') {
        label = d.isSame(base, 'day') ? 'today' : 'tomorrow'
      }
      date = d
    } else {
      date = d
    }
    label = (label ? label + ' ' : '') + mmToHHmm(h * 60 + min)
  }
  // restText is the input minus the consumed date/time words; '' is a valid result for
  // pure-date input (callers fall back to the raw text) — no `|| text` fallback here.
  return { date, label, restText }
}

/**
 * Public entry — dispatches Chinese input to the shared core (single source
 * with the CLI) and English input to the renderer-only branch above.
 * Bilingual Chinese/English NL expressions supported:
 *   Chinese (shared core): 今天 (today)/明天 (tomorrow)/后天 (day after tomorrow)/大后天/N天后 (in N days)/下周X (next week X)/本周X (this week X)/周末 (weekend)/M月D日 (Month-Day)/YYYY-MM-DD etc.
 *   English (renderer-only): today/tomorrow/yesterday/tonight/this monday/next monday/in N days/+Nd/this week/on Mon/Jan 15/2026-01-15 etc.
 */
export function parseNaturalDate (text, base = dayjs()) {
  const raw = String(text || '').trim()
  if (!raw) return { date: null, label: '', restText: '' }
  // English branch: check if purely English / Latin letters clearly outnumber Chinese first (avoids misjudging "今天" = today)
  const hasLatin = /[A-Za-z]/.test(raw)
  const hasCJK = /[一-鿿]/.test(raw)
  if (hasLatin && !hasCJK) {
    return parseEnglishDate(raw, base)
  }
  if (hasCJK && hasLatin) {
    // Mixed input ("明天3pm", "周五 15:00 吃饭"): the Chinese core's TIME_RE does not
    // know English time phrases, so the English time word would be silently dropped.
    // Peel the English time phrase off first, parse the remaining CJK text with the
    // shared core, then apply the peeled time onto the parsed date.
    const peeled = peelEnglishTime(raw)
    if (!peeled.hasTime) return parseChineseNaturalDate(peeled.text, base, FMT.cnFull)
    // [mixed-illegal-time fix] Illegal time word ("明天 45pm 买菜"): the old path returned the
    // Chinese parse of the ALREADY-PEELED text, so the bogus "45pm" vanished without a trace
    // from restText — same silent-swallow class the English branch gave up wholesale on
    // (restText keeps the raw text). Re-run the Chinese core on the untouched raw so restText
    // keeps the full original input and the word stays visible to the user.
    if (peeled.h > 23 || peeled.min > 59) return parseChineseNaturalDate(raw, base, FMT.cnFull)
    const cnResult = parseChineseNaturalDate(peeled.text, base, FMT.cnFull)
    const d = cnResult.date || base.startOf('day')
    // [w30 P2] explicit-year gate — same semantics as the English branch's `!explicitYear`
    // roll guard above: a PINNED full date ("2025年1月1日 3pm" / "2025-1-1 3pm") is the user's
    // literal date; when its explicit time already passed the old unconditional +1 day moved
    // the date AND silently changed its year. Detect the core's full-date shapes (the whole
    // trimmed string must be a full date for the core to consume them, so anchoring here is
    // faithful) and skip the corrective roll for them.
    const trimmedCn = peeled.text.trim()
    const explicitYear = /(?:^|\s)\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:$|\s)/.test(trimmedCn) ||
      /^\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*[日号]$/.test(trimmedCn)
    let withTime = d.hour(peeled.h).minute(peeled.min).second(0)
    // [W41-F1] roll guard unchanged (w30 [1b] pins the corrective roll over relative date
    // words; only year-pinned dates stay literal) — the label below already follows the date
    if (!explicitYear && withTime.isBefore(base)) withTime = withTime.add(1, 'day')
    return {
      date: withTime,
      label: (cnResult.label ? cnResult.label + ' ' : '') + mmToHHmm(peeled.h * 60 + peeled.min),
      restText: cnResult.restText
    }
  }
  // Chinese path: shared core; the full-date label format stays locale-aware via FMT.cnFull
  return parseChineseNaturalDate(raw, base, FMT.cnFull)
}

/** Extract an English time phrase (3pm / 3:30pm / 15:00) from mixed CJK text,
 * returning {h, min, hasTime, text} where text is the input minus the phrase. */
function peelEnglishTime (text) {
  const m12 = text.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i)
  if (m12) {
    let h = parseInt(m12[1], 10)
    const min = m12[2] != null ? parseInt(m12[2], 10) : 0
    const pm = /pm/i.test(m12[3])
    if (pm && h < 12) h += 12
    if (!pm && h === 12) h = 0
    return { h, min, hasTime: true, text: text.replace(m12[0], '').trim() }
  }
  // [W88 F1] the bare H:MM branch now carries the same [W76 F5] conservative guard the
  // pure-English branch has (line ~51): a bare H:MM in mixed CJK+English text is often a
  // measurement, not a reminder time ("比赛回放 ended 2:45" booked a tomorrow-02:45 reminder
  // and stripped the token from the title). Only treat it as a time-of-day when a time-context
  // keyword sits near it, or a date word accompanies it — the CJK date words the Chinese core
  // accepts are added to the English keyword set so legit "周五 15:00" phrasing keeps working.
  // The digit boundaries (?<!\d)(?!\d) additionally stop the hour group from silently
  // re-anchoring inside a longer illegal run ("明天 25:00 meet" used to match "5:00" → booked
  // tomorrow 05:00 and left a mangled "明天 2 meet" title); an unmatchable token now falls to
  // the Chinese core, whose own illegal-time give-up keeps it visible in restText.
  const m24 = text.match(/(?<!\d)([01]?\d|2[0-3]):([0-5]\d)(?!\d)/)
  if (m24) {
    const near = text.slice(Math.max(0, m24.index - 32), m24.index + m24[0].length + 16)
    const hasTimeCtx = /\b(?:at|today|tonight|tomorrow|yesterday)\b|[上下]?午|早上?|晚上?|中午|凌晨|深夜|今晚|明晚|点半|\d{1,2}[点时]/.test(near)
    const hasDateWord = /\b(?:today|tonight|tomorrow|yesterday|jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|sun|sunday|mon|monday|tue|tues|tuesday|wed|weds|wednesday|thu|thur|thurs|thursday|fri|friday|sat|saturday)\b|\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\b|\d{4}\s*年|[今明后]天|大后天|周[一二三四五六日天末]|星期|礼拜|\d{1,2}\s*月|\d{1,2}\s*[日号]|\d+天[后前]/.test(text)
    if (hasTimeCtx || hasDateWord) {
      return { h: parseInt(m24[1], 10), min: parseInt(m24[2], 10), hasTime: true, text: text.replace(m24[0], '').trim() }
    }
  }
  return { h: 0, min: 0, hasTime: false, text }
}
