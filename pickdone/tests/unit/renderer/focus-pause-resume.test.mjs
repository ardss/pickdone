import '../../setup.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  remainingSecOfState,
  pauseFocusPatch,
  resumeFocusPatch
} from '../../../renderer/js/store/tomato-pure.js'

test('pauseFocusPatch freezes remaining seconds and resumeFocusPatch shifts startedAt seamlessly', () => {
  const t0 = 1700000000000
  const running = {
    status: 'startTomatoTime',
    startedAt: t0,
    tomatoTime: 25,
    restTime: 5,
    paused: false,
    pausedRemainSec: 0
  }
  // 10 minutes elapsed -> 15 minutes (900s) remaining
  const tPause = t0 + 10 * 60 * 1000
  const p = pauseFocusPatch(running, tPause)
  assert.equal(p.paused, true)
  assert.equal(p.pausedRemainSec, 900)

  const pausedState = { ...running, ...p }
  // 30 minutes later while still paused, countdown stays frozen at 900s
  assert.equal(remainingSecOfState(pausedState, tPause + 30 * 60 * 1000), 900)

  // Resume 30 minutes later -> remaining seconds immediately after resume is still 900s
  const tResume = tPause + 30 * 60 * 1000
  const r = resumeFocusPatch(pausedState, tResume)
  assert.equal(r.paused, false)
  const resumedState = { ...pausedState, ...r }
  assert.equal(remainingSecOfState(resumedState, tResume), 900)
  // 5 minutes after resume -> 600s left
  assert.equal(remainingSecOfState(resumedState, tResume + 5 * 60 * 1000), 600)
})

test('pauseFocusPatch and resumeFocusPatch ignore invalid states', () => {
  assert.equal(pauseFocusPatch({ status: 'default', paused: false }), null)
  assert.equal(pauseFocusPatch({ status: 'startTomatoTime', paused: true }), null)
  assert.equal(resumeFocusPatch({ status: 'startTomatoTime', paused: false }), null)
  assert.equal(resumeFocusPatch({ status: 'default', paused: true }), null)
})
