/**
 * ProjectView deadline/milestone fixes:
 *  - setDeadline's $prompt inputPattern was the literal backslash+S regex (/\\S/), which
 *    rejected every non-empty date text at the Element Plus pattern stage — the
 *    inputValidator (real date parsing) never ran and deadline setting was unusable.
 *  - countdownOf divided raw milliseconds by 86400000 and ceil'd, so a DST 25h day
 *    (fall-back) reported "2 days left" for a milestone due tomorrow. It now uses the
 *    same dayStart calendar-day diff as daysLeft.
 * Run: node --test tests/unit/renderer/project-deadline-prompt-and-countdown.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const src = fs.readFileSync(path.join(ROOT, 'renderer/js/views/ProjectView.vue'), 'utf8')

/** Extract a `{ ... }` method body from SFC source by balanced-brace scan. */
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

test('setDeadline inputPattern accepts non-blank input (regex, not literal backslash-S)', () => {
  // Extract the shipped regex literal and exercise it the way Element Plus does.
  const key = 'inputPattern: /'
  const start = src.indexOf(key, src.indexOf('async setDeadline'))
  assert.ok(start > -1, 'inputPattern literal found in setDeadline')
  const close = src.indexOf('/', start + key.length)
  const patternText = src.slice(start + key.length, close)
  const pattern = new RegExp(patternText)
  // the rename dialog's pattern (known good) as the behavioral baseline
  assert.notEqual(patternText, String.fromCharCode(92) + String.fromCharCode(92) + 'S',
    'pattern must not be the literal backslash+S body')
  assert.equal(pattern.test('2026-01-02'), true, 'a date string passes the pattern stage')
  assert.equal(pattern.test(' 7 '), true, 'non-blank passes the pattern stage')
  assert.equal(pattern.test('   '), false, 'blank input is still rejected')
  assert.equal(pattern.test(''), false, 'empty input is still rejected')
})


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

test('countdownOf counts calendar days across a DST 25h day (fall-back)', () => {
  const body = extractBlock('countdownOf (m, state)')
  const countdownOf = new Function(
    'dayjs', 'dayStart',
    'return function countdownOf (m, state) {' + body + '}')(dayjsNY, dayStartNY)

  const t = (k, p) => (p && p.n !== undefined) ? k + ':' + p.n : k
  // Nov 1 2026 is the 25h fall-back day: midnight anchors are 25 elapsed hours apart,
  // yet exactly 1 calendar day.
  const today = dayStartNY(Date.UTC(2026, 10, 1, 12))
  const tomorrow = dayStartNY(Date.UTC(2026, 10, 2, 12))
  assert.equal((tomorrow - today) / 3600e3, 25, 'synthetic calendar must reproduce the 25h fall-back day')

  const dueToday = countdownOf.call({ $t: t, todayTs: today }, { date: today }, 'open')
  assert.equal(dueToday.text, 'statsB.ProjectView.dueToday')
  assert.equal(dueToday.tone, 'warn')
  const tomorrowRow = countdownOf.call({ $t: t, todayTs: today }, { date: tomorrow }, 'open')
  assert.equal(tomorrowRow.text, 'statsB.ProjectView.dueTomorrow',
    'a 25h-elapsed "tomorrow" milestone must read dueTomorrow (days=1), not ceil to 2 days left')
  const in3 = countdownOf.call({ $t: t, todayTs: today }, { date: dayStartNY(Date.UTC(2026, 10, 4, 12)) }, 'open')
  assert.equal(in3.text, 'statsB.ProjectView.daysLeftN:3')
  assert.equal(in3.tone, 'ok')
  const late = countdownOf.call({ $t: t, todayTs: today }, { date: dayStartNY(Date.UTC(2026, 9, 30, 12)) }, 'open')
  assert.equal(late.text, 'statsB.ProjectView.overdueN:2')
  assert.equal(late.tone, 'danger')
  const done = countdownOf.call({ $t: t, todayTs: today }, { date: today }, 'done')
  assert.equal(done.tone, 'done')
})

test('setDeadline ships the same regex body as the rename prompt (single caliber)', () => {
  const renamePattern = src.slice(src.indexOf('inputPattern: /', src.indexOf('renameProject')))
  const deadlinePattern = src.slice(src.indexOf('inputPattern: /', src.indexOf('setDeadline')))
  const grab = (s) => s.slice(s.indexOf('/') + 1, s.indexOf('/', s.indexOf('/') + 1))
  assert.equal(grab(deadlinePattern), grab(renamePattern), 'deadline pattern body equals rename pattern body')
})
