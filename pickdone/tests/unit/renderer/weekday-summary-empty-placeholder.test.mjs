/* Statistics "most focused day" summary on zero data.
 *
 * Rules:
 *  1. buildWeekdayModel: with every day at 0 focus minutes the summary renders the dedicated
 *     i18n placeholder (statsA.StatisticsView.weekdaySummaryEmpty) — no day is named.
 *  2. A real maximum still resolves to its weekday through the existing key; ties keep the
 *     first-max behavior, only when focus actually exists.
 *  3. The placeholder key exists in BOTH locale packs (en/zh parity); no hardcoded copy.
 *
 * Pure-model tests plus a locale-pack read.
 * Run: node --test tests/unit/renderer/weekday-summary-empty-placeholder.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
globalThis.window = globalThis.window || { location: { hash: '' } }

const { buildWeekdayModel } = await import('../../../renderer/js/views/statistics/chartModels.js')

// translator stub: returns the KEY (plus the {d} interpolation marker) so assertions pin which
// i18n key the summary used — that is the user-visible string branch
const t = (key, params) => key + (params && params.d != null ? `[{d}=${params.d}]` : '')

const zeroModel = () => ({
  doneByWeekday: [0, 0, 0, 0, 0, 0, 0],
  focusByWeekday: [0, 0, 0, 0, 0, 0, 0]
})

test('all-zero focus week does NOT claim Monday (or any day) as most-focused', () => {
  const m = buildWeekdayModel(zeroModel(), t)
  assert.ok(!m.summary.includes('statsA.StatisticsView.weekdaySummary['),
    'zero-data summary must not go through the named-day weekdaySummary branch')
  assert.equal(m.summary, 'statsA.StatisticsView.weekdaySummaryEmpty',
    'zero-data week renders the neutral empty-data placeholder')
})

test('a real maximum still names its weekday (Wednesday)', () => {
  const m = buildWeekdayModel({
    doneByWeekday: [1, 0, 2, 0, 0, 0, 0],
    focusByWeekday: [10, 0, 45, 5, 0, 0, 0]
  }, t)
  assert.equal(m.summary, 'statsA.StatisticsView.weekdaySummary[{d}=statsA.StatisticsView.wd3]',
    'non-zero max resolves through weekdaySummary with the wd3 (Wednesday) label')
})

test('ties keep first-max behavior but only when focus actually exists', () => {
  const m = buildWeekdayModel({
    doneByWeekday: [0, 0, 0, 0, 0, 0, 0],
    focusByWeekday: [0, 30, 0, 30, 0, 0, 0]
  }, t)
  assert.equal(m.summary, 'statsA.StatisticsView.weekdaySummary[{d}=statsA.StatisticsView.wd2]',
    'tie between real values resolves to the first of them (Tuesday), unchanged semantics')
})

test('weekdaySummaryEmpty key exists in BOTH locale packs (i18n parity)', () => {
  for (const f of ['en-US-A.js', 'zh-CN-A.js']) {
    const src = fs.readFileSync(path.join(ROOT, 'renderer/js/i18n/locales', f), 'utf8')
    assert.ok(src.includes('weekdaySummaryEmpty:'), `${f} is missing the weekdaySummaryEmpty key`)
  }
})
