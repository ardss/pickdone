/**
 * Pins CSV formula-injection neutralization for the statistics export (OWASP CSV Injection):
 * cells starting with = + - @ tab CR are neutralized by the pure helper in views/statistics/csv.js.
 * - Dangerous formula prefixes get a leading quote with the original content preserved.
 * - Benign text and numbers pass through untouched (only a LEADING - or = is dangerous).
 * - csvField still quotes and doubles embedded quotes.
 * - StatisticsView exports through csvField (no raw inline quoting left); assembleCsv neutralizes a
 *   hostile row.
 * customRange.js pulls the renderer i18n module transitively; under plain node a bare `window` makes
 * the i18n guard degrade to a lookup stub.
 * Run: node --test tests/unit/components/stats-csv-formula-injection-guard.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const { neutralizeCsvCell, csvField } = await import('../../../renderer/js/views/statistics/csv.js')
// customRange.js pulls the renderer i18n module transitively; under plain node the i18n
// environment guard degrades to a lookup stub as long as a bare `window` exists.
globalThis.window = globalThis.window || globalThis
const { assembleCsv } = await import('../../../renderer/js/views/statistics/customRange.js')

test('csv: dangerous formula prefixes are neutralized with a leading quote', () => {
  for (const dangerous of ['=SUM(A1:A2)', '+1+cmd', '-2+3', '@SUM(1)', '\tcmd', '\rfix']) {
    const out = neutralizeCsvCell(dangerous)
    assert.ok(out.startsWith("'"), `${JSON.stringify(dangerous)} must be neutralized`)
    assert.ok(out.includes(dangerous.trim()), 'original content preserved after the guard quote')
  }
})

test('csv: benign text and numbers pass through untouched', () => {
  assert.equal(neutralizeCsvCell('buy milk'), 'buy milk')
  assert.equal(neutralizeCsvCell('2026-09-15 done 3 items'), '2026-09-15 done 3 items') // only LEADING -/= is dangerous
  assert.equal(neutralizeCsvCell(42), '42')
  assert.equal(neutralizeCsvCell(''), '')
  assert.equal(neutralizeCsvCell(null), '')
  assert.equal(neutralizeCsvCell(undefined), '')
})

test('csv: csvField still quotes and doubles embedded quotes', () => {
  assert.equal(csvField('he said "hi"'), '"he said ""hi"""')
  assert.equal(csvField('=cmd|\' /C calc!\'A1'), '"\'=cmd|\' /C calc!\'A1"')
  assert.equal(csvField('=1+1'), '"\'=1+1"')
})

test('csv: StatisticsView export path uses csvField (no raw inline quoting left)', () => {
  const view = readFileSync(path.join(ROOT, 'renderer/js/views/StatisticsView.vue'), 'utf8')
  assert.match(view, /import \{ csvField \} from '\.\/statistics\/csv\.js'/)
  assert.match(view, /exportReviewCsv\(this, buildExportRows, csvField/)
  assert.ok(!view.includes("r.map(c => '\"' + String(c == null ? '' : c)"), 'old unguarded inline quoting must be gone')
})

test('csv: assembleCsv neutralizes a hostile row through csvField (real behavior)', () => {
  // [de-regex] the row assembly is an EXPORTED pure helper (statistics/customRange.js) —
  // call it instead of pinning its source text. A hostile row must come out BOM-prefixed
  // with every dangerous cell neutralized and quoted.
  const hostile = [['task', '=cmd|\' /C calc!A1', '+2+2', '@SUM(1)', 'benign -1']]
  const csv = assembleCsv(hostile, csvField)
  assert.ok(csv.startsWith('﻿'), 'output must carry the Excel BOM prefix')
  const lines = csv.replace(/^\uFEFF/, '').split('\n')
  assert.equal(lines.length, 1, 'one row -> one CSV line')
  const cells = lines[0].split(',')
  assert.equal(cells[0], '"task"')
  assert.ok(cells.slice(1, 4).every(c => c.startsWith('"\'')), 'every formula-prefix cell must be quoted behind the guard quote')
  assert.equal(cells[4], '"benign -1"', 'plain cell still gets standard quoting')
})
