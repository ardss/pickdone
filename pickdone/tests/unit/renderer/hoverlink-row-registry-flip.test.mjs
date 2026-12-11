/**
 * Cross-highlight row registry (utils/hoverLink.js): TodoItem rows register/unregister per
 * taskId and only rows whose `hoverLink` flag actually flips are written — the W62 F1 fix that
 * keeps a DayRail hover sweep from re-rendering every mounted row through the shared store
 * field.
 *
 * The module holds its registry in module-level state; resetHoverLinkForTest() restores a clean
 * slate. Write amplification is observed with accessor properties that record every assignment
 * to a row's hoverLink.
 *
 * Run: node --test tests/unit/renderer/hoverlink-row-registry-flip.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'

const {
  registerHoverRow, unregisterHoverRow, broadcastHoverTask, resetHoverLinkForTest
} = await import('../../../renderer/js/utils/hoverLink.js')

/** A row double whose hoverLink writes are recorded (index into the writes log). */
function row (taskId, writes) {
  const comp = {
    todo: { taskId },
    _n: 0,
    get hoverLink () { return this._active === true },
    set hoverLink (v) { this._active = v; writes.push([taskId, v]) }
  }
  return comp
}

test('registering a row syncs it to the current hover id (initially inactive)', () => {
  resetHoverLinkForTest()
  const writes = []
  const a = row('t1', writes)
  registerHoverRow(a)
  assert.equal(a.hoverLink, false, 'no broadcast yet -> row starts un-highlighted')
  assert.deepEqual(writes, [['t1', false]], 'registration writes the synced value once')
})

test('a row without a usable taskId is ignored', () => {
  resetHoverLinkForTest()
  assert.doesNotThrow(() => {
    registerHoverRow(null)
    registerHoverRow({})
    registerHoverRow({ todo: {} })
    unregisterHoverRow({ todo: { taskId: null } })
  })
})

test('broadcast flips exactly the rows of the new id and de-highlights the previous one', () => {
  resetHoverLinkForTest()
  const writes = []
  const a = row('t1', writes)
  const b = row('t2', writes)
  registerHoverRow(a)
  registerHoverRow(b)
  broadcastHoverTask('t1')
  assert.equal(a.hoverLink, true)
  assert.equal(b.hoverLink, false)
  broadcastHoverTask('t2')
  assert.equal(a.hoverLink, false, 'previous id de-highlights')
  assert.equal(b.hoverLink, true)
  broadcastHoverTask('')
  assert.equal(b.hoverLink, false, 'empty id clears the highlight')
  assert.deepEqual(writes, [
    ['t1', false], ['t2', false], // registration syncs
    ['t1', true], // broadcast t1
    ['t1', false], ['t2', true], // broadcast t2
    ['t2', false] // broadcast ''
  ], 'broadcast only writes the rows whose flag actually changes')
})

test('re-broadcasting the same id is a no-op (no writes at all)', () => {
  resetHoverLinkForTest()
  const writes = []
  const a = row('t1', writes)
  registerHoverRow(a)
  broadcastHoverTask('t1')
  broadcastHoverTask('t1')
  broadcastHoverTask('t1')
  assert.deepEqual(writes, [['t1', false], ['t1', true]],
    'the prev===id early return skips every flip after the first')
})

test('a row registered while its task is hovered starts highlighted', () => {
  resetHoverLinkForTest()
  broadcastHoverTask('t9')
  const writes = []
  const late = row('t9', writes)
  const other = row('t8', writes)
  registerHoverRow(late)
  registerHoverRow(other)
  assert.equal(late.hoverLink, true, 'new row syncs to the live hover id')
  assert.equal(other.hoverLink, false)
})

test('unregistering drops the row; an empty bucket is pruned (late rows do not resurrect it)', () => {
  resetHoverLinkForTest()
  const writes = []
  const a = row('t1', writes)
  const b = row('t1', writes)
  registerHoverRow(a)
  registerHoverRow(b)
  unregisterHoverRow(a)
  assert.equal(b.hoverLink, false, 'the sibling row stays registered')
  unregisterHoverRow(b)
  unregisterHoverRow(b) // double unregister is harmless
  assert.doesNotThrow(() => unregisterHoverRow({ todo: { taskId: 'never-registered' } }))
  // the pruned bucket must not come back half-alive: broadcasting to it writes nothing anywhere
  const before = writes.length
  broadcastHoverTask('t1')
  broadcastHoverTask('')
  assert.equal(writes.length, before, 'no stale rows receive writes after prune')
})

test('resetHoverLinkForTest clears registrations AND the remembered hover id', () => {
  resetHoverLinkForTest()
  const writes = []
  const a = row('t3', writes)
  registerHoverRow(a)
  broadcastHoverTask('t3')
  assert.equal(a.hoverLink, true)
  resetHoverLinkForTest()
  const fresh = row('t3', writes)
  registerHoverRow(fresh)
  assert.equal(fresh.hoverLink, false, 'the hover id was reset with the registry')
})

test('broadcast(null) is treated as the empty id', () => {
  resetHoverLinkForTest()
  const writes = []
  const a = row('t1', writes)
  registerHoverRow(a)
  broadcastHoverTask('t1')
  broadcastHoverTask(null)
  assert.equal(a.hoverLink, false, 'null id clears like ""')
})
