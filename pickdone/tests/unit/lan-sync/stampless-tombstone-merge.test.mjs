/** A tombstone entry WITHOUT a usable deletedAt (stamp-less delete from a legacy peer) is an
 *  explicit delete event no live age can refute: it wins the entry resolver AND stays out of the
 *  retention filter's reach. Otherwise it is pruned right after winning (age 0 > 30d), the
 *  peer's live copy resurrects it on the next union round and the two peers ping-pong forever.
 *  Properly stamped tombstones keep the retention semantics; delete holds ties.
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

test('properly stamped tombstones keep the retention semantics (fresh stays, old prunes)', () => {
  const now = Date.now()
  const fresh = JSON.stringify([{ id: 'm1', title: 'x', deleted: true, deletedAt: now - 1000 }])
  assert.equal(JSON.parse(mergeBlobMetaValue(KEY, fresh, fresh)).length, 1, 'fresh tombstone kept')
  // W89 F3 re-contract: the retention horizon is CONTENT-DERIVED (max stamp across the merged
  // blob), not local Date.now() — wall-clock pruning let peers on different days compute
  // different prune decisions from the same input pair (one pruned, the other kept, the
  // pruned side's live copy resurrected the entry, echo loop via the retention filter). So a
  // tombstone ages out only against a FRESHER STAMP IN THE BLOB, and a blob holding nothing
  // but its own old tombstone keeps it (horizon = its own deletedAt). The prune case now
  // needs a demonstrably fresher stamp riding the same blob — the semantics a peer on any
  // day reproduces byte-identically.
  const stale = JSON.stringify([{ id: 'm1', title: 'x', deleted: true, deletedAt: now - 31 * 24 * 3600 * 1000 }])
  assert.equal(JSON.parse(mergeBlobMetaValue(KEY, stale, stale)).length, 1, 'lone stale tombstone kept (no fresher stamp in the blob to age it out)')
  const stalePlusFresh = JSON.stringify([
    { id: 'm1', title: 'x', deleted: true, deletedAt: now - 31 * 24 * 3600 * 1000 },
    { id: 'm2', title: 'y', date: now, updatedAt: now }
  ])
  assert.equal(JSON.parse(mergeBlobMetaValue(KEY, stalePlusFresh, stalePlusFresh)).length, 1, 'stale tombstone pruned once a fresher stamp rides the same blob')
})
