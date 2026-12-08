/*
 * Unit tests for src/main/sync/apply-snapshot.cjs — the snapshot/watermark helpers split out
 * of sync-apply.js: readMaxOplogSeq (the paged local-max-seq read that feeds ack.appliedToSeq)
 * and metaSnapshotRows (the table-driven meta enumeration with the absent-key tombstone rule).
 * Both are driven against a fake state.db.call and a fake hydration cache, pinning the paging
 * loop, the empty-ring result, the floor aging for trimmed keys, the machine-local/blob
 * exclusions, and the absent-key tombstone enumeration.
 * Run: node --test tests/unit/main/sync-snapshot-helpers.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { readMaxOplogSeq, metaSnapshotRows } = require('../../../src/main/sync/apply-snapshot.cjs')

const KEEP = 4 // small ring so the paging loop is exercised with tiny pages
const limitOf = () => KEEP

/** A fake oplog: seqs 1..n served in ascending pages of KEEP. */
function fakeState (seqs, metaRows = {}) {
  return {
    db: {
      calls: [],
      call (op, params) {
        this.calls.push([op, { ...params }])
        if (op === 'syncOplogSince') {
          const rows = seqs.filter(s => s > params.sinceSeq).slice(0, params.limit).map(s => ({ seq: s }))
          return rows
        }
        if (op === 'listMetaKeys') return metaRows.live || []
        return null
      }
    }
  }
}

test('readMaxOplogSeq pages forward and returns the highest seq of a short final page', () => {
  const state = fakeState([1, 2, 3, 4, 5, 6])
  assert.equal(readMaxOplogSeq(state, KEEP, limitOf), 6)
  assert.deepEqual(state.db.calls[0][1], { sinceSeq: 0, limit: 4 })
  assert.deepEqual(state.db.calls[1][1], { sinceSeq: 4, limit: 4 }, 'the second page starts at the last seen seq')
})

test('readMaxOplogSeq on an empty ring answers 0 (a fresh device acks nothing)', () => {
  assert.equal(readMaxOplogSeq(fakeState([]), KEEP, limitOf), 0)
})

test('readMaxOplogSeq with exactly one full page keeps paging and finds the true max', () => {
  const state = fakeState([1, 2, 3, 4])
  assert.equal(readMaxOplogSeq(state, KEEP, limitOf), 4, 'a full page is not trusted as the max: a second read returns 0 new rows -> since stays 4')
  assert.equal(state.db.calls.length, 2)
})

test('metaSnapshotRows enumerates live keys with their pointer ts (floor as the honest bound)', () => {
  const state = fakeState([], { live: ['repeatRules', 'estimate:t1', 'sync.cursor'] })
  const cache = {
    metaTs: () => new Map([['repeatRules', 100], ['estimate:t1', 200]]),
    metaFloorTs: () => 50,
    meta: key => (key === 'repeatRules' ? JSON.stringify({ a: 1 }) : key === 'estimate:t1' ? '7' : null)
  }
  const rows = metaSnapshotRows(state, () => cache, k => /^sync\./.test(k), k => /^habits\./.test(k))
  assert.deepEqual(rows, [
    { entity: 'meta', id: 'repeatRules', updatedAt: 100, deleted: false, deletedAt: 0, data: { key: 'repeatRules', value: JSON.stringify({ a: 1 }) } },
    { entity: 'meta', id: 'estimate:t1', updatedAt: 200, deleted: false, deletedAt: 0, data: { key: 'estimate:t1', value: '7' } }
  ], 'sync.cursor is machine-local and never enumerates; a live key with no ts ages at the floor')
})

test('metaSnapshotRows emits tombstones for keys whose pointers survive but whose rows are gone', () => {
  const state = fakeState([], { live: ['aliveKey'] })
  const cache = {
    metaTs: () => new Map([['aliveKey', 100], ['deletedKey', 300]]),
    metaFloorTs: () => 50,
    meta: key => (key === 'aliveKey' ? 'x' : null)
  }
  const rows = metaSnapshotRows(state, () => cache, () => false, () => false)
  assert.deepEqual(rows, [
    { entity: 'meta', id: 'aliveKey', updatedAt: 100, deleted: false, deletedAt: 0, data: { key: 'aliveKey', value: 'x' } },
    { entity: 'meta', id: 'deletedKey', updatedAt: 300, deleted: true, deletedAt: 300, data: null }
  ], 'the locally deleted key enumerates as a tombstone so a stale peer cannot resurrect it')
})

test('metaSnapshotRows excludes machine-local and blob keys from BOTH the live and tombstone scans', () => {
  const state = fakeState([], { live: ['plain'] })
  const cache = {
    metaTs: () => new Map([['plain', 1], ['securityLockPassword', 2], ['habits.ledger', 3]]),
    metaFloorTs: () => 0,
    meta: () => 'v'
  }
  const rows = metaSnapshotRows(state, () => cache, k => k.startsWith('securityLock'), k => k.startsWith('habits.'))
  assert.deepEqual(rows.map(r => r.id), ['plain'], 'exclusions apply to both scans')
})

test('metaSnapshotRows ages a live key with no retained pointer at the ring floor', () => {
  const state = fakeState([], { live: ['noTsKey'] })
  const cache = {
    metaTs: () => new Map(),
    metaFloorTs: () => 42,
    meta: () => 'v'
  }
  const rows = metaSnapshotRows(state, () => cache, () => false, () => false)
  assert.equal(rows[0].updatedAt, 42, 'the floor is the honest BOUND for a trimmed key')
  assert.equal(rows[0].deleted, false)
})
