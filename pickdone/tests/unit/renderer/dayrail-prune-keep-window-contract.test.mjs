/**
 * DayRail plan prune keep-window contract: [-7d, +366d].
 *
 * The call-site contract (DayRail.prune) keeps plan buckets from the past week through the ~1-year
 * reachable future horizon. collectPruneKeepKeys must produce exactly that set; this test pins the
 * authoritative window so comment and behavior can never drift apart.
 * Run: node --test tests/unit/renderer/dayrail-prune-keep-window-contract.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
globalThis.window = { location: { hash: '' } }

const { localDayKey } = await import('../../../shared/date-key.mjs')
const { dayShift } = await import('../../../renderer/js/utils/todayBounds.js')
const { collectPruneKeepKeys } = await import('../../../renderer/js/components/day-rail/plans.js')

test('keep window is exactly [-7d, +366d] around today (374 keys)', () => {
  const now = new Date(2026, 10, 26, 15, 30).getTime()
  const keep = collectPruneKeepKeys(now, localDayKey, dayShift)
  assert.equal(keep.size, 374, '7 past + today + 366 future days')
  assert.ok(keep.has(localDayKey(dayShift(now, -7))), 'past edge: -7d kept')
  assert.ok(keep.has(localDayKey(dayShift(now, 0))), 'today kept')
  assert.ok(keep.has(localDayKey(dayShift(now, 366))), 'future edge: +366d kept')
  assert.ok(!keep.has(localDayKey(dayShift(now, -8))), '-8d pruned')
  assert.ok(!keep.has(localDayKey(dayShift(now, 367))), '+367d pruned')
})
