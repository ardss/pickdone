/**
 * adoptDuplicateWinnerRow (store/helpers/todoPendingUpserts.js) resolves its day via the core.js
 * dayjs export, not a bare `window.dayjs` UMD read: in a window-less / dayjs-global-less host the
 * unique-violation flush path must still resolve the durably-present winner row. An explicit
 * dayStart is preferred and an empty query is tolerated.
 *
 * Run: node --test tests/unit/renderer/todo-pending-adopt-winner-dayjs-fallback.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'

const m = await import('../../../renderer/js/store/helpers/todoPendingUpserts.js')

test('adoptDuplicateWinnerRow resolves target day without window.dayjs (todoTime branch)', async () => {
  const hadDayjs = globalThis.window.dayjs
  delete globalThis.window.dayjs // simulate a host where the UMD global is absent
  try {
    const winner = { taskId: 'winner-1', repeatId: 'r1', dayStart: 12345 }
    globalThis.window.todoAPI = {
      dbCall: async (op, params) => {
        assert.equal(op, 'queryTodos')
        assert.equal(params.dayStartFrom, params.dayStartTo, 'target day derived from todoTime')
        assert.ok(params.dayStartFrom > 0, 'a non-zero day was derived from todoTime (the old window.dayjs read threw here)')
        return [winner]
      }
    }
    const res = await m.adoptDuplicateWinnerRow({ repeatId: 'r1', todoTime: Date.now() })
    assert.deepEqual(res, winner, 'the durable winner row is returned')
  } finally {
    globalThis.window.dayjs = hadDayjs
  }
})

test('adoptDuplicateWinnerRow still prefers an explicit dayStart and tolerates an empty query', async () => {
  globalThis.window.todoAPI = { dbCall: async () => [] }
  assert.equal(await m.adoptDuplicateWinnerRow({ repeatId: 'r1', dayStart: 42, todoTime: 1 }), null, 'no row -> null')
  assert.equal(await m.adoptDuplicateWinnerRow(null), null, 'no params -> null')
  assert.equal(await m.adoptDuplicateWinnerRow({ repeatId: 'r1' }), null, 'no day and no todoTime -> null')
})
