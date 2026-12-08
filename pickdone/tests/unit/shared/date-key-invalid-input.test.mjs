/**
 * Pins the invalid-input guard of shared/date-key.mjs localDayKey.
 * - An invalid Date instance (NaN time) falls back to the same epoch-0 path as a non-Date invalid input
 *   ("1970-01-01"), never the garbage key "NaN-NaN-NaN".
 * - A non-numeric input falls back to the epoch-0 key.
 * - Valid Date and ms-timestamp keys are unchanged by the guard.
 * Run: node --test tests/unit/shared/date-key-invalid-input.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { localDayKey } from '../../../shared/date-key.mjs'

test('an invalid Date instance no longer yields the NaN-NaN-NaN key', () => {
  const bad = new Date('not-a-date')
  assert.equal(Number.isNaN(bad.getTime()), true, 'fixture is genuinely an invalid Date')
  assert.equal(localDayKey(bad), '1970-01-01', 'invalid Date falls back to the epoch-0 path')
})

test('a non-numeric input still falls back to the epoch-0 key (existing contract)', () => {
  assert.equal(localDayKey(undefined), '1970-01-01')
  assert.equal(localDayKey('garbage'), '1970-01-01')
})

test('valid Date and ms-timestamp keys are unchanged by the guard', () => {
  assert.equal(localDayKey(new Date(2026, 11, 5, 14, 30)), '2026-12-05')
  // epoch-0 itself reads 1970-01-01 in the local timezone (the guard's fallback target)
  assert.equal(localDayKey(new Date(0)), '1970-01-01')
})
