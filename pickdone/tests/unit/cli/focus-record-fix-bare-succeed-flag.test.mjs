/**
 * Regression (W95 maintenance wave) — `tomato record fix --succeed` with a BARE flag used to
 * parse succeed=true and SKIP the whole B11 validation branch in cli/lib-focus.cjs
 * recordFix, exiting 0 with "✓ record fixed" while patching NOTHING. Mirror the bare-flag
 * fail-loud convention (lib-views.cjs): a bare flag is a missing value → USAGE error, the
 * record stays untouched; explicit succeed values keep working.
 * Run: node --test tests/unit/cli/focus-record-fix-bare-succeed-flag.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import { isolatedTmpDir } from '../../lib/tmp-dir.mjs'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-cli-focus-bare-succeed-')
const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
const lib = require_('../../../cli/lib.js')

db.init(process.env.TODO_DB_DIR)

test('a bare --succeed (parsed true) is a USAGE error and patches NOTHING', () => {
  const rec = lib.backfillRecord({ content: 'bareSucceed甲', date: '2026-12-01', at: '09:00', minutes: 25 })
  const before = lib.resolveRecord(rec.tomatoId)
  assert.throws(
    () => lib.recordFix(rec.tomatoId, { succeed: true }),
    e => e.code === 'USAGE' && /--succeed needs a value/.test(e.message),
  )
  const after = lib.resolveRecord(rec.tomatoId)
  assert.equal(after.succeed, before.succeed, 'the bare flag must not flip the record')
})

test('explicit --succeed values keep working (true flips, false keeps abandoned)', () => {
  const rec = lib.backfillRecord({ content: 'bareSucceed乙', date: '2026-12-01', at: '10:00', minutes: 25 })
  lib.recordFix(rec.tomatoId, { succeed: 'true' })
  assert.equal(lib.resolveRecord(rec.tomatoId).succeed, true)
  lib.recordFix(rec.tomatoId, { succeed: 'no' })
  assert.equal(lib.resolveRecord(rec.tomatoId).succeed, false)
})

test('garbage --succeed values stay USAGE errors (B11 contract intact)', () => {
  const rec = lib.backfillRecord({ content: 'bareSucceed丙', date: '2026-12-01', at: '11:00', minutes: 25 })
  assert.throws(() => lib.recordFix(rec.tomatoId, { succeed: 'maybe' }), e => e.code === 'USAGE')
})
