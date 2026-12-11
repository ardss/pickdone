/**
 * `record fix --rest 0` is accepted and stores restDuration 0 (0 is a legal stored value);
 * non-numeric and negative values are still USAGE errors.
 * Isolated temp DB via TODO_DB_DIR; never touches real data.
 * Run: node --test tests/integration/cli/focus-record-fix-zero-rest.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import { isolatedTmpDir } from '../../support/tmp-dir.mjs'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-cli-focus-rest-')
const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
const lib = require_('../../../cli/lib.js')

db.init(process.env.TODO_DB_DIR)

test('record fix accepts an explicit --rest 0 and stores restDuration 0', () => {
  const rec = lib.backfillRecord({ content: 'W84rest甲', date: '2026-11-24', at: '09:00', minutes: 25 })
  lib.recordFix(rec.tomatoId, { rest: 0 })
  assert.equal(lib.resolveRecord(rec.tomatoId).restDuration, 0)
})

test('record fix --rest still rejects non-numeric and negative values', () => {
  const rec = lib.backfillRecord({ content: 'W84rest乙', date: '2026-11-24', at: '14:00', minutes: 25 })
  assert.throws(() => lib.recordFix(rec.tomatoId, { rest: 'abc' }), e => e.code === 'USAGE')
  assert.throws(() => lib.recordFix(rec.tomatoId, { rest: '-1' }), e => e.code === 'USAGE')
  lib.recordFix(rec.tomatoId, { rest: 5 })
  assert.equal(lib.resolveRecord(rec.tomatoId).restDuration, 5)
})
