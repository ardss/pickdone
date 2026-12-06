/** W90 F3 (P3) regression: reconcileDecision's void arm fired on ANY future stamp
 *  (`now < row.startedAt`), but the ingress door (sessionRowFromTransition) deliberately
 *  accepts stamps up to +STAMP_CLAMP_MS — a live focus reported through the accepted window
 *  could be voided at boot with no ledger row, violating the module invariant ("always
 *  recorded or explicitly given up"). The void arm must only fire BEYOND the clamp window;
 *  an in-window future stamp falls through to the age checks and reads 'pending' (the
 *  renderer's own hydration resumes it — never booked with a bogus duration). The far-past
 *  'book' doctrine (m1) is asserted untouched.
 *
 *  Run: node --test tests/unit/main/tomato-session-future-stamp-window.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const { sessionRowFromTransition, reconcileDecision } = require_('../../../src/main/tomato-session.js')
const { STAMP_CLAMP_MS } = require_('../../../src/main/stamp-clamp.js')

test('in-window future stamp is accepted by the ingress door and NOT voided at reconcile', () => {
  const T0 = 1_700_000_000_000
  const startedAt = T0 + Math.floor(STAMP_CLAMP_MS / 2) // +5min: inside the accepted window
  const payload = { transition: 'start', status: 'startTomatoTime', startedAt, tomatoTime: 25, restTime: 5 }
  assert.ok(sessionRowFromTransition(payload), 'invariant: the ingress door accepts this stamp')
  const row = sessionRowFromTransition(payload)
  const d = reconcileDecision(row, T0)
  assert.equal(d.action, 'pending', 'red before the fix: an in-window future stamp must resume (pending), not void without a ledger row')
})

test('far-future stamp (beyond STAMP_CLAMP_MS) still voids', () => {
  const T0 = 1_700_000_000_000
  const row = { status: 'startTomatoTime', startedAt: T0 + STAMP_CLAMP_MS + 60_000, tomatoTime: 25, restTime: 5 }
  assert.equal(reconcileDecision(row, T0).action, 'void', 'unrecoverable skew past the shared window still voids')
  const rest = { status: 'startRestTime', startedAt: T0 + STAMP_CLAMP_MS + 60_000, tomatoTime: 25, restTime: 5 }
  assert.equal(reconcileDecision(rest, T0).action, 'void')
})

test('in-window future-stamped REST row keeps the rest-is-disposable contract (void)', () => {
  const T0 = 1_700_000_000_000
  const rest = { status: 'startRestTime', startedAt: T0 + Math.floor(STAMP_CLAMP_MS / 2), tomatoTime: 25, restTime: 5 }
  assert.equal(reconcileDecision(rest, T0).action, 'void', 'rest is never a ledger asset, regardless of stamp skew')
})

test('m1 parity: a far-past expired focus row still books (doctrine untouched)', () => {
  const T0 = 1_700_000_000_000
  const row = { status: 'startTomatoTime', startedAt: T0 - 2 * 60 * 60_000, tomatoTime: 25, restTime: 5 }
  const d = reconcileDecision(row, T0)
  assert.equal(d.action, 'book', 'far-past startedAt MUST still book (m1 doctrine)')
  assert.equal(d.focusDuration, 25, 'duration clamps to the phase budget, not the wall clock')
  assert.equal(d.startedAt, row.startedAt)
})

test('normal live and expired past rows keep the existing decision table', () => {
  const T0 = 1_700_000_000_000
  const row = { status: 'startTomatoTime', startedAt: T0, tomatoTime: 25, restTime: 5 }
  assert.equal(reconcileDecision(row, T0 + 60_000).action, 'pending')
  assert.equal(reconcileDecision(row, T0 + 26 * 60_000).action, 'book')
  assert.equal(reconcileDecision(null, T0).action, 'none')
})
