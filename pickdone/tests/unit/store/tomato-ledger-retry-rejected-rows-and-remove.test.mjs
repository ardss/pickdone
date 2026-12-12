/*
 * Tomato ledger retry queue:
 *   1. the db layer's tomatoAppendMany returns a row-tolerant {accepted, rejected} result; replay and
 *      flush report every rejected row with console.error - a bad row is never silently dropped.
 *   2. after a remove lands, an older pending append with the same tomatoId is purged from the
 *      queue on the success path, so replay cannot resurrect the deleted row through
 *      ON CONFLICT DO UPDATE SET deleted=0.
 * Run: node --test tests/unit/store/tomato-ledger-retry-rejected-rows-and-remove.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'

const calls = []
const errors = []
const origError = console.error

function installDb (impl) {
  globalThis.window.todoAPI = { dbCall: impl }
}

test('a rejected ledger row from tomatoAppendMany is logged, not silently dropped', async () => {
  console.error = (...a) => { errors.push(a.join(' ')) }
  try {
    installDb(async (op, params) => {
      calls.push([op, params])
      if (op === 'tomatoAppendMany') {
        return { accepted: 0, rejected: [{ index: 0, tomatoId: 'tmt_bad_1', reason: 'endTime required' }] }
      }
      return 'ok'
    })
    const { default: tomato } = await import('../../../renderer/js/store/tomato.js')
    const s = { tomatoRecordList: [] }
    tomato.mutations.addRecord(s, { tomatoId: 'tmt_bad_1', endTime: 0, dateKey: '2026-09-16', focusDuration: 25 })
    await new Promise(r => setTimeout(r, 20))
    assert.ok(errors.some(w => w.includes('ledger row rejected')), 'rejected row surfaced via console.error')
    assert.ok(errors.some(w => w.includes('endTime required')), 'rejection reason included')
    assert.ok(errors.some(w => w.includes('tmt_bad_1')), 'rejected row payload included')
  } finally {
    console.error = origError
  }
})

test('a successful remove purges the pending same-id append (no resurrection on replay)', async () => {
  console.error = () => {}
  try {
    let appendFails = true
    let appendCalls = 0
    installDb(async (op, params) => {
      calls.push([op, params])
      if (op === 'tomatoAppendMany') {
        appendCalls++
        if (appendFails) throw new Error('db down') // stays in _pendingLedger for retry
        return { accepted: 1, rejected: [] }
      }
      return 'ok' // tomatoRemoveByIds succeeds
    })
    const { default: tomato } = await import('../../../renderer/js/store/tomato.js')
    const s = { tomatoRecordList: [] }
    tomato.mutations.addRecord(s, { tomatoId: 'tmt_h1_x', endTime: Date.now(), dateKey: '2026-09-16', focusDuration: 25 })
    await new Promise(r => setTimeout(r, 20))
    assert.equal(appendCalls, 1, 'append attempted once, failed, kept pending')
    // Remove the same record: the remove op succeeds and must purge the pending append
    tomato.mutations.removeRecord(s, 'tmt_h1_x')
    await new Promise(r => setTimeout(r, 20))
    const appendsBefore = appendCalls
    // Any later ledger write triggers replayPendingLedger — the purged append must NOT be resent
    // (ON CONFLICT DO UPDATE SET deleted=0 would resurrect the deleted row)
    appendFails = false
    tomato.mutations.addRecord(s, { tomatoId: 'tmt_h1_y', endTime: Date.now(), dateKey: '2026-09-16', focusDuration: 10 })
    await new Promise(r => setTimeout(r, 20))
    assert.equal(appendCalls, appendsBefore + 1, 'only the new record replays; the purged same-id append is never resent')
  } finally {
    console.error = origError
  }
})
