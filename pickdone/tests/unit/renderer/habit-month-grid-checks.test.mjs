/**
 * HabitView.monthChecks covers the FULL 42-cell grid range (including adjacent-month filler
 * cells), not just the current-month prefix: a check-in on a leading or trailing filler day shows
 * a dot, counts aggregate across habits on the same filler day, and check-in days outside the
 * 42-cell range are excluded (no unbounded map).
 * Run: node --test tests/unit/renderer/habit-month-grid-checks.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'module'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const require_ = createRequire(import.meta.url)
const dayjs = require_('dayjs')
const FMT_DATE = 'YYYY-MM-DD'

// Extract the shipped monthChecks computed from the SFC (compile, not re-type)
const src = fs.readFileSync(path.join(ROOT, 'renderer/js/views/HabitView.vue'), 'utf8')
const start = src.indexOf('monthChecks () {')
assert.ok(start > -1, 'monthChecks found in HabitView.vue')
const bodyStart = src.indexOf('{', start) + 1
const end = src.indexOf('\n    }', bodyStart)
assert.ok(end > bodyStart, 'monthChecks body closed')
const monthChecks = new Function('return { monthChecks () {' + src.slice(bodyStart, end) + '\n} }')().monthChecks

// Same grid builder as the component's calDays computed (42 cells, Monday-first)
function calDaysOf (monthAnchor) {
  const calMonth = dayjs(monthAnchor).startOf('month')
  const first = calMonth.startOf('month')
  const offset = (first.day() + 6) % 7
  const gridStart = first.subtract(offset, 'day')
  return Array.from({ length: 42 }, (_, i) => {
    const d = gridStart.add(i, 'day')
    return { key: d.format(FMT_DATE), inMonth: d.month() === calMonth.month() }
  })
}

function checksFor (habits, calDays) {
  return monthChecks.call({ habits, calDays })
}

test('a check-in on a LEADING filler day (previous month) shows a dot', () => {
  // 2026-11-01 is a Sunday → the Monday-first grid leads with 6 filler days from October
  const calDays = calDaysOf('2026-11-15')
  const filler = calDays.filter(d => !d.inMonth && d.key < '2026-11')[0]
  assert.ok(filler, 'grid exposes a leading filler day')
  const map = checksFor([{ records: { [filler.key]: 1 } }], calDays)
  assert.equal(map[filler.key], 1, 'filler day with a check-in must appear in monthChecks')
})

test('a check-in on a TRAILING filler day (next month) shows a dot', () => {
  const calDays = calDaysOf('2026-11-15')
  const filler = calDays.filter(d => !d.inMonth && d.key > '2026-11')[0]
  assert.ok(filler, 'grid exposes a trailing filler day')
  const map = checksFor([{ records: { [filler.key]: 1 } }], calDays)
  assert.equal(map[filler.key], 1)
})

test('check-in days outside the 42-cell range are excluded (no unbounded map)', () => {
  const calDays = calDaysOf('2026-11-15')
  const far = dayjs(calDays[0].key).subtract(40, 'day').format(FMT_DATE)
  const map = checksFor([{ records: { [far]: 1, [calDays[10].key]: 1 } }], calDays)
  assert.equal(map[far], undefined)
  assert.equal(map[calDays[10].key], 1)
})

test('counts aggregate across habits on the same filler day', () => {
  const calDays = calDaysOf('2026-11-15')
  const filler = calDays.filter(d => !d.inMonth)[0]
  const map = checksFor([
    { records: { [filler.key]: 1 } },
    { records: { [filler.key]: 1 } }
  ], calDays)
  assert.equal(map[filler.key], 2)
})
