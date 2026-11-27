/** W89 F3 fix 2 (P2): sessionRowFromTransition had only a FUTURE clamp on startedAt — a forged
 *  `startedAt: 1` booked a durable row whose reconcileDecision at next boot computed a
 *  full-budget phantom abandon (now - 1 exceeds any phase limit). Symmetric clamp: startedAt
 *  older than Date.now() - STAMP_CLAMP_MS is rejected like the future side.
 *  Run: node --test tests/unit/main/tomato-session-startedat-past-clamp.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
const { sessionRowFromTransition, reconcileDecision } = require('../../src/main/tomato-session.js')
const { STAMP_CLAMP_MS } = require('../../src/main/stamp-clamp.js')

test('W89 F3: a forged ancient startedAt (startedAt:1) is rejected, not stored', () => {
  const row = sessionRowFromTransition({ transition: 'start', startedAt: 1, status: 'startTomatoTime', tomatoTime: 25 })
  assert.equal(row, null, 'red pre-fix: startedAt=1 passed the future clamp and stored a phantom full-budget abandon')
})

test('W89 F3: startedAt just past the skew window is rejected symmetrically', () => {
  const old = Date.now() - STAMP_CLAMP_MS - 1000
  assert.equal(sessionRowFromTransition({ transition: 'start', startedAt: old, status: 'startTomatoTime' }), null)
})

test('W89 F3: startedAt inside the skew window on BOTH sides still stores the row', () => {
  const now = Date.now()
  const fresh = sessionRowFromTransition({ transition: 'start', startedAt: now, status: 'startTomatoTime', attachTaskId: 't1' })
  assert.ok(fresh, 'a current startedAt is accepted')
  assert.equal(fresh.startedAt, now)
  const skewFuture = sessionRowFromTransition({ transition: 'start', startedAt: now + STAMP_CLAMP_MS - 1000, status: 'startTomatoTime' })
  assert.ok(skewFuture, 'the legal future-skew window still passes')
})

test('W89 F3: end-to-end — the rejected payload can no longer produce a boot abandon booking', () => {
  // The attack chain: forged row stored → reconcileDecision books a full-budget abandon.
  // With the clamp the row never lands; and a row crafted out-of-band with startedAt in the
  // future past the window is still voided (W26, unchanged).
  const forged = sessionRowFromTransition({ transition: 'start', startedAt: 1, status: 'startTomatoTime', tomatoTime: 600 })
  assert.equal(forged, null)
  const decision = reconcileDecision({ status: 'startTomatoTime', startedAt: 1, tomatoTime: 600 }, Date.now())
  assert.equal(decision.action, 'book', 'sanity: an out-of-band startedAt=1 row WOULD book a phantom abandon — which is why the write-side clamp exists')
})
