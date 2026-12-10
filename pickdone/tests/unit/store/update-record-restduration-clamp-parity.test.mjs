/*
 * updateRecord's restDuration clamp is the DB layer cap (600, src/main/db.js _recToRow), the same
 * source: an entry-card patch never truncates a 300-minute rest in memory while the ledger keeps 600.
 * Run: node --test tests/unit/store/update-record-restduration-clamp-parity.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import tomato from '../../../renderer/js/store/tomato.js'

function makeState () {
  return {
    tomatoRecordList: [{
      tomatoId: 'tmt_f_1', endTime: Date.now(), dateKey: globalThis.window.dayjs(Date.now()).format('YYYY-MM-DD'),
      focusDuration: 25, restDuration: 0, succeed: true
    }]
  }
}

test('restDuration clamp matches the DB layer cap (600, not 120)', () => {
  const s = makeState()
  tomato.mutations.updateRecord(s, { tomatoId: 'tmt_f_1', patch: { restDuration: 300 } })
  assert.equal(s.tomatoRecordList[0].restDuration, 300, 'a 300-minute rest survives the store clamp')
  tomato.mutations.updateRecord(s, { tomatoId: 'tmt_f_1', patch: { restDuration: 1000 } })
  assert.equal(s.tomatoRecordList[0].restDuration, 600, 'above 600 clamps to the DB-layer cap')
  tomato.mutations.updateRecord(s, { tomatoId: 'tmt_f_1', patch: { restDuration: -5 } })
  assert.equal(s.tomatoRecordList[0].restDuration, 0, 'negative still clamps to 0')
})
