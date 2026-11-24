/** Regression: a tombstone entry WITHOUT a usable deletedAt (stamp-less delete from a legacy
 *  peer) won the entry resolver but was then immediately pruned by the retention filter
 *  (now - 0 > 30d), so the peer's live copy resurrected it on the next union round and the
 *  two peers ping-ponged forever. A stamp-less tombstone is an explicit delete event no live
 *  age can refute: it must win the resolver AND stay out of the pruner's reach.
 *
 *  Run: node --test tests/unit/lan-sync/stampless-tombstone-merge.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mergeBlobMetaValue } from '../../../shared/blob-union-merge.mjs'

const KEY = 'projectMilestones:cat-1'

test('stamp-less tombstone beats a fresher live entry instead of losing to its updatedAt', () => {
  const local = JSON.stringify([
    { id: 'm1', title: 'gone', deleted: true, deletedAt: undefined },
    { id: 'm2', title: 'kept', date: 2 }
  ])
  const incoming = JSON.stringify([
    { id: 'm1', title: 'live edit', date: 9999999999999, updatedAt: 9999999999999 },
    { id: 'm2', title: 'kept', date: 2 }
  ])
  const merged = JSON.parse(mergeBlobMetaValue(KEY, local, incoming))
  const m1 = merged.find(m => m.id === 'm1')
  assert.ok(m1, 'entry survives the merge')
  assert.equal(m1.deleted, true, 'the stamp-less tombstone wins over the fresh live copy')
})

test('stamp-less tombstone is not pruned by the retention window (no resurrect ping-pong)', () => {
  const local = JSON.stringify([{ id: 'm1', title: 'gone', deleted: true }])
  const incoming = JSON.stringify([{ id: 'm1', title: 'gone', deleted: true }])
  const merged = JSON.parse(mergeBlobMetaValue(KEY, local, incoming))
  assert.equal(merged.length, 1, 'the tombstone entry stays in the merged output')
  assert.equal(merged[0].deleted, true)
})

test('a tombstone WITH a fresh deletedAt still beats a stamp-less live entry (delete holds ties)', () => {
  const now = Date.now()
  const local = JSON.stringify([{ id: 'm1', title: 'live, no age', date: 1 }])
  const incoming = JSON.stringify([{ id: 'm1', title: 'deleted', deleted: true, deletedAt: now }])
  const merged = JSON.parse(mergeBlobMetaValue(KEY, local, incoming))
  const m1 = merged.find(m => m.id === 'm1')
  assert.equal(m1.deleted, true, 'a real deletion outranks an ageless live entry')
})

test('properly stamped tombstones keep the existing retention semantics (fresh stays, old prunes)', () => {
  const now = Date.now()
  const fresh = JSON.stringify([{ id: 'm1', title: 'x', deleted: true, deletedAt: now - 1000 }])
  assert.equal(JSON.parse(mergeBlobMetaValue(KEY, fresh, fresh)).length, 1, 'fresh tombstone kept')
  const stale = JSON.stringify([{ id: 'm1', title: 'x', deleted: true, deletedAt: now - 31 * 24 * 3600 * 1000 }])
  assert.equal(JSON.parse(mergeBlobMetaValue(KEY, stale, stale)).length, 0, 'stale tombstone still pruned')
})
