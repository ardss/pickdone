/*
 * Unit tests for src/main/float-ledger.js — the security-lock write gate for the tomato
 * float window: only the float's own sender may write the three ledger ops while the app
 * is locked, and each op carries its own narrowing rule. Driven with a fake db `call`
 * accessor and the real local-day key helper so no wall-clock drift can flip an assertion.
 * Run: node --test tests/unit/main/float-ledger-gate.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { evalFloatLedger } = require('../../../src/main/float-ledger.js')
const { localDayKey } = require('../../../shared/date-key.mjs')

const TODAY_KEY = localDayKey(Date.now())
const todayNoon = (() => { const d = new Date(); d.setHours(12, 0, 0, 0); return d.getTime() })()

/** A fake db accessor serving getById / tomatoGetById rows. */
function dbOf ({ tomatoRow = null, todoRow = null } = {}) {
  const calls = []
  return {
    calls,
    call (op, params) {
      calls.push([op, params])
      if (op === 'getById') return todoRow
      if (op === 'tomatoGetById') return tomatoRow
      return null
    }
  }
}

test('only the float window own sender may qualify, and only for the three ledger ops', () => {
  const db = dbOf()
  assert.equal(evalFloatLedger({ op: 'tomatoAppendMany', params: [], isSelfSender: false, call: db.call }), false, 'a foreign sender never qualifies')
  assert.equal(evalFloatLedger({ op: 'getTodoList', params: {}, isSelfSender: true, call: db.call }), false, 'a read op is not a ledger write')
  assert.equal(evalFloatLedger({ op: 'upsert', params: {}, isSelfSender: true, call: db.call }), false, 'todo writes are not ledger ops')
  assert.deepEqual(db.calls, [], 'non-qualifying ops never touch the db')
})

test('bumpSnow: the target row must exist and not be soft-deleted', () => {
  const live = dbOf({ todoRow: { taskId: 't1', delete: false } })
  assert.equal(evalFloatLedger({ op: 'bumpSnow', params: { taskId: 't1' }, isSelfSender: true, call: live.call }), true, 'a live row lets the bump through')
  assert.deepEqual(live.calls[0], ['getById', 't1'], 'the row probe is a string-keyed getById')

  const gone = dbOf({ todoRow: null })
  assert.equal(evalFloatLedger({ op: 'bumpSnow', params: { taskId: 'x' }, isSelfSender: true, call: gone.call }), false, 'a missing row is refused')

  const deleted = dbOf({ todoRow: { taskId: 't2', delete: 1 } })
  assert.equal(evalFloatLedger({ op: 'bumpSnow', params: { taskId: 't2' }, isSelfSender: true, call: deleted.call }), false, 'a tombstoned row is refused')

  const noId = dbOf()
  assert.equal(evalFloatLedger({ op: 'bumpSnow', params: {}, isSelfSender: true, call: noId.call }), false, 'no taskId means no probe and no pass')
  assert.deepEqual(noId.calls, [])
})

test('tomatoUpdateById: the row must be dated today and a patched endTime must land today too', () => {
  const okRow = { tomatoId: 'r1', dateKey: TODAY_KEY }
  const ok = dbOf({ tomatoRow: okRow })
  assert.equal(evalFloatLedger({ op: 'tomatoUpdateById', params: { tomatoId: 'r1', patch: {} }, isSelfSender: true, call: ok.call }), true, 'today row, no endTime in the patch')

  const withTodayEnd = dbOf({ tomatoRow: okRow })
  assert.equal(evalFloatLedger({ op: 'tomatoUpdateById', params: { tomatoId: 'r1', patch: { endTime: todayNoon } }, isSelfSender: true, call: withTodayEnd.call }), true, 'a today endTime rides along')

  const withPastEnd = dbOf({ tomatoRow: okRow })
  assert.equal(evalFloatLedger({ op: 'tomatoUpdateById', params: { tomatoId: 'r1', patch: { endTime: 1000 } }, isSelfSender: true, call: withPastEnd.call }), false, 'a historical endTime would migrate the row into the past')

  const withBadEnd = dbOf({ tomatoRow: okRow })
  assert.equal(evalFloatLedger({ op: 'tomatoUpdateById', params: { tomatoId: 'r1', patch: { endTime: -5 } }, isSelfSender: true, call: withBadEnd.call }), false, 'a non-positive endTime is refused')

  const wrongDay = dbOf({ tomatoRow: { tomatoId: 'r2', dateKey: '1999-01-01' } })
  assert.equal(evalFloatLedger({ op: 'tomatoUpdateById', params: { tomatoId: 'r2', patch: {} }, isSelfSender: true, call: wrongDay.call }), false, 'a non-today row is refused')

  const missing = dbOf({ tomatoRow: null })
  assert.equal(evalFloatLedger({ op: 'tomatoUpdateById', params: { tomatoId: 'zz' }, isSelfSender: true, call: missing.call }), false, 'a missing row is refused (db layer reports false)')
})

test('tomatoAppendMany: every row endTime must fall on local today', () => {
  const ok = dbOf()
  assert.equal(evalFloatLedger({ op: 'tomatoAppendMany', params: [{ endTime: todayNoon }, { endTime: Date.now() }], isSelfSender: true, call: ok.call }), true, 'all-today rows pass')
  assert.equal(evalFloatLedger({ op: 'tomatoAppendMany', params: [{ endTime: todayNoon }, { endTime: 42 }], isSelfSender: true, call: dbOf().call }), false, 'one historical row poisons the batch')
  assert.equal(evalFloatLedger({ op: 'tomatoAppendMany', params: [{ }], isSelfSender: true, call: dbOf().call }), false, 'a row without endTime is refused')
  assert.equal(evalFloatLedger({ op: 'tomatoAppendMany', params: [null], isSelfSender: true, call: dbOf().call }), false, 'a null row is refused')
  assert.equal(evalFloatLedger({ op: 'tomatoAppendMany', params: { endTime: Date.now() }, isSelfSender: true, call: dbOf().call }), true, 'a bare object is treated as a single row')
})
