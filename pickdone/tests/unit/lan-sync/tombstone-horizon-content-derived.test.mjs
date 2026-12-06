/** W89 F3 fix 5 (P3, sync-contract change): tombstone retention used local Date.now() INSIDE
 *  the merge, so peers on different days computed different prune decisions from the same blob
 *  pair — one pruned, the other kept, the pruned side's live copy resurrected the entry, and
 *  the echo loop came back through the retention filter itself. The horizon is now
 *  content-derived: max stamp across the merged blob minus TOMBSTONE_RETENTION_MS, a function
 *  of the input pair alone → byte-identical convergence on any day.
 *  Run: node --test tests/unit/lan-sync/tombstone-horizon-content-derived.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mergeBlobMetaValue, isUnionMergeMetaKey } from '../../../shared/blob-union-merge.mjs'

const KEY = 'projectDocs:cat-w89'
const RETENTION = 30 * 24 * 3600 * 1000

test('W89 F3: a tombstone older than the blob horizon is pruned once a fresher stamp rides the blob', () => {
  const now = Date.now()
  const blob = JSON.stringify([
    { id: 'd1', title: 'x', deleted: true, deletedAt: now - RETENTION - 3600 * 1000 },
    { id: 'd2', title: 'live', updatedAt: now }
  ])
  const merged = JSON.parse(mergeBlobMetaValue(KEY, blob, blob))
  assert.equal(merged.length, 1, 'stale tombstone pruned against the content horizon')
  assert.equal(merged[0].id, 'd2')
})

test('W89 F3: a tombstone within the horizon of the blob max stamp is kept', () => {
  const now = Date.now()
  const blob = JSON.stringify([
    { id: 'd1', title: 'x', deleted: true, deletedAt: now - RETENTION + 3600 * 1000 },
    { id: 'd2', title: 'live', updatedAt: now }
  ])
  assert.equal(JSON.parse(mergeBlobMetaValue(KEY, blob, blob)).length, 2, 'fresh-enough tombstone kept')
})

test('W89 F3: the prune decision is a function of the blob pair alone (day-shift invariant)', () => {
  // The exact failure mode: peers materializing the same pair on different days. The decision
  // must depend only on stamps carried IN the blob — prove it by shifting every stamp and
  // wall-clock equally: the merged output must be identical.
  const t0 = 1_700_000_000_000
  const blobAtT0 = JSON.stringify([
    { id: 'd1', title: 'x', deleted: true, deletedAt: t0 - RETENTION - 1000 },
    { id: 'd2', title: 'live', updatedAt: t0 }
  ])
  const shift = 3 * 24 * 3600 * 1000 // "three days later" on the peer
  const blobAtT3 = JSON.stringify([
    { id: 'd1', title: 'x', deleted: true, deletedAt: t0 + shift - RETENTION - 1000 },
    { id: 'd2', title: 'live', updatedAt: t0 + shift }
  ])
  const a = JSON.parse(mergeBlobMetaValue(KEY, blobAtT0, blobAtT0))
  const bRaw = JSON.parse(mergeBlobMetaValue(KEY, blobAtT3, blobAtT3))
  // Normalize the uniform wall-clock shift away, then compare content-wise.
  const b = JSON.parse(JSON.stringify(bRaw.map(m => {
    const out = { ...m }
    if (out.updatedAt != null) out.updatedAt -= shift
    if (out.deletedAt != null) out.deletedAt -= shift
    return out
  })))
  assert.equal(a.length, b.length, 'same relative ages → same prune decision regardless of absolute wall clock')
  assert.equal(a.length, 1)
  assert.deepEqual(a, b, 'outputs are content-identical (ids/stamps equal after the uniform shift)')
})

test('W89 F3: a blob holding only its own old tombstone keeps it (no fresher stamp to age it out)', () => {
  const old = Date.now() - 2 * RETENTION
  const blob = JSON.stringify([{ id: 'd1', title: 'x', deleted: true, deletedAt: old }])
  assert.equal(JSON.parse(mergeBlobMetaValue(KEY, blob, blob)).length, 1, 'kept until a demonstrably fresher stamp arrives')
})

test('W89 F3: argument-order independence still holds for tombstone pruning', () => {
  const now = Date.now()
  const local = JSON.stringify([{ id: 'd1', title: 'x', deleted: true, deletedAt: now - RETENTION - 1000 }])
  const incoming = JSON.stringify([{ id: 'd1', title: 'x', deleted: true, deletedAt: now - RETENTION - 1000 }, { id: 'd2', title: 'y', updatedAt: now }])
  assert.equal(mergeBlobMetaValue(KEY, local, incoming), mergeBlobMetaValue(KEY, incoming, local), 'merge(A,B) === merge(B,A) byte-identically')
  assert.ok(isUnionMergeMetaKey(KEY))
})
