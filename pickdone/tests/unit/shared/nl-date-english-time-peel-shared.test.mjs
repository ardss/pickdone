/**
 * Pins that the shared English-time peel (peelEnglishTime in shared/nl-date-core.mjs) is the single
 * source and that BOTH consumers are wired to it.
 * 1. Shared peel contract: {h, min, hasTime, text}; digit boundaries so an illegal numeric run cannot
 *    re-anchor to a bogus clock time; a time-context keyword window so a bare H:MM measurement stays
 *    unconsumed while CJK date words keep legit phrasing working; an illegal 12h hour yields
 *    hasTime:false with the text untouched.
 * 2. CLI: cli/nl-date.cjs peels English time before the Chinese core, so "明天 3pm" parses to tomorrow
 *    15:00; pure Chinese input and the empty-input null contract are unchanged.
 * 3. Renderer: renderer/js/utils/nlDate.js imports the shared peel (no local copy) and the mixed
 *    CJK+English dispatch keeps the conservative pins.
 * Isolation: imports tests/support/shims.mjs for the window / document shims the renderer-side import needs.
 * Run: node --test tests/unit/shared/nl-date-english-time-peel-shared.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import '../../support/shims.mjs' // window/document shims for the renderer-side import
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require_ = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const importMod = p => import(pathToFileURL(path.join(ROOT, p)).href)

const core = await import(pathToFileURL(path.join(ROOT, 'shared/nl-date-core.mjs')).href)
const { peelEnglishTime } = core
const cliNlDate = require_(path.join(ROOT, 'cli/nl-date.cjs'))
const dayjs = require_('dayjs')
try { dayjs.extend(require_(path.join(ROOT, 'assets/vendor-lib/dayjs-plugin-isoWeek.js'))) } catch { /* same degrade as the CLI shell */ }

const base = dayjs('2026-11-27T16:00:00') // Friday

/* ---------- [1] shared peel contract ---------- */

test('peelEnglishTime: 12h am/pm phrases peel with hour mapping and the phrase removed', () => {
  const r = peelEnglishTime('明天 3pm 买菜')
  assert.deepEqual({ h: r.h, min: r.min, hasTime: r.hasTime }, { h: 15, min: 0, hasTime: true })
  assert.equal(r.text, '明天  买菜')
  const am = peelEnglishTime('3:30am')
  assert.deepEqual({ h: am.h, min: am.min, hasTime: am.hasTime }, { h: 3, min: 30, hasTime: true })
})

test('peelEnglishTime: 24h H:MM with a date word or time-context keyword is consumed', () => {
  const withCjkDate = peelEnglishTime('周五 15:00 吃饭')
  assert.equal(withCjkDate.hasTime, true)
  assert.deepEqual({ h: withCjkDate.h, min: withCjkDate.min }, { h: 15, min: 0 })
  const withEnCtx = peelEnglishTime('meet tomorrow at 9:45')
  assert.equal(withEnCtx.hasTime, true)
  assert.deepEqual({ h: withEnCtx.h, min: withEnCtx.min }, { h: 9, min: 45 })
})

test('peelEnglishTime: a bare H:MM measurement without context stays unconsumed', () => {
  const r = peelEnglishTime('比赛回放 ended 2:45')
  assert.equal(r.hasTime, false, 'a bare H:MM with no time-context keyword is not a reminder time')
  assert.equal(r.text, '比赛回放 ended 2:45', 'the token stays in the text')
})

test('peelEnglishTime: an illegal numeric run cannot re-anchor to a bogus clock time', () => {
  const r = peelEnglishTime('明天 25:00 meet')
  assert.equal(r.hasTime, false, '25:00 must not re-anchor to 5:00')
  assert.equal(r.text, '明天 25:00 meet', 'the illegal token stays verbatim')
})

test('peelEnglishTime: an illegal 12h hour yields hasTime:false with text untouched', () => {
  const r = peelEnglishTime('明天 45pm 买菜')
  assert.equal(r.hasTime, false)
  assert.equal(r.text, '明天 45pm 买菜', 'reject returns the input unchanged')
})

/* ---------- [2] CLI consumes English time before the Chinese core ---------- */

test('CLI parseNaturalDate: "明天 3pm" lands tomorrow 15:00 with the token stripped', () => {
  const r = cliNlDate.parseNaturalDate('明天 3pm 交周报', base)
  assert.ok(r.date, 'a date is produced (used to be a bare Chinese parse with 3pm stranded)')
  assert.equal(r.date.format('YYYY-MM-DD HH:mm'), '2026-11-28 15:00')
  assert.equal(r.restText, '交周报')
  assert.ok(r.label.includes('15:00'))
})

test('CLI parseNaturalDate: CJK date + bare H:MM composes via the shared peel', () => {
  const r = cliNlDate.parseNaturalDate('周五 15:00 交房租', base)
  assert.ok(r.date, 'a date is produced')
  assert.equal(r.date.format('YYYY-MM-DD HH:mm'), '2026-11-27 15:00')
  assert.equal(r.restText, '交房租')
})

test('CLI parseNaturalDate: pure Chinese input unchanged by the peel shell', () => {
  const r = cliNlDate.parseNaturalDate('明天下午3点', base)
  assert.equal(r.date.format('YYYY-MM-DD HH:mm'), '2026-11-28 15:00')
})

test('CLI parseNaturalDate: empty input returns the null contract', () => {
  const r = cliNlDate.parseNaturalDate('', base)
  assert.deepEqual({ date: r.date, label: r.label, restText: r.restText }, { date: null, label: '', restText: '' })
})

/* ---------- [3] renderer uses the shared peel (local copy gone) ---------- */

test('renderer mixed CJK+English dispatch keeps the conservative pins via the shared peel', async () => {
  const { parseNaturalDate } = await importMod('renderer/js/utils/nlDate.js')
  const illegal = parseNaturalDate('明天 25:00 meet', base)
  assert.ok(illegal.date, 'the CJK date word still parses')
  assert.equal(illegal.date.hour(), 0, 'no bogus 05:00 booked from an illegal 25:00')
  assert.ok(illegal.restText.includes('25:00'), 'the illegal token stays visible')
  const legit = parseNaturalDate('周五 15:00 吃饭', base)
  assert.equal(legit.date.format('YYYY-MM-DD HH:mm'), '2026-11-27 15:00')
  assert.equal(legit.restText, '吃饭')
})
