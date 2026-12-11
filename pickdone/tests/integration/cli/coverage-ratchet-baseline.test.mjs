import { test, afterAll } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
// The gate reads its baseline path from the environment once, at load: point it at a scratch file
// before the first require so the committed floor can never be touched by a test.
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'pickdone-cov-ratchet-'))
process.env.PICKDONE_COV_RATCHET_BASELINE_FILE = path.join(scratch, 'baseline.json')
const gate = createRequire(import.meta.url)(path.join(ROOT, 'cli', 'check-coverage-ratchet.cjs'))

afterAll(() => {
  fs.rmSync(scratch, { recursive: true, force: true })
  delete process.env.PICKDONE_COV_RATCHET_BASELINE_FILE
})

const summary = pct => Object.fromEntries(['lines', 'branches', 'functions'].map(k => [k, { pct: pct[k] ?? 0, covered: 1, total: 2 }]))

test('a stored reading is floored to whole percent and read back for this platform only', () => {
  gate.writeBaseline({ lines: 79.16, branches: 83.67, functions: 75.51 })
  assert.deepEqual(gate.loadBaseline(), { lines: 79, branches: 83, functions: 75 })
  const doc = JSON.parse(fs.readFileSync(gate.BASELINE_FILE, 'utf8'))
  assert.deepEqual(Object.keys(doc.baselines), [gate.PLATFORM], 'no reading is invented for another platform')
  assert.match(fs.readFileSync(gate.BASELINE_FILE, 'utf8'), /\n$/, 'the file ends with a newline')
})

test('raising one metric keeps the others: the floor moves per metric, never as a block', () => {
  gate.writeBaseline({ lines: 76.4, branches: 83.9, functions: 73.58 })
  assert.deepEqual(gate.loadBaseline(), { lines: 76, branches: 83, functions: 73 })
})

test('a missing floor file reads as zero, which the gate reports as "no baseline" instead of comparing', () => {
  fs.rmSync(gate.BASELINE_FILE)
  assert.deepEqual(gate.loadBaseline(), { lines: 0, branches: 0, functions: 0 })
})

test('a corrupted floor file is an error and is never rebuilt', () => {
  fs.writeFileSync(gate.BASELINE_FILE, '{"baselines": {')
  assert.throws(() => gate.loadBaseline(), /corrupted/)
  assert.throws(() => gate.writeBaseline({ lines: 90, branches: 90, functions: 90 }), /corrupted/)
  assert.equal(fs.readFileSync(gate.BASELINE_FILE, 'utf8'), '{"baselines": {', 'the damaged file is left exactly as it was')
  fs.writeFileSync(gate.BASELINE_FILE, JSON.stringify({ baselines: [] }))
  assert.throws(() => gate.loadBaseline(), /unexpected shape/)
})

test('a summary counts as a reading only when all three metrics are numbers', () => {
  assert.deepEqual(gate.measuredTotals(summary({ lines: 64.21, branches: 84.47, functions: 77.29 })), { lines: 64.21, branches: 84.47, functions: 77.29 })
  assert.equal(gate.measuredTotals(null), null)
  assert.equal(gate.measuredTotals({}), null)
  assert.equal(gate.measuredTotals({ lines: { pct: 64.21 } }), null, 'a metric missing from the summary is not a zero')
  assert.equal(gate.measuredTotals({ ...summary({}), branches: { pct: 'Unknown' } }), null, 'an unmeasured category is not compared')
  assert.equal(gate.measuredTotals({ ...summary({}), functions: { pct: null } }), null)
})
