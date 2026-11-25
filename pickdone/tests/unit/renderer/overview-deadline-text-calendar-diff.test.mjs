/**
 * ProjectOverviewView.deadlineText divided raw milliseconds by 86400000 and ceil'd while
 * deadlineClass used the dayStart calendar diff (dueStateOf) — on a DST 25h day the text
 * said "2 days" while the pill styled as "soon" (due within 3). The text now derives from
 * the same calendar-day diff.
 * Run: node --test tests/unit/renderer/overview-deadline-text-calendar-diff.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const src = fs.readFileSync(path.join(ROOT, 'renderer/js/views/ProjectOverviewView.vue'), 'utf8')

function extractBlock (anchor) {
  const open = src.indexOf('{', src.indexOf(anchor))
  assert.ok(open > -1, 'anchor found: ' + anchor)
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(open + 1, i) }
  }
  assert.ok(false, 'block closed: ' + anchor)
}

/* Synthetic America/New_York calendar (this Windows host ignores the TZ env var, so the
   DST shift is simulated): local-midnight anchors honor the 2026 fall-back on Nov 1
   (25h day). Injected as `dayStart` into the compiled SFC code. */
function nyOffsetMs (ts) {
  // DST 2026: Mar 8 07:00 UTC -> Nov 1 06:00 UTC
  return (ts >= Date.UTC(2026, 2, 8, 7) && ts < Date.UTC(2026, 10, 1, 6)) ? -4 * 3600e3 : -5 * 3600e3
}
function dayStartNY (ts) {
  const local = ts + nyOffsetMs(ts)
  const midLocalUtc = Math.floor(local / 864e5) * 864e5
  let inst = midLocalUtc - nyOffsetMs(midLocalUtc)
  inst = midLocalUtc - nyOffsetMs(inst)
  return inst
}
const dayjsNY = (ts) => ({
  __ts: ts,
  diff: (other, unit) => Math.round((ts - (other && other.__ts !== undefined ? other.__ts : other)) / 864e5)
})
const t = (k, p) => (p && p.n !== undefined) ? k + ':' + p.n : k

function makeDeadlineText () {
  const body = extractBlock('deadlineText (ts)')
  return new Function('dayjs', 'dayStart', 'return function deadlineText (ts) {' + body + '}')(dayjsNY, dayStartNY)
}

test('deadlineText counts calendar days, matching deadlineClass across a DST 25h day', () => {
  const deadlineText = makeDeadlineText()
  // fall-back day: Nov 1 2026 (25h). base injected as the day anchor (ProjectView.daysLeft caliber).
  const base = dayStartNY(Date.UTC(2026, 10, 1, 12))
  const ctx = { $t: t, $store: { state: { todo: { todayTimestamp: base } } } }
  // 25 elapsed hours to Nov 2 midnight = tomorrow: text must say 1 day (class channel 'soon' agrees)
  const tomorrow = dayStartNY(Date.UTC(2026, 10, 2, 12))
  assert.equal((tomorrow - base) / 3600e3, 25, 'synthetic calendar must reproduce the 25h fall-back day')
  assert.equal(deadlineText.call(ctx, tomorrow), 'statsB.ProjectsView.dueInDays3:1',
    '25h elapsed tomorrow must read "due in 1", not ceil to 2')

  // 4 calendar days out (class 'ok') — plural text channel
  const in4 = dayStartNY(Date.UTC(2026, 10, 5, 12))
  assert.equal(deadlineText.call(ctx, in4), 'statsB.ProjectsView.dueInDays:4')
  // due today
  assert.equal(deadlineText.call(ctx, base), 'statsB.ProjectView.dueToday')
  // overdue: calendar day in the past
  const late = dayStartNY(Date.UTC(2026, 9, 30, 12))
  assert.equal(deadlineText.call(ctx, late), 'statsB.ProjectsView.overdue')
})

test('deadlineText and deadlineClass agree on the overdue/soon/ok boundary set', () => {
  const deadlineText = makeDeadlineText()
  const classBody = extractBlock('deadlineClass (ts)')
  const deadlineClass = new Function('dueStateOf', 'return function deadlineClass (ts) {' + classBody + '}')(
    (ts, today0) => {
      const days = dayjsNY(dayStartNY(ts)).diff(dayjsNY(dayStartNY(today0)), 'day')
      if (days < 0) return 'overdue'
      if (days <= 3) return 'soon'
      return 'ok'
    })
  const base = dayStartNY(Date.UTC(2026, 10, 1, 12))
  const cases = [
    [dayStartNY(Date.UTC(2026, 9, 30, 12)), 'statsB.ProjectsView.overdue'],
    [dayStartNY(Date.UTC(2026, 10, 2, 12)), 'statsB.ProjectsView.dueInDays3:1'],
    [dayStartNY(Date.UTC(2026, 10, 4, 12)), 'statsB.ProjectsView.dueInDays3:3'],
    [dayStartNY(Date.UTC(2026, 10, 5, 12)), 'statsB.ProjectsView.dueInDays:4']
  ]
  const ctx = { $t: t, $store: { state: { todo: { todayTimestamp: base } } } }
  for (const [ts, text] of cases) {
    assert.equal(deadlineText.call(ctx, ts), text)
    const cls = deadlineClass.call(ctx, ts, base)
    // text overdue <=> class overdue; text within 3 days <=> class soon; else ok
    if (text === 'statsB.ProjectsView.overdue') assert.equal(cls, 'proj-card__dl--over')
    else if (text.endsWith(':3') || text.endsWith(':1')) assert.equal(cls, 'proj-card__dl--soon')
    else assert.equal(cls, '', 'text/class channels agree at ' + ts)
  }
})
