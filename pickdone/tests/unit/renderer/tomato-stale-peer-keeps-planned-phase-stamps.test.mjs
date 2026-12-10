/**
 * tomato syncFromStorage stale-peer branch: the PHASE_KEYS exclusion includes the running
 * phase's planned-duration stamps (_plannedFocusMin / _plannedRestMin) and the pending rest row
 * id (_pendingRestRowId), so a throttled peer blob never overwrites them (the void-expiry check
 * relies on the planned minutes). A fresh peer still carries the planned stamps forward.
 *
 * Run: node --test tests/unit/renderer/tomato-stale-peer-keeps-planned-phase-stamps.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'

const tomato = (await import('../../../renderer/js/store/tomato.js')).default
const LS_KEY = 'tomatoState'

test('stale peer blob must not overwrite planned-duration stamps or pending rest row id', () => {
  const now = Date.now()
  const s = {
    status: 'startRestTime', startedAt: now - 1000, remainSec: 300, phaseTs: now - 500,
    tomatoTime: 25, restTime: 5, todayTomatoCount: 1,
    tomatoRecordList: [{ tomatoId: 'tmt_f_1' }],
    _plannedFocusMin: 25, _plannedRestMin: 5, _pendingRestRowId: 'row_42'
  }
  // throttled peer: stale phase whose blob carries different planned stamps
  globalThis.localStorage.setItem(LS_KEY, JSON.stringify({
    status: 'startTomatoTime', startedAt: now - 26 * 60000, tomatoTime: 30, restTime: 5, remainSec: 0,
    phaseTs: now - 30 * 60000, _plannedFocusMin: 30, _plannedRestMin: 10, _pendingRestRowId: 'row_stale'
  }))
  globalThis.localStorage.setItem('tomatoSyncPing', 'ping-w87-a')
  tomato.mutations.syncFromStorage(s)
  assert.equal(s.status, 'startRestTime', 'phase not rolled back (pre-existing guard)')
  assert.equal(s._plannedFocusMin, 25, 'running phase planned focus stamp survives the stale peer')
  assert.equal(s._plannedRestMin, 5, 'running phase planned rest stamp survives the stale peer')
  assert.equal(s._pendingRestRowId, 'row_42', 'pending rest row id survives the stale peer')
})

test('fresh peer still carries the planned stamps forward (no over-exclusion)', () => {
  const now = Date.now()
  const s = {
    status: 'default', startedAt: 0, remainSec: 1500, phaseTs: now - 60 * 60000,
    tomatoTime: 25, restTime: 5, todayTomatoCount: 0,
    tomatoRecordList: [], _plannedFocusMin: 25, _plannedRestMin: 5, _pendingRestRowId: 'row_local'
  }
  globalThis.localStorage.setItem(LS_KEY, JSON.stringify({
    status: 'startTomatoTime', startedAt: now - 5000, tomatoTime: 25, restTime: 5, remainSec: 1500,
    phaseTs: now - 4000, _plannedFocusMin: 45, _plannedRestMin: 9, _pendingRestRowId: 'row_peer'
  }))
  globalThis.localStorage.setItem('tomatoSyncPing', 'ping-w87-b')
  tomato.mutations.syncFromStorage(s)
  assert.equal(s.status, 'startTomatoTime', 'fresh peer phase applied')
  assert.equal(s._plannedFocusMin, 45, 'fresh peer planned focus stamp applied')
  assert.equal(s._plannedRestMin, 9, 'fresh peer planned rest stamp applied')
  assert.equal(s._pendingRestRowId, 'row_peer', 'fresh peer pending rest row id applied')
})
