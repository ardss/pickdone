/**
 * updateRecord's focusDuration floor is 0, not 1: giveUp deliberately records a 0-minute focus
 * (the DB layer clamp floor is 0 by design - src/main/db/tomato-ops.js), so a corrected 0-minute
 * ledger entry is never inflated to 1 minute. Sub-minute and negative corrections clamp down to 0;
 * normal durations and the upper clamp are unchanged.
 * Run: node --test tests/unit/store/tomato-record-zero-minute.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

import tomato from '../../../renderer/js/store/tomato.js'
import { FOCUS_MAX_MINUTES } from '../../../renderer/js/utils/limits.js'

function makeState (focusDuration = 25) {
  return {
    tomatoRecordList: [{
      tomatoId: 'tmt_f_1', endTime: Date.now(), dateKey: globalThis.window.dayjs(Date.now()).format('YYYY-MM-DD'),
      focusDuration, restDuration: 5, succeed: true
    }]
  }
}

test('updateRecord: a 0-minute focus correction stays 0 (giveUp ledger caliber)', () => {
  const s = makeState()
  tomato.mutations.updateRecord(s, { tomatoId: 'tmt_f_1', patch: { focusDuration: 0 } })
  assert.equal(s.tomatoRecordList[0].focusDuration, 0, '0 must not be inflated to 1')
})

test('updateRecord: sub-minute and negative corrections clamp down to 0, not 1', () => {
  for (const v of [0.2, 0.4, -3]) {
    const s = makeState()
    tomato.mutations.updateRecord(s, { tomatoId: 'tmt_f_1', patch: { focusDuration: v } })
    assert.equal(s.tomatoRecordList[0].focusDuration, 0, 'value ' + v + ' floors to 0')
  }
})

test('updateRecord: normal durations and the upper clamp are unchanged', () => {
  const s = makeState()
  tomato.mutations.updateRecord(s, { tomatoId: 'tmt_f_1', patch: { focusDuration: 30.6 } })
  assert.equal(s.tomatoRecordList[0].focusDuration, 31, 'rounding preserved')
  const s2 = makeState()
  tomato.mutations.updateRecord(s2, { tomatoId: 'tmt_f_1', patch: { focusDuration: FOCUS_MAX_MINUTES + 500 } })
  assert.equal(s2.tomatoRecordList[0].focusDuration, FOCUS_MAX_MINUTES, 'DB-layer parity cap intact')
  const s3 = makeState()
  tomato.mutations.updateRecord(s3, { tomatoId: 'tmt_f_1', patch: { focusDuration: null } })
  assert.equal(s3.tomatoRecordList[0].focusDuration, 25, 'absent patch leaves the field alone')
})
