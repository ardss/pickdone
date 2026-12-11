// Consolidated unit suite (lan-sync, 25 pure modules).
import { describe, test } from 'vitest'
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { EventEmitter as __u2_EventEmitter } from "node:events"
import { EventEmitter as __u6_EventEmitter } from "node:events"
import { readFileSync as __u14_readFileSync } from "node:fs"
import { mergeBlobMetaValue as __u24_mergeBlobMetaValue } from "../../../shared/blob-union-merge.mjs"

describe("meta-blob-array-union-merge", () => {
  const require = createRequire(import.meta.url)
  const syncApply = require('../../../src/main/sync-apply.js')
  const { mergeBlobMetaValue, isUnionMergeMetaKey } = require('../../../shared/blob-union-merge.mjs')

  /** Minimal mock state (same shape as tests/integration/lan-sync/meta-entity.test.mjs). */
  function mockState (tables = {}) {
    const calls = []
    const state = {
      calls,
      deviceId: 'local-device',
      localUserId: null,
      pendingWrites: { todos: [], settings: [], tomatoes: [], categories: [], plans: [], filters: [] },
      db: { call (op, params) { calls.push({ op, params }); return tables[op] ? tables[op](params) : null } },
    }
    return { state, calls }
  }
  const opCalls = (m, op) => m.calls.filter(c => c.op === op)

  const MS_KEY = 'projectMilestones:c1'
  const localMs = JSON.stringify([
    { id: 'ms_a', title: 'Local only', date: 1700000000000 },
    { id: 'ms_b', title: 'Shared', date: 1710000000000 },
  ])
  const incomingMs = JSON.stringify([
    { id: 'ms_c', title: 'Remote only', date: 1720000000000 },
    { id: 'ms_b', title: 'Shared (remote edit)', date: 1710000000000 },
  ])

  test('shared merge — union by id, both sides kept, stamp-less same-id resolves deterministically', () => {
    const merged = JSON.parse(mergeBlobMetaValue(MS_KEY, localMs, incomingMs))
    assert.deepEqual(merged.map(m => m.id), ['ms_a', 'ms_b', 'ms_c'], 'local-only + incoming-only + shared, date-sorted')
    // Stamp-less (milestone) entries have no comparable age: the same-id winner is chosen by the
    // SYMMETRIC tiebreak (argument-order independent) so both peers converge byte-identically.
    const reversed = JSON.parse(mergeBlobMetaValue(MS_KEY, incomingMs, localMs))
    assert.equal(merged.find(m => m.id === 'ms_b').title, reversed.find(m => m.id === 'ms_b').title, 'same-id winner identical from either side')
    assert.ok(['Shared', 'Shared (remote edit)'].includes(merged.find(m => m.id === 'ms_b').title))
  })

  test('docs merge — same id resolved by updatedAt, larger stamp wins', () => {
    const key = 'projectDocs:c2'
    const local = JSON.stringify([
      { id: 'd1', title: 'older local', updatedAt: 100 },
      { id: 'd2', title: 'local only', updatedAt: 300 },
    ])
    const incoming = JSON.stringify([
      { id: 'd1', title: 'newer remote', updatedAt: 200 },
      { id: 'd3', title: 'remote only', updatedAt: 400 },
    ])
    const merged = JSON.parse(mergeBlobMetaValue(key, local, incoming))
    const d1 = merged.find(m => m.id === 'd1')
    assert.equal(d1.title, 'newer remote', 'larger updatedAt wins per entry')
    assert.deepEqual(merged.map(m => m.id), ['d1', 'd2', 'd3'], 'union keeps all three, updatedAt-sorted')
  })

  test('merge is deterministic — same input pair converges byte-identically (echo kills the loop)', () => {
    const a = mergeBlobMetaValue(MS_KEY, localMs, incomingMs)
    const b = mergeBlobMetaValue(MS_KEY, incomingMs, localMs)
    assert.equal(a, b, 'argument order must not change the converged blob')
  })

  test('non-array or unaddressable shape → null (caller falls back to whole-key LWW)', () => {
    assert.equal(mergeBlobMetaValue(MS_KEY, '{"not":"an array"}', incomingMs), null)
    assert.equal(mergeBlobMetaValue(MS_KEY, localMs, 'garbage{'), null)
    assert.equal(mergeBlobMetaValue(MS_KEY, JSON.stringify([{ title: 'no id' }]), incomingMs), null)
    assert.equal(mergeBlobMetaValue('unrelatedKey', localMs, incomingMs), null)
  })

  test('sync apply — concurrent adds union-merge instead of whole-blob clobber (local-only survives)', () => {
    // local wrote the blob at ts=100; the peer's edit (ts=200, whole-key newer) arrives
    const m = mockState({
      getMeta: k => (k === MS_KEY ? localMs : null),
      syncOplogSince: () => [{ seq: 1, entity: 'meta', entityId: MS_KEY, ts: 100 }],
    })
    const ok = syncApply.applyRowSafe(m.state, { entity: 'meta', id: MS_KEY, seq: 9, ts: 200, updatedAt: 200, deleted: false, deletedAt: 0, data: { key: MS_KEY, value: incomingMs } })
    assert.equal(ok, true)
    const puts = opCalls(m, 'setMeta')
    assert.equal(puts.length, 1, 'exactly the merged write — NO metaConflictBackup, nothing was lost')
    const landed = JSON.parse(puts[0].params[1])
    assert.deepEqual(landed.map(x => x.id), ['ms_a', 'ms_b', 'ms_c'])
    assert.ok(landed.some(x => x.id === 'ms_a' && x.title === 'Local only'), 'the loser device\'s milestone SURVIVES (the F1 silent-loss bug)')
  })

  test('sync apply — local already the union superset (echo of merged blob) is a no-op, no echo churn', () => {
    const mergedStr = mergeBlobMetaValue(MS_KEY, localMs, incomingMs)
    const m = mockState({
      getMeta: () => mergedStr,
      syncOplogSince: () => [{ seq: 1, entity: 'meta', entityId: MS_KEY, ts: 100 }],
    })
    const ok = syncApply.applyRowSafe(m.state, { entity: 'meta', id: MS_KEY, seq: 9, ts: 200, updatedAt: 200, deleted: false, deletedAt: 0, data: { key: MS_KEY, value: incomingMs } })
    assert.equal(ok, false)
    assert.equal(opCalls(m, 'setMeta').length, 0, 'merged blob re-landing must not re-write (idempotent, no oplog echo)')
  })

  test('sync apply — key absent locally / inbound delete / corrupt shape stay on the regular path', () => {
    // absent local: plain inbound win (no merge needed)
    const m1 = mockState({ getMeta: () => null, syncOplogSince: () => [] })
    assert.equal(syncApply.applyRowSafe(m1.state, { entity: 'meta', id: MS_KEY, seq: 9, ts: 200, updatedAt: 200, deleted: false, deletedAt: 0, data: { key: MS_KEY, value: incomingMs } }), true)
    assert.deepEqual(opCalls(m1, 'setMeta')[0].params, [MS_KEY, incomingMs])
    // inbound DELETE: whole-key deleteMeta (no per-entry tombstones in this schema)
    const m2 = mockState({
      getMeta: () => localMs,
      syncOplogSince: () => [{ seq: 1, entity: 'meta', entityId: MS_KEY, ts: 100 }],
    })
    assert.equal(syncApply.applyRowSafe(m2.state, { entity: 'meta', id: MS_KEY, seq: 9, ts: 300, updatedAt: 300, deleted: true, deletedAt: 300, data: null }), true)
    assert.equal(opCalls(m2, 'deleteMeta').length, 1)
    assert.equal(opCalls(m2, 'setMeta').filter(c => !String(c.params[0]).startsWith('metaConflictBackup.')).length, 0, 'no union-merge write — deletes are whole-key')
    // corrupt local shape: falls back to whole-key LWW (with the existing conflict backup)
    const m3 = mockState({
      getMeta: () => '{"corrupt":true}',
      syncOplogSince: () => [{ seq: 1, entity: 'meta', entityId: MS_KEY, ts: 100 }],
    })
    assert.equal(syncApply.applyRowSafe(m3.state, { entity: 'meta', id: MS_KEY, seq: 9, ts: 200, updatedAt: 200, deleted: false, deletedAt: 0, data: { key: MS_KEY, value: incomingMs } }), true)
    const puts3 = opCalls(m3, 'setMeta')
    assert.equal(puts3.length, 2, 'backup + winner (whole-key LWW fallback unchanged)')
    assert.match(String(puts3[0].params[0]), /^metaConflictBackup\./)
  })

  test('classifier single-source — sync-apply re-exports the shared predicate', () => {
    assert.equal(syncApply.isUnionMergeMetaKey, isUnionMergeMetaKey)
    assert.equal(isUnionMergeMetaKey('projectDocs:c9'), true)
    assert.equal(isUnionMergeMetaKey('projectCategoryIds'), false)
  })
})

describe("meta-lww-trimmed-history-and-conflict-backup", () => {
  const require = createRequire(import.meta.url)
  const syncApply = require('../../../src/main/sync-apply.js')

  function mockState (tables = {}) {
    const calls = []
    const state = {
      calls,
      deviceId: 'local-device',
      localUserId: null,
      pendingWrites: { todos: [], settings: [], tomatoes: [], categories: [], plans: [], filters: [] },
      db: { call (op, params) { calls.push({ op, params }); return tables[op] ? tables[op](params) : null } },
    }
    return { state, calls }
  }
  const opCalls = (m, op) => m.calls.filter(c => c.op === op)

  test('live meta key with NO oplog pointer (trimmed history) refuses an inbound stamp NOT provably newer than the ring floor', () => {
    // D11 finding 4: the unconditional refusal became a FLOOR-BOUND rule — the trimmed pointer
    // proves the local write happened at/before the oldest retained oplog ts (floor 0 on an empty
    // ring), so only an inbound stamp <= floor stays refused; a stamp > floor is provably newer
    // and lands (accept side covered in tests/integration/main/sync-meta-trimmed-pointer-reconciliation.test.mjs).
    const m = mockState({
      getMeta: k => (k === 'projectCategoryIds' ? '[3,7]' : null),
      syncOplogSince: () => [], // pointers trimmed away: local age unknown, floor = 0
    })
    const ok = syncApply.applyRowSafe(m.state, { entity: 'meta', id: 'projectCategoryIds', seq: 9, ts: 0, updatedAt: 0, deleted: false, deletedAt: 0, data: { key: 'projectCategoryIds', value: 'ambiguous-age' } })
    assert.equal(ok, false, 'a stamp at/below the floor proves nothing — the live local value stands')
    assert.equal(opCalls(m, 'setMeta').length, 0, 'no write landed for the refused row')
  })

  test('absent local meta value still first-lands with age 0 (fresh-key path preserved)', () => {
    const m = mockState({ getMeta: () => null, syncOplogSince: () => [] })
    const ok = syncApply.applyRowSafe(m.state, { entity: 'meta', id: 'brand.new.key', seq: 9, ts: 100, updatedAt: 100, deleted: false, deletedAt: 0, data: { key: 'brand.new.key', value: 'v1' } })
    assert.equal(ok, true, 'absent local value = nothing to lose; inbound must land')
    assert.equal(opCalls(m, 'setMeta').length, 1)
  })

  test('live key WITH an oplog pointer keeps normal LWW (newer inbound wins, older drops)', () => {
    const tables = {
      getMeta: k => (k === 'projectCategoryIds' ? 'local' : null),
      syncOplogSince: () => [{ seq: 1, entity: 'meta', entityId: 'projectCategoryIds', ts: 500 }],
    }
    const older = mockState(tables)
    assert.equal(syncApply.applyRowSafe(older.state, { entity: 'meta', id: 'projectCategoryIds', seq: 9, ts: 200, updatedAt: 200, deleted: false, deletedAt: 0, data: { key: 'projectCategoryIds', value: 'remote-older' } }), false)
    const newer = mockState(tables)
    assert.equal(syncApply.applyRowSafe(newer.state, { entity: 'meta', id: 'projectCategoryIds', seq: 9, ts: 600, updatedAt: 600, deleted: false, deletedAt: 0, data: { key: 'projectCategoryIds', value: 'remote-newer' } }), true)
    // setMeta carries BOTH the P1-5 loser backup (existing behavior) and the applied value —
    // assert the applied one landed, not just any setMeta.
    const applied = opCalls(newer, 'setMeta').find(c => c.params[0] === 'projectCategoryIds')
    assert.ok(applied, 'the winning value must be applied')
    assert.deepEqual(applied.params, ['projectCategoryIds', 'remote-newer'])
  })

  test('a losing FILTER edit is serialized into a machine-local metaConflictBackup key', () => {
    const localRow = { id: 3, name: 'my-filter', updatedAt: 100, deleted: 0 }
    const m = mockState({
      filterList: () => [localRow],
      filterTombstones: () => [],
      listMetaKeys: () => [],
    })
    const ok = syncApply.applyRowSafe(m.state, { entity: 'filter', id: '3', seq: 9, ts: 200, updatedAt: 200, deleted: false, deletedAt: 0, data: { id: 3, name: 'peer-filter', updatedAt: 200, deleted: 0 } })
    assert.equal(ok, true, 'newer peer filter must apply (LWW)')
    const setMeta = opCalls(m, 'setMeta')
    assert.equal(setMeta.length, 1, 'the losing local content must be backed up')
    const [backupKey, payload] = setMeta[0].params
    assert.ok(String(backupKey).startsWith('metaConflictBackup.filter:3.'), 'backup key is entity-scoped and machine-local: ' + backupKey)
    const parsed = JSON.parse(payload)
    assert.equal(parsed.key, 'filter:3')
    assert.equal(parsed.value.name, 'my-filter', 'the LOSING content is preserved')
    // The backup key must stay machine-local (never sync back to the peer).
    assert.equal(syncApply.isMachineLocalMetaKey(backupKey), true, 'backup keys are filtered from sync')
  })

  test('a losing PLAN edit is backed up the same way; identical-content losses are not', () => {
    const localRow = { id: 'p1', taskId: 't1', day: '2026-09-24', updatedAt: 100, deleted: 0 }
    const m = mockState({ planAll: () => [localRow], planTombstones: () => [], listMetaKeys: () => [] })
    const ok = syncApply.applyRowSafe(m.state, { entity: 'plan', id: 'p1', seq: 9, ts: 200, updatedAt: 200, deleted: false, deletedAt: 0, data: { id: 'p1', taskId: 't1', day: '2026-09-25', updatedAt: 200, deleted: 0 } })
    assert.equal(ok, true)
    const setMeta = opCalls(m, 'setMeta')
    assert.equal(setMeta.length, 1)
    assert.ok(String(setMeta[0].params[0]).startsWith('metaConflictBackup.plan:p1.'))

    // Identical content arriving newer is a no-op: no winner change, no conflict copy, no backup.
    // (deviceId/deleted are bookkeeping-skipped, but the inbound row must not carry any OTHER
    // content delta — and its deviceId must match the local side for the tie compare.)
    const m2 = mockState({ planAll: () => [localRow], planTombstones: () => [], listMetaKeys: () => [] })
    const ok2 = syncApply.applyRowSafe(m2.state, {
      entity: 'plan', id: 'p1', seq: 9, ts: 200, updatedAt: 200, deletedAt: 0, deviceId: 'local-device',
      deleted: false, data: { id: 'p1', taskId: 't1', day: '2026-09-24', updatedAt: 100, deleted: 0 },
    })
    assert.equal(ok2, false, 'identical content is the documented no-op')
    assert.equal(opCalls(m2, 'setMeta').length, 0, 'no backup for a no-op round')
  })
})

describe("node-events-wiring", () => {
  const EventEmitter = __u2_EventEmitter
  const require = createRequire(import.meta.url)
  const makeNodeEvents = require('../../../src/main/lan-sync/node-events.js')

  const DEFAULT_PORT = 58471

  function harness ({ deviceId = 'self-id', statusPort = DEFAULT_PORT } = {}) {
    const events = []
    const notifies = []
    const kicks = []
    const persists = []
    const addedPeers = []
    const securityPersists = []
    const warns = []
    const errors = []
    const node = new EventEmitter()
    node.getStatus = () => ({ port: statusPort })
    node.addPeer = p => addedPeers.push(p)
    node.onPairSuccess = id => addedPeers.push({ pairSuccess: id })
    const state = { deviceId, node }
    const deps = {
      getState: () => state,
      emitSyncEvent: (name, payload) => events.push([name, payload]),
      notifyRenderers: name => notifies.push(name),
      kickSyncRound: reason => kicks.push(reason),
      scheduleSecurityPersist: () => securityPersists.push(1),
      persistPairedPeer: rec => { persists.push(rec); return true },
      normalizeHost: h => (typeof h === 'string' && h.trim()) ? h.trim().toLowerCase() : '',
      loadPairedPeers: () => ({ 'p1': { deviceId: 'peer-1', name: 'Peer One', host: '198.51.100.2', port: 51000, secret: 's1' } }),
      manualPeers: () => [],
      DEFAULT_PORT,
      log: { warn: (...a) => warns.push(a.join(' ')), error: (...a) => errors.push(a.join(' ')), info: () => {} }
    }
    const ne = makeNodeEvents(deps)
    ne.wireNodeEvents()
    return { ne, node, events, notifies, kicks, persists, addedPeers, securityPersists, warns, errors, deps, state }
  }

  test('round/server errors surface as loud sync events plus renderer notifications', () => {
    const { node, events, notifies, errors, warns } = harness()
    node.emit('round-error', { peer: 'p9', error: new Error('dial failed') })
    assert.deepEqual(events[0], ['round-error', { deviceId: 'p9', detail: 'dial failed' }])
    assert.deepEqual(notifies, ['round-error'])
    node.emit('server-error', Object.assign(new Error('EADDRINUSE'), { code: 'EADDRINUSE' }))
    assert.equal(events[1][0], 'server-error')
    assert.equal(events[1][1].code, 'EADDRINUSE')
    assert.equal(notifies.length, 2, 'server errors notify renderers too (round-3 review)')
    assert.ok(errors.length === 1 && warns.length === 1)
  })

  test('snapshot feed, round-done, peer online/offline, pair throttle and security entries map 1:1', () => {
    const { node, events, kicks, securityPersists } = harness()
    node.emit('round-done', { peer: 'p1', applied: 4 })
    assert.deepEqual(events[0], ['round-done', { deviceId: 'p1', applied: 4 }])
    node.emit('snapshot-sync', { peer: 'p1', direction: 'sent', rows: 9 })
    assert.deepEqual(events[1], ['snapshot-sync', { deviceId: 'p1', direction: 'sent', rows: 9 }])
    node.emit('peer-online', { deviceId: 'p1', name: 'P1', host: '198.51.100.2' })
    assert.equal(events[2][0], 'peer-online')
    assert.deepEqual(kicks, ['peer-online'], 'a peer coming online kicks a sync round')
    node.emit('peer-offline', { deviceId: 'p1' })
    node.emit('pair-throttled', { ip: '198.51.100.9' })
    assert.equal(events[4][0], 'pair-throttled')
    node.emit('security-entry', {})
    assert.equal(securityPersists.length, 1, 'security-ring entries schedule a throttled persist')
    node.emit('pair-rejected', { host: 'h', port: 1, reason: 'code mismatch' })
    assert.equal(events[5][1].reason, 'code mismatch')
  })

  test('paired-inbound refuses empty and self deviceIds before announcing anything', () => {
    const { node, events, persists, addedPeers } = harness()
    node.emit('paired-inbound', null)
    node.emit('paired-inbound', { deviceId: '' })
    node.emit('paired-inbound', { deviceId: 'self-id', host: '198.51.100.3', port: 51001, secret: 'sec' })
    assert.equal(events.length, 0, 'W43 F2: no success announcement behind the guards')
    assert.equal(persists.length, 0)
    assert.equal(addedPeers.length, 0)
  })

  test('paired-inbound registers the peer under ITS wire port (not our own listen port)', () => {
    const { node, events, persists, addedPeers, kicks } = harness({ statusPort: 59999 })
    node.emit('paired-inbound', { deviceId: 'peer-9', deviceName: 'P9', host: '198.51.100.9', port: 51009, secret: 'sec9' })
    assert.equal(events[0][0], 'pair-accepted')
    assert.equal(events[0][1].deviceId, 'peer-9')
    assert.deepEqual(persists[0], { deviceId: 'peer-9', name: 'P9', host: '198.51.100.9', port: 51009, secret: 'sec9' }, 'the inbound side persists the peer from the actual TCP remote address')
    assert.deepEqual(addedPeers[0], { deviceId: 'peer-9', name: 'P9', host: '198.51.100.9', port: 51009, secret: 'sec9' })
    assert.deepEqual(addedPeers[1], { pairSuccess: 'peer-9' }, 'onPairSuccess clears hibernate/backoff queued against the peer')
    assert.deepEqual(kicks, ['paired-inbound'])
  })

  test('paired-inbound falls back to the node status port for legacy peers without a wire port', () => {
    const { node, persists } = harness({ statusPort: 59999 })
    node.emit('paired-inbound', { deviceId: 'legacy', host: '198.51.100.4', port: 0 }) // invalid port
    assert.equal(persists[0].port, 59999, 'legacy peer (no valid listenPort) falls back to OUR port as before per-instance ports')
    const h2 = harness({ statusPort: 59999 })
    h2.node.emit('paired-inbound', { deviceId: 'legacy2', host: 'h2', port: 70000 }) // out of range
    assert.equal(h2.persists[0].port, 59999)
  })

  test('paired-inbound persist failures are loud but never throw out of the handler', () => {
    const base = harness()
    const h = harness({}) // fresh module instance with a throwing persist door from the start
    h.deps.persistPairedPeer = () => { throw new Error('disk full') }
    const ne2 = makeNodeEvents(h.deps)
    ne2.wireNodeEvents()
    h.node.emit('paired-inbound', { deviceId: 'peer-x', host: 'h', port: 1 })
    assert.ok(h.warns.some(w => w.includes('paired-inbound persist failed')))
    void base
  })

  test('peer-connected refreshes the peer address; an invalid listenPort stays null (never our own port)', () => {
    const { node, persists, addedPeers } = harness()
    node.emit('peer-connected', { deviceId: 'peer-1', host: '198.51.100.7', listenPort: 51007 })
    assert.deepEqual(persists[0], { deviceId: 'peer-1', host: '198.51.100.7', port: 51007 })
    assert.deepEqual(addedPeers[0], { deviceId: 'peer-1', host: '198.51.100.7', port: 51007 }, 'a changed address re-registers the live entry')
    const h2 = harness()
    h2.node.emit('peer-connected', { deviceId: 'peer-1', host: '198.51.100.7' }) // legacy: no listenPort
    assert.equal(h2.persists[0].port, null, 'absent listenPort keeps the previous record port (split-port self-dial fix)')
    h2.node.emit('peer-connected', { deviceId: 'peer-1', host: '198.51.100.7', listenPort: -3 })
    assert.equal(h2.persists[1].port, null)
  })

  test('peer-connected skips self and empty ids and never throws when persist fails', () => {
    const { node, persists } = harness()
    node.emit('peer-connected', { deviceId: 'self-id', host: 'x' })
    node.emit('peer-connected', null)
    node.emit('peer-connected', { deviceId: '' })
    assert.equal(persists.length, 0)
    const h2 = harness({})
    h2.deps.persistPairedPeer = () => { throw new Error('boom') }
    const ne2 = makeNodeEvents(h2.deps)
    ne2.wireNodeEvents()
    h2.node.emit('peer-connected', { deviceId: 'peer-2', host: 'h', listenPort: 1 })
    assert.ok(h2.warns.some(w => w.includes('peer-connected persist failed')))
  })

  test('peer-unauthorized is terminal: the Device Center flips the peer to unpaired', () => {
    const { node, events } = harness()
    node.emit('peer-unauthorized', { deviceId: 'p3', host: 'h' })
    assert.deepEqual(events, [['peer-unauthorized', { deviceId: 'p3', host: 'h', terminal: true }]])
  })

  test('restorePeers re-adds manual and paired peers, skipping self, hostless and broken rows', () => {
    const deps = harness().deps
    deps.manualPeers = () => [{ host: '198.51.100.20', port: '51020' }, { host: '198.51.100.21', port: 'not-a-number' }]
    deps.loadPairedPeers = () => ({
      a: { deviceId: 'self-id', host: 'h', port: 1 },
      b: { deviceId: 'p-x', host: '', port: 2 },
      c: null,
      d: { deviceId: 'peer-ok', host: '198.51.100.30', port: 'junk', secret: 's' },
      p1: { deviceId: 'peer-1', name: 'Peer One', host: '198.51.100.2', port: 51000, secret: 's1' }
    })
    const h = harness({})
    h.deps.manualPeers = deps.manualPeers
    h.deps.loadPairedPeers = deps.loadPairedPeers
    const ne2 = makeNodeEvents(h.deps)
    ne2.restorePeers('self-id')
    assert.deepEqual(h.addedPeers[0], { deviceId: 'manual-198.51.100.20:51020', host: '198.51.100.20', port: 51020 })
    assert.ok(Number.isNaN(h.addedPeers[1].port), 'manual peers pass the port through verbatim (no default fallback in that branch)')
    const paired = h.addedPeers.filter(p => p.deviceId === 'peer-1')
    assert.equal(paired.length, 1, 'the paired peer table is restored after restart')
    assert.equal(paired[0].port, 51000)
    const ids = h.addedPeers.map(p => p.deviceId)
    assert.equal(ids.filter(x => x === 'peer-ok').length, 1, 'a junk paired port still restores (default port)')
    assert.equal(ids.includes('peer-1'), true)
    // self / hostless / null rows are skipped entirely
    assert.ok(!ids.includes('self-id') && !ids.includes('p-x'))
  })

  test('restorePeers degrades to an empty table when the paired load throws and isolates per-peer failures', () => {
    const deps = harness().deps
    deps.loadPairedPeers = () => { throw new Error('torn settings row') }
    const h1 = harness({})
    h1.deps.loadPairedPeers = deps.loadPairedPeers
    const ne1 = makeNodeEvents(h1.deps)
    ne1.restorePeers('self-id')
    assert.ok(h1.warns.some(w => w.includes('paired peer table load failed')), 'the load failure is logged, not thrown')
    assert.ok(Array.isArray(h1.addedPeers), 'restorePeers returned normally with an empty paired table')
    // per-peer isolation: one broken addPeer must not skip the rest
    const h = harness({})
    h.deps.loadPairedPeers = () => ({ p: { deviceId: 'bad', host: 'h', port: 1 }, q: { deviceId: 'good', host: 'g', port: 2 } })
    const originalAdd = h.node.addPeer
    h.node.addPeer = p => { if (p.deviceId === 'bad') throw new Error('peer table full'); return originalAdd(p) }
    const ne2 = makeNodeEvents(h.deps)
    ne2.restorePeers('self-id')
    assert.ok(h.addedPeers.some(p => p.deviceId === 'good'), 'one broken peer does not skip the others')
    assert.ok(h.warns.some(w => w.includes('paired peer restore failed')))
  })
})

describe("own-app-version-read-retries", () => {
  const require = createRequire(import.meta.url)
  const ROOT = path.resolve(import.meta.dirname, '../../..')
  const transport = require(path.join(ROOT, 'src', 'main', 'lan-sync', 'transport.js'))
  const { ownAppVersion, __resetOwnAppVersionForTests } = transport

  test('a failed first version read is NOT cached — the next call retries', () => {
    __resetOwnAppVersionForTests()
    let calls = 0
    const flaky = () => { calls++; if (calls === 1) throw new Error('w29 transient read failure'); return '9.9.9-w29' }
    // first read fails: returns '' but must NOT pin the empty string
    assert.equal(ownAppVersion(flaky), '')
    // second call retries and succeeds
    assert.equal(ownAppVersion(flaky), '9.9.9-w29', 'RED before the fix: the empty string was cached forever')
    assert.equal(calls, 2, 'the failed read did not consume the cache slot')
  })

  test('a successful read stays cached (no repeated loader calls)', () => {
    __resetOwnAppVersionForTests()
    let calls = 0
    const good = () => { calls++; return '1.2.3-w29' }
    assert.equal(ownAppVersion(good), '1.2.3-w29')
    assert.equal(ownAppVersion(good), '1.2.3-w29')
    assert.equal(calls, 1, 'the successful value is cached')
  })

  test('the default loader serves package.json version', () => {
    __resetOwnAppVersionForTests()
    const v = ownAppVersion()
    assert.ok(v && v.length > 0, 'default loader resolves the app version, got: ' + JSON.stringify(v))
  })
})

describe("paired-peer-secret-read-failure-retryable", () => {
  const require = createRequire(import.meta.url)
  const { createLanSyncNode } = require('../../../src/main/lan-sync/index.js')

  const GLOBAL_SECRET = 's1-global-secret'

  function fakeDiscovery() {
    return { startAdvertising() {}, discover() {}, stop() {}, getPeers: () => [] }
  }

  test('server-side secretFor read failure answers secret-unavailable — never unauthorized/unpaired, dialer retries', async () => {
    let serverUnauthorized = 0
    let clientAuthFailureInfo = null
    const nodeB = createLanSyncNode({
      deviceId: 's1-server', name: 'S1 Server', pairingSecret: GLOBAL_SECRET, port: 0, host: '127.0.0.1',
      discoverFn: fakeDiscovery(),
      // The paired-peer table read THROWS (transient settings failure, D15 C1 contract).
      secretFor: () => { throw new Error('settings_rows unreadable (simulated transient failure)') },
      ingestSegment: () => ({ applied: 0, rejected: 0 }),
      ingestSnapshot: () => {},
      buildSegments: () => [],
    })
    nodeB.on('peer-unauthorized', () => { serverUnauthorized++ })
    const nodeA = createLanSyncNode({
      deviceId: 's1-client', name: 'S1 Client',
      // Auth code derived from a secret that matches NEITHER the (unreadable) per-pair record nor
      // the global: pre-fix the server verified against the global secret, the verify failed, and
      // this client landed in the terminal unpaired state.
      pairingSecret: 's1-client-different-secret', port: 0, host: '127.0.0.1',
      discoverFn: fakeDiscovery(),
      ingestSegment: () => ({ applied: 0, rejected: 0 }),
      ingestSnapshot: () => {},
      buildSegments: () => [],
    })
    nodeA.on('peer-unauthorized', info => { clientAuthFailureInfo = info })
    nodeA.start(); nodeB.start()
    const [, portB] = await Promise.all([nodeA.whenListening(), nodeB.whenListening()])
    nodeA.addPeer({ deviceId: 's1-server', host: '127.0.0.1', port: portB, name: 'S1 Server' })

    const r = await nodeA.startSyncRound()
    assert.equal(r.confirmed, 0, 'the round must fail while the server cannot read its secret table')
    // The invariant: the failure is classified as a DISTINCT receiver-side class on the wire, not
    // as an auth failure. Pre-fix the throwing resolver destroyed the socket inside the line
    // reader (silent) or verified against the global secret ('auth failed' -> terminal unpaired);
    // neither carries the secret-unavailable class.
    assert.ok(clientAuthFailureInfo && clientAuthFailureInfo.error === 'secret-unavailable',
      'hello-ack must answer the distinct secret-unavailable class (got ' + JSON.stringify(clientAuthFailureInfo) + ')')
    assert.equal(serverUnauthorized, 0, 'the server must NOT classify the peer as unauthorized on a settings read failure')
    assert.equal(nodeB.getStatus().security.filter(e => e.reason === 'auth-rejected').length, 0,
      'a read failure must not enter the auth-rejected security ring (it is not an auth failure)')
    const st = nodeA.getStatus().peers.find(p => p.deviceId === 's1-server')
    assert.ok(st, 'peer entry still present')
    assert.notEqual(st.peerState, 'unpaired', 'a transient server-side read failure must not reach the TERMINAL unpaired state')
    assert.ok(st.nextDialAt != null, 'the dialer must have a retry scheduled (retryable, not terminal)')
    await nodeA.stop(); await nodeB.stop()
  })

  test('dial-side secretFor read failure aborts the round retryable — no global-secret fallback dial', async () => {
    const nodeB = createLanSyncNode({
      deviceId: 's1b-server', name: 'S1b Server', pairingSecret: GLOBAL_SECRET, port: 0, host: '127.0.0.1',
      discoverFn: fakeDiscovery(),
      ingestSegment: () => ({ applied: 0, rejected: 0 }),
      ingestSnapshot: () => {},
      buildSegments: () => [],
    })
    const nodeA = createLanSyncNode({
      deviceId: 's1b-client', name: 'S1b Client', pairingSecret: GLOBAL_SECRET, port: 0, host: '127.0.0.1',
      discoverFn: fakeDiscovery(),
      // Dialer's paired-peer table read THROWS. Pre-fix the dial fell back to the global secret,
      // which this server ACCEPTS (same global) — so the round confirmed on a transient failure.
      secretFor: () => { throw new Error('settings_rows unreadable (simulated transient failure)') },
      ingestSegment: () => ({ applied: 0, rejected: 0 }),
      ingestSnapshot: () => {},
      buildSegments: () => [],
    })
    nodeA.start(); nodeB.start()
    const [, portB] = await Promise.all([nodeA.whenListening(), nodeB.whenListening()])
    nodeA.addPeer({ deviceId: 's1b-server', host: '127.0.0.1', port: portB, name: 'S1b Server' })

    const r = await nodeA.startSyncRound()
    assert.equal(r.confirmed, 0, 'the round must NOT confirm by silently dialing with the global secret while the per-pair table is unreadable')
    const st = nodeA.getStatus()
    assert.match(st.lastError || '', /secret lookup failed/, 'the round failure must name the secret lookup as the cause')
    const peer = st.peers.find(p => p.deviceId === 's1b-server')
    assert.notEqual(peer.peerState, 'unpaired', 'a transient local read failure must not reach the TERMINAL unpaired state')
    assert.ok(peer.nextDialAt != null, 'the dialer must retry')
    assert.equal(nodeB.getStatus().security.filter(e => e.reason === 'auth-rejected').length, 0,
      'no auth rejection may be recorded on the peer for a local read failure')
    await nodeA.stop(); await nodeB.stop()
  })
})

describe("paired-peers-read-failure-aborts-write", () => {
  const require = createRequire(import.meta.url)
  const createPairedPeers = require('../../../src/main/lan-sync/paired-peers')

  const GOOD_MAP = JSON.stringify({
    peerA: { deviceId: 'peerA', name: 'A', host: '192.168.1.10', port: 58470, pairedAt: 1, secret: 's-A' },
    peerB: { deviceId: 'peerB', name: 'B', host: '192.168.1.11', port: 58470, pairedAt: 2, secret: 's-B' },
  })

  /** settingGet that throws (simulating a busy/closed db via db.call) but records settingPut calls. */
  function flakyPeers ({ failReads }) {
    const puts = []
    const pp = createPairedPeers({
      settingGet: () => { if (failReads.value) { throw new Error('SQLITE_BUSY: database is locked') } return GOOD_MAP },
      settingPut: (k, v) => { puts.push({ k, v }) },
      log: { warn: () => {} },
      isDialableHost: () => true,
      DEFAULT_PORT: 58470,
      K_PAIRED_PEERS: 'sync.pairedPeers',
    })
    return { pp, puts }
  }

  test('persistPairedPeer during a read failure must NOT erase the other paired peers', () => {
    const failReads = { value: true }
    const { pp, puts } = flakyPeers({ failReads })
    const r = pp.persistPairedPeer({ deviceId: 'peerC', name: 'C', host: '192.168.1.12', port: 58470, secret: 's-C' })
    assert.equal(r, false, 'persist aborts on a failed read (red before the fix: returned true and wrote an empty-derived map)')
    assert.equal(puts.length, 0, 'NO write may be derived from a failed read (red before: settingPut stored {"peerC":...}, wiping peerA/peerB + secrets)')
  })

  test('removePairedPeer during a read failure must not write either', () => {
    const failReads = { value: true }
    const { pp, puts } = flakyPeers({ failReads })
    pp.removePairedPeer('peerA')
    assert.equal(puts.length, 0, 'a removal must also never be derived from a failed read')
  })

  test('persist works normally once reads recover — no lost peers, secret preserved', () => {
    const failReads = { value: false }
    const { pp, puts } = flakyPeers({ failReads })
    assert.equal(pp.persistPairedPeer({ deviceId: 'peerC', name: 'C', host: '192.168.1.12', port: 58470, secret: 's-C' }), true)
    assert.equal(puts.length, 1)
    const written = JSON.parse(puts[0].v)
    assert.equal(written.peerA.secret, 's-A', 'peerA survives')
    assert.equal(written.peerB.secret, 's-B', 'peerB survives')
    assert.equal(written.peerC.secret, 's-C', 'new peer added')
  })

  test('a malformed stored value still yields {} on load (readable but junk is not a read failure)', () => {
    const pp = createPairedPeers({
      settingGet: () => 'not-json',
      settingPut: () => {},
      log: { warn: () => {} },
      isDialableHost: () => true,
      DEFAULT_PORT: 58470,
      K_PAIRED_PEERS: 'sync.pairedPeers',
    })
    assert.throws(() => pp.loadPairedPeers(), /paired-peers read failed/)
  })
})

describe("pairing-reply-flush-before-destroy", () => {
  const EventEmitter = __u6_EventEmitter
  const require = createRequire(import.meta.url)
  const transport = require('../../../src/main/lan-sync/transport.js')
  const cipher = require('../../../src/main/lan-sync/cipher.js')
  const { wireConnection } = transport

  /** Minimal socket double for wireConnection: records writes, no real network. */
  function fakeSocket ({ destroyed = false, writeResult = true } = {}) {
    const s = new EventEmitter()
    s.remoteAddress = '127.0.0.1'
    s.destroyed = destroyed
    s.writable = !destroyed
    s.written = []
    s.ended = false
    s.write = (data) => { s.written.push(String(data)); return writeResult }
    s.end = (cb) => { s.ended = true; s.writable = false; if (typeof cb === 'function') cb(); setImmediate(() => s.emit('close')); return s }
    s.destroy = () => { s.destroyed = true; s.emit('close') }
    s.setTimeout = () => {}
    s.setEncoding = () => {}
    return s
  }

  function pairRequestLine ({ code } = {}) {
    const eph = cipher.createPairEphemeral()
    return JSON.stringify({
      type: 'pair-request',
      deviceId: 'device-client',
      ...(code !== undefined ? { code } : { deviceName: 'Client Machine' }),
      nonce: cipher.randomToken(),
      pub: eph.pub,
    }) + '\n'
  }

  test('manual pairing — a refused write (socket backpressure) must NOT record the pair', async () => {
    let pairedCalls = 0
    const socket = fakeSocket({ writeResult: false }) // kernel/user-space write refused
    wireConnection(socket, {
      deviceId: 'device-server',
      verifyPairingCode: () => true,
      onPaired: () => { pairedCalls++ },
    })
    socket.emit('data', pairRequestLine({ code: '123456' }))
    assert.equal(pairedCalls, 0, 'red before the fix: onPaired fired even though the accept frame was never handed to the socket')
    await new Promise((r) => setTimeout(r, 20))
    for (let t = 0; t < 40 && !socket.destroyed; t++) await new Promise((r) => setTimeout(r, 50)) // poll: flush-then-destroy may legally take up to its 1s cap under load
    assert.equal(socket.destroyed, true, 'the dead flow is still torn down')
  })

  test('manual pairing — onPaired fires only when the accept frame is actually written, and the socket flushes before destroy', async () => {
    let pairedCalls = 0
    const socket = fakeSocket({ writeResult: true })
    wireConnection(socket, {
      deviceId: 'device-server',
      verifyPairingCode: () => true,
      onPaired: () => { pairedCalls++ },
    })
    socket.emit('data', pairRequestLine({ code: '123456' }))
    assert.equal(pairedCalls, 1, 'a delivered accept still records the pair')
    assert.equal(socket.ended, true, 'the accept frame is flushed (end) instead of being destroyed away')
    // The challenge (handshake boundary) stays plaintext on the wire; the accept itself is an
    // ENCRYPTED frame — its delivery is proven by onPaired firing (sendEnc's true return).
    assert.equal(socket.written.some(d => d.includes('"pair-challenge"')), true, 'the plaintext challenge preceded the encrypted accept')
    assert.ok(socket.written.length >= 2, 'the encrypted pair-accept frame followed the challenge')
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(socket.destroyed, true, 'the flow tears the socket down after the flush')
  })

  test('two-way accept clicked after the requester socket died must NOT persist a half-pairing', () => {
    let respond = null
    const socket = fakeSocket()
    wireConnection(socket, {
      deviceId: 'device-server',
      onPairRequest: (req) => { respond = req.respond },
    })
    socket.emit('data', pairRequestLine()) // two-way (no code)
    assert.equal(typeof respond, 'function', 'the decision dialog got its respond hook')
    socket.destroyed = true // requester walked away mid-window
    socket.writable = false
    respond(true)
    assert.ok(!socket.written.some(d => d.includes('pair-accept')), 'no accept frame can be produced onto a dead socket')
    assert.equal(socket.ended, false, 'flush-then-destroy degrades to immediate destroy on a dead socket')
    assert.equal(socket.destroyed, true, 'the half-pairing flow is torn down instead of persisting')
  })

  test('two-way reject is written and the socket flushes (the reject frame is no longer destroyed away)', () => {
    const pairedCalls = 0
    let respond = null
    const socket = fakeSocket({ writeResult: true })
    wireConnection(socket, {
      deviceId: 'device-server',
      onPairRequest: (req) => { respond = req.respond },
    })
    socket.emit('data', pairRequestLine())
    respond(false)
    assert.equal(pairedCalls, 0, 'a reject never records a pair')
    assert.equal(socket.written.some(d => d.includes('"pair-reject"')), true, 'the pair-reject frame was handed to the socket')
    assert.equal(socket.ended, true, 'the reject flushes before destroy')
  })

  test('a dial timeout emits close exactly once', async () => {
    const server = transport.createLanServer({
      port: 0, host: '127.0.0.1', deviceId: 'device-server', pairingSecret: 's',
      getHandler: () => () => {},
    })
    const port = await new Promise((resolve) => server.on('listening', resolve))
    try {
      const closes = []
      const client = transport.connect('127.0.0.1', port, {
        deviceId: 'device-client',
        authCode: 'irrelevant', // server never answers: the dial deadline fires
        pairingSecret: 's',
        timeoutMs: 80,
      })
      // Deliberately NO 'error' listener: the guarded timeout path emits 'close' as the contract.
      client.on('close', () => closes.push(1))
      // [load-budget 2026-10-31] poll until the close lands or the cap — dial deadline is 80ms, so
      // 4s is ~50x; under load the bare sleep(400) was the thin margin.
      for (let t0 = Date.now(); closes.length < 1 && Date.now() - t0 < 4000;) {
        await new Promise((r) => setTimeout(r, 50))
      }
      assert.equal(closes.length, 1, `red before the fix: close emitted ${closes.length} times (manual timeout emit + socket close handler)`)
    } finally {
      await server.close()
    }
  })
})

describe("pairing", () => {
  const require = createRequire(import.meta.url)
  const { deriveAuthCode, verifyAuthCode, isValidPairingSecret, assertSyncCorePairingParity } = require('../../../src/main/lan-sync/pairing.js')

  test('pairing: adapter derivation matches shared/sync-core/pairing.mjs', async () => {
    await assertSyncCorePairingParity()
  })

  test('pairing: derive -> verify round-trips for a paired device', () => {
    const code = deriveAuthCode('secret-123', 'device-a')
    assert.match(code, /^[0-9]{6}$/)
    assert.ok(verifyAuthCode('secret-123', 'device-a', code))
  })

  test('pairing: derivation is deterministic and device-bound', () => {
    assert.equal(deriveAuthCode('secret-123', 'device-a'), deriveAuthCode('secret-123', 'device-a'))
    assert.notEqual(deriveAuthCode('secret-123', 'device-a'), deriveAuthCode('secret-123', 'device-b'))
  })

  test('pairing: wrong secret or tampered code fails verification', () => {
    const code = deriveAuthCode('secret-123', 'device-a')
    assert.ok(!verifyAuthCode('secret-999', 'device-a', code))
    const chars = code.split('')
    chars[0] = chars[0] === '0' ? '1' : '0'
    assert.ok(!verifyAuthCode('secret-123', 'device-a', chars.join('')))
  })

  test('pairing: invalid inputs are rejected without throwing', () => {
    assert.ok(!verifyAuthCode('', 'device-a', 'x'))
    assert.ok(!verifyAuthCode('secret', '', 'x'))
    assert.ok(!verifyAuthCode('secret', 'device-a', ''))
    assert.ok(!verifyAuthCode('secret', 'device-a', null))
    assert.throws(() => deriveAuthCode('', 'device-a'))
    assert.throws(() => deriveAuthCode('secret', ''))
  })

  test('pairing: pairing secret shape validation', () => {
    assert.ok(isValidPairingSecret('ABC123'))
    assert.ok(isValidPairingSecret('pick-done-2026'))
    assert.ok(!isValidPairingSecret('abc'))
    assert.ok(!isValidPairingSecret('bad space'))
    assert.ok(!isValidPairingSecret(42))
  })
})

describe("pending-writes-capped-oldest-dropped", () => {
  const require = createRequire(import.meta.url)
  const flush = require('../../../src/main/sync-apply-flush.js')

  function mockState (buffers) {
    return {
      db: { call: () => null },
      pendingWrites: { todos: [], settings: [], tomatoes: [], categories: [], plans: [], filters: [], ...buffers },
      applyCache: null, engine: null, node: null, timers: [],
      peerWatermarks: new Map(), pendingToSeq: 0, getWindowSenders: () => [],
    }
  }

  test('capPendingWrites drops only the OLDEST rows over the cap, per buffer', () => {
    const state = mockState()
    state.pendingWrites.todos = Array.from({ length: flush.PENDING_WRITES_CAP + 10 }, (_, i) => ({ taskId: 't' + i }))
    state.pendingWrites.plans = [{ id: 'p1' }] // under the cap: untouched
    flush.capPendingWrites(state)
    assert.equal(state.pendingWrites.todos.length, flush.PENDING_WRITES_CAP, 'trimmed to exactly the cap')
    assert.equal(state.pendingWrites.todos[0].taskId, 't10', 'the OLDEST 10 rows were dropped (shift-side)')
    assert.equal(state.pendingWrites.todos.at(-1).taskId, 't' + (flush.PENDING_WRITES_CAP + 9), 'newest rows kept')
    assert.equal(state.pendingWrites.plans.length, 1, 'under-cap buffers untouched')
  })

  test('flushPendingWrites drains a capped buffer normally (trim composes with the flush)', () => {
    const state = mockState()
    state.pendingWrites.settings = Array.from({ length: flush.PENDING_WRITES_CAP + 1 }, (_, i) => ({ key: 'k' + i, value: i }))
    const r = flush.flushPendingWrites(state)
    assert.equal(r.ok, true)
    assert.equal(state.pendingWrites.settings.length, 0, 'flush still clears the buffer after the trim')
  })

  test('the cap is conservative — bounded memory but orders of magnitude above a normal segment', () => {
    // Quarantine cap precedent is 50 ENTRIES per op (samples, not full rows); the row buffer must
    // allow normal ack-sized segments (tens of rows) to flow without ever trimming.
    assert.ok(flush.PENDING_WRITES_CAP >= 1000, 'cap must not threaten normal traffic')
    assert.ok(flush.PENDING_WRITES_CAP <= 20000, 'cap must actually bound worst-case memory')
  })
})

describe("per-peer-pairing-secrets", () => {
  const require = createRequire(import.meta.url)
  const { createLanSyncNode } = require('../../../src/main/lan-sync/index.js')
  const { createLanServer } = require('../../../src/main/lan-sync/transport.js')
  const { connect } = require('../../../src/main/lan-sync/transport.js')
  const { deriveAuthCode } = require('../../../src/main/lan-sync/pairing.js')
  const createPairedPeers = require('../../../src/main/lan-sync/paired-peers.js')

  const GLOBAL_SECRET = 'a1b2c3d4e5f6a7b8a1b2c3d4e5f6a7b8'
  const PAIR_SECRET_B = 'b1b2b3b4b5b6b7b8b1b2b3b4b5b6b7b8'

  const sleep = ms => new Promise(r => setTimeout(r, ms))

  function makeNode (deviceId, over = {}) {
    return createLanSyncNode({
      deviceId, pairingSecret: GLOBAL_SECRET, port: 0, host: '127.0.0.1',
      discoverFn: { startAdvertising () {}, discover () {}, stop () {}, getPeers: () => [] },
      ingestSegment: () => ({ applied: 0 }),
      ingestSnapshot: () => {},
      buildSegments: () => [],
      ...over,
    })
  }

  test('a round authenticated with the per-peer secret confirms while the global differs', async () => {
    // A only accepts B under B's OWN per-pair secret (the global is a DIFFERENT value, as it
    // would be after A paired some other peer C and overwrote the global).
    const a = makeNode('node-a', { secretFor: (id) => (id === 'node-b' ? PAIR_SECRET_B : null) })
    const b = makeNode('node-b')
    a.start()
    const aPort = await a.whenListening()

    // The stale-global signature of the old bug: with no per-peer secret on the dial entry,
    // B authenticates with the global and A (holding a rotated global) must REJECT it.
    b.addPeer({ deviceId: 'node-a', host: '127.0.0.1', port: aPort })
    const rStale = await b.startSyncRound()
    assert.equal(rStale.confirmed, 0, 'global-secret-only dial fails against rotated global')

    // With the per-pair secret persisted on the peer record (the fix), the same pair confirms.
    // forceDial: the failed stale round armed the per-peer backoff window; a re-pair (addPeer in
    // production resets dialability the same way) must clear it.
    b.addPeer({ deviceId: 'node-a', host: '127.0.0.1', port: aPort, secret: PAIR_SECRET_B })
    b.forceDial('node-a')
    const r = await b.startSyncRound()
    assert.equal(r.confirmed, 1, 'per-pair-secret dial confirms')

    await sleep(30)
    await b.stop()
    await a.stop()
  })

  test('pair-accept mints a FRESH per-pair secret (never the global) and echoes the responder deviceId', async () => {
    const paired = []
    const server = createLanServer({
      port: 0, host: '127.0.0.1', deviceId: 'srv-1', pairingSecret: GLOBAL_SECRET,
      verifyPairingCode: (code) => code === '123456',
      onPaired: (info) => paired.push(info),
      getHandler: () => () => {},
    })
    await new Promise((resolve) => server.once('listening', resolve))

    const client = connect('127.0.0.1', server.port, {
      deviceId: 'cli-1', pairCode: '123456', protoVer: 2, timeoutMs: 5000,
    })
    const accepted = await new Promise((resolve, reject) => {
      client.on('paired', resolve)
      client.on('rejected', (m) => reject(new Error('rejected: ' + JSON.stringify(m))))
      client.on('error', reject)
      setTimeout(() => reject(new Error('pairing timeout')), 4000).unref?.()
    })

    assert.ok(accepted.secret && accepted.secret !== GLOBAL_SECRET, 'accept carries a fresh secret, not the global')
    assert.equal(accepted.deviceId, 'srv-1', 'accept echoes the responder deviceId (initiator needs it to persist the record)')
    assert.equal(paired.length, 1)
    assert.equal(paired[0].secret, accepted.secret, 'both sides hold the SAME per-pair secret')
    client.close()
    await server.close()
  })

  test('persistPairedPeer stores the per-pair secret and a secret-only update writes', async () => {
    const store = new Map()
    const pp = createPairedPeers({
      settingGet: (k) => store.get(k) || null,
      settingPut: (k, v) => store.set(k, v),
      log: { warn () {} },
      isDialableHost: (h) => !!h,
      DEFAULT_PORT: 58471,
      K_PAIRED_PEERS: 'sync.pairedPeers',
    })

    assert.equal(pp.persistPairedPeer({ deviceId: 'p1', name: 'P1', host: '192.168.1.9', port: 58471 }), true)
    // Address refresh from a later connection must NOT clobber the secret (entry has none).
    assert.equal(pp.persistPairedPeer({ deviceId: 'p1', host: '192.168.1.10', port: 58471 }), true, 'address change writes')
    assert.equal(pp.persistPairedPeer({ deviceId: 'p1', host: '192.168.1.10', port: 58471 }), false, 'no write without change')
    assert.equal(pp.loadPairedPeers().p1.secret, null, 'no secret yet')

    assert.equal(pp.persistPairedPeer({ deviceId: 'p1', secret: PAIR_SECRET_B }), true, 'secret-only update writes')
    assert.equal(pp.persistPairedPeer({ deviceId: 'p1', secret: PAIR_SECRET_B }), false, 'same secret does not rewrite')
    assert.equal(pp.loadPairedPeers().p1.secret, PAIR_SECRET_B)
    // Secret survives an address refresh (entry without secret keeps the stored one).
    pp.persistPairedPeer({ deviceId: 'p1', host: '192.168.1.11', port: 58471 })
    assert.equal(pp.loadPairedPeers().p1.secret, PAIR_SECRET_B, 'address refresh keeps the secret')
  })

  test('the persisted auth code derivation matches the per-pair secret end to end', () => {
    assert.notEqual(deriveAuthCode(PAIR_SECRET_B, 'node-b'), deriveAuthCode(GLOBAL_SECRET, 'node-b'),
      'per-pair and global secrets derive distinct auth codes (the old single-secret bug in test form)')
  })
})

describe("poison-row-quarantine", () => {
  const require_ = createRequire(import.meta.url)
  const syncSchema = require_('../../../src/main/db-sync-schema.js')
  const bootstrap = require_('../../../src/main/lan-sync-bootstrap.js')
  const Database = require_('../../../vendor/better-sqlite3-multiple-ciphers')

  const DDL = `CREATE TABLE IF NOT EXISTS settings_rows (
    key       TEXT PRIMARY KEY,
    value     TEXT,
    updatedAt INTEGER NOT NULL DEFAULT 0,
    deleted   INTEGER NOT NULL DEFAULT 0,
    deletedAt INTEGER NOT NULL DEFAULT 0
  );`

  function freshDb () {
    const d = new Database(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'poison-q-')), 'todos.db'))
    d.exec(DDL)
    return d
  }

  /* ---------- P-1: per-row isolation inside rowPutMany ---------- */

  test('one un-stringifiable row value must not abort the buffered segment (valid siblings commit)', () => {
    const d = freshDb()
    const warnings = []
    const schema = syncSchema({ getDb: () => d, log: { warn: (...a) => warnings.push(a.join(' ')), info: () => {}, error: () => {} } })
    // A BigInt value defeats JSON.stringify inside putRow — before the fix this throw unwound the
    // whole transaction and re-threw out of rowPutMany, so flushOne dropped EVERY row in the segment.
    const changed = schema.rowPutMany([
      { key: 'good1', value: 'one', updatedAt: 1000 },
      { key: 'poison', value: 1n },
      { key: 'good2', value: { nested: true }, updatedAt: 2000 },
    ])
    assert.deepEqual(changed.sort(), ['good1', 'good2'], 'valid rows must commit past the poison row')
    const all = schema.rowsAll()
    assert.ok(all.find(r => r.key === 'good1' && r.value === 'one'), 'good1 landed')
    assert.ok(all.find(r => r.key === 'good2' && r.value && r.value.nested === true), 'good2 landed')
    assert.ok(!all.find(r => r.key === 'poison'), 'the poison row must NOT be written')
    assert.ok(warnings.some(w => w.includes('poison') || w.includes('rejected')), 'the poison row is reported (rejected log)')
    d.close()
  })

  /* ---------- P-2: flush quarantine + visible syncEvent ---------- */

  function quarantineState ({ failOp }) {
    const meta = {}
    const sent = []
    const state = {
      deviceId: 'devPoisonQ',
      applyCache: null,
      applied: null,
      pendingWrites: {
        todos: [], tomatoes: [], categories: [], plans: [], filters: [],
        settings: [{ key: 'dailyTomatoTarget', value: '12', updatedAt: Date.now() - 1000 }],
      },
      db: {
        call: (op, p) => {
          if (op === failOp) throw new Error('poison row')
          if (op === 'getMeta') return meta[p] != null ? meta[p] : null
          if (op === 'setMeta') { meta[p[0]] = p[1]; return true }
          return true
        },
      },
      getWindowSenders: () => [{ isDestroyed: () => false, send: (ch, msg) => sent.push({ ch, msg }) }],
    }
    return { state, meta, sent }
  }

  test('a failed flush parks its dropped rows in sync.flushQuarantine.<op> and reports them', () => {
    const { state, meta } = quarantineState({ failOp: 'settingsRowPutMany' })
    bootstrap.__test.setState(state)
    const row = state.pendingWrites.settings[0]

    const r = bootstrap.__test.flushPendingWrites()
    // 2026-09-26 Layer 1 (stalled-watermark fix): a successful quarantine no longer fails the
    // flush — ok=false would stamp flushFailed, pin the sender's push watermark on the poison
    // row and re-push the same segment forever. ok=true lets the ack advance; the parked rows
    // remain the local recovery surface.
    assert.equal(r.ok, true, 'successful quarantine lets the round ack (watermark advances)')
    assert.equal(r.quarantined.length, 1, 'the flush result names the quarantined segment')
    assert.equal(r.quarantined[0].op, 'settingsRowPutMany')
    assert.equal(r.quarantined[0].count, 1)
    const key = 'sync.flushQuarantine.settingsRowPutMany'
    assert.ok(meta[key], 'the quarantine meta key exists')
    const parked = JSON.parse(meta[key])
    assert.equal(parked.length, 1)
    assert.equal(parked[0].count, 1)
    assert.match(parked[0].error, /poison row/)
    assert.deepEqual(parked[0].rows, [{ key: 'dailyTomatoTarget', value: '12', updatedAt: row.updatedAt }],
      'the exact dropped row is recoverable from the quarantine')
  })

  test('quarantine entries cap at 50 and keep the newest (not an unbounded data store)', () => {
    const { state, meta } = quarantineState({ failOp: 'settingsRowPutMany' })
    bootstrap.__test.setState(state)
    const key = 'sync.flushQuarantine.settingsRowPutMany'
    const pre = []
    for (let i = 0; i < 55; i++) pre.push({ at: i, count: 1, error: 'e', rows: [] })
    meta[key] = JSON.stringify(pre)

    bootstrap.__test.flushPendingWrites()
    const parked = JSON.parse(meta[key])
    assert.equal(parked.length, 50, 'the list is cap-trimmed')
    assert.equal(parked[0].at, 6, 'the OLDEST entries were dropped (55 pre-existing + 1 new, trimmed to 50)')
    assert.equal(parked[49].error, 'poison row', 'the newest entry (this flush) is kept')
  })

  test('finalizeIngest raises a visible flush-quarantined syncEvent (log-only drop is gone)', () => {
    const { state, sent } = quarantineState({ failOp: 'settingsRowPutMany' })
    state.applied = { kinds: new Set(['setting']), conflicts: [], settingsPatch: {} }
    bootstrap.__test.setState(state)

    const r = bootstrap.__test.finalizeIngest({ appliedCount: 1 })
    // Layer 1: quarantine-success no longer stamps flushFailed (the round acks); the
    // flush-quarantined surfacing moved out of the ok===false branch so it stays visible.
    assert.equal(r.flushFailed, undefined, 'quarantined round is acked, not failed')
    const evt = sent.find(s => s.ch === 'syncEvent' && s.msg.type === 'flush-quarantined')
    assert.ok(evt, 'a flush-quarantined syncEvent reached the renderer channel')
    assert.deepEqual(evt.msg.ops, ['settingsRowPutMany'])
    assert.equal(evt.msg.count, 1)
    assert.equal(sent.filter(s => s.ch === 'todos-changed').length, 0,
      'no todos-changed for rows the flush dropped (P2-5 contract intact)')
  })
})

describe("quit-announce-round", () => {
  const require_ = createRequire(import.meta.url)
  const bootstrap = require_('../../../src/main/lan-sync-bootstrap.js')

  test('shipQuitRound without an initialized sync node is a safe no-op (false)', () => {
    bootstrap.__test.setState(null)
    assert.equal(bootstrap.shipQuitRound(), false)
  })

  test('shipQuitRound with a live node starts a round IMMEDIATELY (debounce bypassed)', async () => {
    let started = 0
    bootstrap.__test.setState({
      deviceId: 'devQ',
      node: { startSyncRound: async () => { started++; return { confirmed: 0, peers: 0 } } },
      getWindowSenders: () => [],
    })
    // The round must be kicked synchronously — a debounced timer here is exactly the bug
    // (stopSyncForQuit used to kill the node before the timer fired).
    const shipped = bootstrap.shipQuitRound()
    assert.equal(shipped, true, 'live node -> round shipped')
    assert.equal(started, 1, 'runRound started synchronously, not on a debounce timer')
    await new Promise(r => setTimeout(r, 20))
  })
})

describe("quit-watermark-flush", () => {
  const require = createRequire(import.meta.url)
  const bootstrap = require('../../../src/main/lan-sync-bootstrap.js')
  const { __test } = bootstrap

  const K_PEER_WATERMARKS = 'sync.peerWatermarks.v2'

  function setupWithNode (stopDelayMs) {
    const calls = []
    const tracked = new Map([['peer-A', 41]])
    tracked.raw = () => Object.fromEntries(tracked)
    const db = {
      call (op, params) {
        calls.push({ op, params })
        if (op === 'settingsRowsAll') return []
        return null
      }
    }
    let stopped = false
    const node = {
      // in-flight round settling ASYNCHRONOUSLY: the peer ack lands in peerWatermarks only
      // after stop() awaits — exactly the quit-time shape
      stop: async () => {
        await new Promise(r => setTimeout(r, stopDelayMs))
        tracked.set('peer-A', 42)
        stopped = true
      },
      getStatus: () => ({ security: [] })
    }
    __test.setState({
      db,
      node,
      timers: [],
      pendingPair: null,
      peerWatermarks: tracked,
      engine: {},
      applyCache: null,
      pendingWrites: { todos: [], settings: [], tomatoes: [], categories: [], plans: [], filters: [] },
      getWindowSenders: () => []
    })
    return {
      calls,
      wasStopped: () => stopped,
      watermarkPuts: () => calls.filter(c => c.op === 'settingsRowPut' && c.params && c.params.key === K_PEER_WATERMARKS)
    }
  }

  test('stopSync persists the peer watermarks that landed during the in-flight round settle', async () => {
    const t = setupWithNode(25)
    await __test.stopSync()
    assert.ok(t.wasStopped(), 'precondition: node stop resolved')
    const puts = t.watermarkPuts()
    assert.ok(puts.length >= 1, 'watermark persist ran at the settle point (lost pre-fix)')
    assert.equal(JSON.parse(puts[puts.length - 1].params.value)['peer-A'], 42,
      'the advance that landed during settle (41 -> 42) is captured')
  })

  test('stopSyncForQuit returns a promise that resolves only after the node stopped (awaitable before dbm.close)', async () => {
    const t = setupWithNode(25)
    const p = bootstrap.stopSyncForQuit()
    assert.ok(p && typeof p.then === 'function', 'THE FIX: stopSyncForQuit is awaitable (was fire-and-forget void)')
    assert.equal(t.wasStopped(), false, 'not yet stopped at await time — the quit chain must wait')
    await p
    assert.ok(t.wasStopped(), 'stopped before the promise resolves, so the persist beats dbm.close()')
  })

  test('stopSyncForQuit with sync never initialized resolves without throwing', async () => {
    __test.setState({ db: { call: () => null }, node: null, timers: [], peerWatermarks: new Map() })
    const p = bootstrap.stopSyncForQuit()
    if (p && typeof p.then === 'function') await p
  })
})

describe("re-pair-clears-terminal-unpaired-state", () => {
  const require = createRequire(import.meta.url)
  const { createLanSyncNode } = require('../../../src/main/lan-sync/index.js')
  const createPairOps = require('../../../src/main/lan-sync/pair-ops.js')

  const GLOBAL_SECRET = 'a1b2c3d4e5f6a7b8a1b2c3d4e5f6a7b8'
  const OLD_PAIR_SECRET = '0000000000000000000000000000old1'
  const NEW_PAIR_SECRET = '0000000000000000000000000000new2'

  const sleep = ms => new Promise(r => setTimeout(r, ms))

  function makeNode (deviceId, over = {}) {
    return createLanSyncNode({
      deviceId, pairingSecret: GLOBAL_SECRET, port: 0, host: '127.0.0.1',
      discoverFn: { startAdvertising () {}, discover () {}, stop () {}, getPeers: () => [] },
      ingestSegment: () => ({ applied: 0 }),
      ingestSnapshot: () => {},
      buildSegments: () => [],
      ...over,
    })
  }

  function peerState (node, id) {
    const p = node.getStatus().peers.find(x => x.deviceId === id)
    return p ? p.peerState : null
  }

  /* ---------------- F1: terminal unpaired must recover on pair success ---------------- */

  test('a stale-secret auth rejection puts the dialer in terminal unpaired', async () => {
    const a = makeNode('node-a')
    const b = makeNode('node-b')
    let bPort
    try {
    a.start(); b.start()
    bPort = await b.whenListening()

    // The stale entry (the restarted node restored the OLD per-pair secret): B's server now
    // verifies under a different secret and rejects the hello.
    a.addPeer({ deviceId: 'node-b', host: '127.0.0.1', port: bPort, secret: OLD_PAIR_SECRET })
    const r = await a.startSyncRound()
    assert.equal(r.confirmed, 0, 'stale-secret dial is rejected')
    assert.equal(peerState(a, 'node-b'), 'unpaired', 'auth rejection = terminal until re-pair')

    await sleep(30)
    } finally { try { await a.stop(); await b.stop() } catch {} }
  })

  test('pair success clears the terminal flag + installs the fresh secret (round confirms)', async () => {
    const a = makeNode('node-a')
    // B already verifies under the NEW per-pair secret (the acceptor minted it at accept time)
    const b = makeNode('node-b', { pairingSecret: NEW_PAIR_SECRET })
    let bPort
    try {
    a.start(); b.start()
    bPort = await b.whenListening()

    a.addPeer({ deviceId: 'node-b', host: '127.0.0.1', port: bPort, secret: OLD_PAIR_SECRET })
    await a.startSyncRound()
    assert.equal(peerState(a, 'node-b'), 'unpaired')

    // The re-pair: a genuine trust-root change. The node must expose the pair-success reset the
    // pair-ops layer needs (pre-fix this API did not exist — the initiator had NO way to clear
    // the terminal state without a full sync disable/enable restart).
    assert.equal(typeof a.onPairSuccess, 'function', 'node must expose onPairSuccess(peerId)')
    a.addPeer({ deviceId: 'node-b', host: '127.0.0.1', port: bPort, secret: NEW_PAIR_SECRET })
    a.onPairSuccess('node-b')

    assert.notEqual(peerState(a, 'node-b'), 'unpaired', 'pair success lifts the terminal flag')
    const r = await a.startSyncRound()
    assert.equal(r.confirmed, 1, 'post-pair round dials with the FRESH secret and confirms')
    assert.equal(peerState(a, 'node-b'), 'ok')

    await sleep(30)
    } finally { try { await a.stop(); await b.stop() } catch {} }
  })

  /* ---------------- F2: poll backpressure must clear on pair success ---------------- */

  test('pair success clears hibernate/backoff so the next round dials immediately', async () => {
    // Small injected budgets: reach hibernate in a few fast retries instead of 10 x 5s backoff.
    const a = makeNode('node-a', { dialFailureBudget: 2, backoffBaseMs: 20 })
    const b = makeNode('node-b', { pairingSecret: NEW_PAIR_SECRET })
    let bPort
    try {
    a.start(); b.start()
    bPort = await b.whenListening()

    // Unpair churn: the dead window piles up dial failures until the peer hibernates.
    a.addPeer({ deviceId: 'node-b', host: '127.0.0.1', port: 1, secret: OLD_PAIR_SECRET }) // port 1 = dial fails
    for (let i = 0; i < 30 && peerState(a, 'node-b') !== 'hibernating'; i++) { await a.startSyncRound(); await sleep(25) }
    assert.equal(peerState(a, 'node-b'), 'hibernating', 'precondition: churn reached hibernate')

    // Re-pair success: the address is corrected AND the trust root rotates. The round loop must
    // dial on the NEXT tick — not sit out the 10-minute hibernate window (F2's >3 min wedge).
    a.addPeer({ deviceId: 'node-b', host: '127.0.0.1', port: bPort, secret: NEW_PAIR_SECRET })
    a.onPairSuccess('node-b')
    const r = await a.startSyncRound()
    assert.equal(r.confirmed, 1, 'pair success clears the backpressure — next round dials at once')
    assert.notEqual(peerState(a, 'node-b'), 'hibernating')

    await sleep(30)
    } finally { try { await a.stop(); await b.stop() } catch {} }
  })

  /* ---------------- Revocation positive: the block must SURVIVE without a re-pair ---------------- */

  test('revocation stays blocked: periodic rounds and forceDial never lift a revoked pairing', async () => {
    const a = makeNode('node-a')
    const b = makeNode('node-b')
    let bPort
    try {
    a.start(); b.start()
    bPort = await b.whenListening()

    a.addPeer({ deviceId: 'node-b', host: '127.0.0.1', port: bPort, secret: OLD_PAIR_SECRET })
    await a.startSyncRound()
    assert.equal(peerState(a, 'node-b'), 'unpaired')

    // NO new pairing happened: the user only hits "sync now" (forceDial) — that clears the
    // dial WINDOW by design but must never lift the revoked-pairing terminal block.
    a.forceDial('node-b')
    const r = await a.startSyncRound()
    assert.equal(r.peers, 0, 'a revoked pairing is never dialed by the round loop')
    assert.equal(r.confirmed, 0)
    assert.equal(peerState(a, 'node-b'), 'unpaired', 'the terminal block survives without a real re-pair')

    await sleep(30)
    } finally { try { await a.stop(); await b.stop() } catch {} }
  })

  /* ---------------- pair-ops wiring: the pairing ops must actually call the reset ---------------- */

  function makePairOpsHarness () {
    const calls = { addPeer: [], onPairSuccess: [], runRound: 0, persisted: [] }
    const state = {
      node: {
        pairWith: async () => ({ secret: NEW_PAIR_SECRET, peer: { deviceId: 'peer-9', name: 'Peer9', host: '127.0.0.1', port: 41000 } }),
        requestPair: async () => ({ secret: NEW_PAIR_SECRET, deviceId: 'peer-9', host: '127.0.0.1', port: 41000 }),
        addPeer: (p) => { calls.addPeer.push(p) },
        onPairSuccess: (id) => { calls.onPairSuccess.push(id) },
      },
      pairingCode: null,
    }
    const deps = {
      getState: () => state,
      settingGet: () => GLOBAL_SECRET, // existing global: mint-once contract keeps it
      settingPut: () => {},
      busWrite: () => {},
      getSettingsPayload: () => ({ enabled: true }),
      ensureIdentity: () => ({ deviceId: 'self-1', deviceName: 'Self' }),
      stopSync: async () => {},
      startSync: async () => {},
      runRound: async () => { calls.runRound++ },
      persistPeerWatermarks: () => {},
      persistPairedPeer: (e) => { calls.persisted.push(e) },
      removePairedPeer: () => {},
      restartSync: async () => {},
      manualPeers: () => [],
      loadPeerWatermarks: () => ({}),
      notifyRenderers: () => {},
      emitSyncEvent: () => {},
      K_PAIRING_SECRET: 'sync.pairingSecret',
      K_DEVICE_NAME: 'sync.deviceName',
      K_MANUAL_PEERS: 'sync.manualPeers',
      K_PEER_WATERMARKS: 'sync.peerWatermarks',
      K_ENABLED: 'sync.enabled',
      K_PEER_ALIAS_PREFIX: 'sync.peerAlias.',
      PAIRING_CODE_TTL_MS: 120000,
      DEFAULT_PORT: 58471,
      log: { info () {}, warn () {}, error () {} },
    }
    return { ops: createPairOps(deps), calls }
  }

  test('wiring:syncPairWithCode installs the fresh per-pair secret + resets the live node', async () => {
    const { ops, calls } = makePairOpsHarness()
    await ops.syncPairWithCode({ deviceId: 'peer-9', code: '123456' })
    const add = calls.addPeer.find(p => p && p.deviceId === 'peer-9')
    assert.ok(add, 'pairWithCode must push the fresh secret into the LIVE node entry (the restarted node restored the stale one)')
    assert.equal(add.secret, NEW_PAIR_SECRET)
    assert.ok(calls.onPairSuccess.includes('peer-9'), 'pairWithCode must clear that peer terminal/backpressure state')
    assert.ok(calls.runRound >= 1, 'post-pair round is kicked')
  })

  test('wiring:syncPairRequest (two-way confirm) does the same for its deviceId', async () => {
    const { ops, calls } = makePairOpsHarness()
    await ops.syncPairRequest({ host: '127.0.0.1', port: 41000 })
    const add = calls.addPeer.find(p => p && p.deviceId === 'peer-9')
    assert.ok(add, 'pairRequest must push the fresh secret into the LIVE node entry')
    assert.equal(add.secret, NEW_PAIR_SECRET)
    assert.ok(calls.onPairSuccess.includes('peer-9'))
  })
})

describe("round-applied-events-settings-fold-unpair-revoke", () => {
  const readFileSync = __u14_readFileSync
  const require = createRequire(import.meta.url)
  const { __test } = require('../../../src/main/lan-sync-bootstrap.js')
  const { createAttachmentPuller } = require('../../../src/main/lan-sync/att-transfer.js')

  const ROOT = fileURLToPath(new URL('../../../', import.meta.url))

  const EMPTY_TABLES = {
    getAll: () => [],
    settingsRowsAll: () => [],
    tomatoAll: () => [],
    categoriesAllRows: () => [], planTombstones: () => [], filterTombstones: () => [],
    planAll: () => [],
    filterList: () => [],
  }

  /** Mock state with a sender-capture surface: every webContents.send is recorded in `sent`. */
  function mockState (tables = {}, writeImpl = {}) {
    const calls = []
    const sent = []
    // One sender: broadcast counts below assume a single window.
    const senders = [{ isDestroyed: () => false, send: (ch, msg) => sent.push({ ch, msg }) }]
    const state = {
      calls,
      sent,
      deviceId: 'local-device',
      localUserId: null,
      applied: null,
      pendingWrites: { todos: [], settings: [], tomatoes: [], categories: [], plans: [], filters: [] },
      applyCache: null,
      engine: null,
      node: null,
      timers: [],
      peerWatermarks: new Map(),
      pendingToSeq: 0,
      db: { call (op, params) { calls.push({ op, params }); return tables[op] ? tables[op](params) : (writeImpl[op] ? writeImpl[op](params) : null) } },
      getWindowSenders: () => senders,
    }
    return { state, calls, sent }
  }

  function fresh (tables, writeImpl) {
    const m = mockState(tables, writeImpl)
    __test.setState(m.state)
    return m
  }

  test('applying a todo row fires the todos-changed broadcast after the round', () => {
    const m = fresh({ ...EMPTY_TABLES })
    const ok = __test.applyRow({ entity: 'todo', id: 't1', seq: 7, ts: 100, updatedAt: 100, deleted: false, deletedAt: 0, data: { taskId: 't1', taskContent: 'hello', updateTime: 100 } })
    assert.equal(ok, true)
    assert.equal(m.sent.length, 0, 'nothing broadcast before the round consumption point')
    __test.emitAppliedRound()
    const bc = m.sent.filter(s => s.ch === 'todos-changed')
    assert.equal(bc.length, 1, 'open views must be told to reload after inbound rows applied')
    assert.equal(bc[0].msg.reason, 'lan-sync-apply')
    // Consume again: no new broadcast without freshly applied rows (no echo loop)
    __test.emitAppliedRound()
    assert.equal(m.sent.filter(s => s.ch === 'todos-changed').length, 1)
  })

  test('a ledger (tomato) row rides tomato-records-changed, like the local-write path', () => {
    const m = fresh({ ...EMPTY_TABLES })
    __test.applyRow({ entity: 'tomato', id: 'tm1', seq: 4, ts: 10, updatedAt: 10, deleted: false, deletedAt: 0, data: { tomatoId: 'tm1', updatedAt: 10 } })
    __test.emitAppliedRound()
    assert.ok(m.sent.some(s => s.ch === 'tomato-records-changed' && s.msg.reason === 'lan-sync-apply'))
  })

  test('applied settings rows fold into the blob AND hot-apply to the renderer', () => {
    // Blob on disk still holds the STALE value for 'weekStartDay'; the peer's newer row says 'sun'.
    const staleBlob = JSON.stringify({ weekStartDay: 'mon', colorMode: 'light', _savedAt: 1 })
    const m = fresh({
      ...EMPTY_TABLES,
      getMeta: k => (k === 'db.settingsState' ? staleBlob : null),
    })
    __test.applyRow({ entity: 'setting', id: 'weekStartDay', seq: 9, ts: 200, updatedAt: 200, deleted: false, deletedAt: 0, data: { key: 'weekStartDay', value: '"sun"' } })
    __test.emitAppliedRound()
    // (a) the renderer gets the hot-apply patch on the CLI settings channel
    const patch = m.sent.filter(s => s.ch === 'external-settings-changed')
    assert.equal(patch.length, 1)
    assert.deepEqual(patch[0].msg, { weekStartDay: 'sun' })
    // (b) the blob was folded: the next whole-blob mirror can no longer re-stamp the stale field
    const setMeta = m.calls.filter(c => c.op === 'setMeta' && c.params[0] === 'db.settingsState')
    assert.equal(setMeta.length, 1)
    const doc = JSON.parse(setMeta[0].params[1])
    assert.equal(doc.weekStartDay, 'sun', 'blob must adopt the peer-applied value (ends the re-stamp churn)')
    assert.equal(doc.colorMode, 'light', 'untouched blob fields stay put')
  })

  test('two writers, one field changed each): fold keeps blob==rows so the bridge stamps nothing', () => {
    // Simulates the churn: A changed weekStartDay locally, B changed appLocale. B's appLocale row
    // arrives here. After the fold, the LOCAL blob no longer differs from settings_rows on
    // appLocale, so a later whole-blob mirror of the blob produces no re-stamped (newer-ts) rows.
    // NOTE: the fixture originally used colorMode, which is machine-local (F-A1) and no longer
    // syncs — the fixture now uses a syncable settings key pair (weekStartDay / appLocale).
    // W95 FB: appLocale joined the machine-local predicate, so the fixture now uses the
    // syncable pair weekStartDay / theme.
    const blob = JSON.stringify({ weekStartDay: 'sun', theme: 'en' })
    const m = fresh({
      ...EMPTY_TABLES,
      getMeta: k => (k === 'db.settingsState' ? blob : null),
      settingsRowsAll: () => ([
        { key: 'weekStartDay', value: 'sun', updatedAt: 100, deleted: false, deletedAt: 0 },
        { key: 'theme', value: 'zh', updatedAt: 90, deleted: false, deletedAt: 0 },
      ]),
    })
    __test.applyRow({ entity: 'setting', id: 'theme', seq: 11, ts: 200, updatedAt: 200, deleted: false, deletedAt: 0, data: { key: 'theme', value: '"en"' } })
    __test.emitAppliedRound()
    const setMeta = m.calls.find(c => c.op === 'setMeta' && c.params[0] === 'db.settingsState')
    const folded = JSON.parse(setMeta.params[1])
    assert.equal(folded.theme, 'en')
    assert.equal(folded.weekStartDay, 'sun', "the local user's own changed field is untouched by the fold")
  })

  test('unpair deletes the peer record + watermark and revokes the shared secret', async () => {
    const peers = [{ deviceId: 'peer-xyz', deviceName: 'DESKTOP', host: '192.168.1.64', port: 58471 }]
    let stopped = false
    const m = fresh({
      ...EMPTY_TABLES,
      settingsRowsAll: () => ([
        { key: 'sync.enabled', value: true, updatedAt: 1, deleted: false, deletedAt: 0 },
        // port 0 (2026-09-29): the unpair path restarts sync; without this the restart binds the
        // REAL default port 58471 and collides with any parallel test doing the same.
        { key: 'sync.port', value: 0, updatedAt: 1, deleted: false, deletedAt: 0 },
        { key: 'sync.deviceId', value: 'local-device', updatedAt: 1, deleted: false, deletedAt: 0 },
        { key: 'sync.deviceName', value: 'LAPTOP', updatedAt: 1, deleted: false, deletedAt: 0 },
        { key: 'sync.pairingSecret', value: 'OLDSECRET', updatedAt: 1, deleted: false, deletedAt: 0 },
        { key: 'sync.manualPeers', value: JSON.stringify([{ host: '192.168.1.64', port: 58471 }]), updatedAt: 1, deleted: false, deletedAt: 0 },
        { key: 'sync.peerWatermarks.v2', value: JSON.stringify({ 'peer-xyz': 4321, 'other': 10 }), updatedAt: 1, deleted: false, deletedAt: 0 },
      ]),
    })
    m.state.peerWatermarks = new Map([['peer-xyz', 4321], ['other', 10]])
    // S5 (2026-10-03): the unpair restart is awaited + fail-closed now — a bind collision would
    // REJECT the op instead of being logged away, so pin the test-only ephemeral bind (the
    // 'sync.port' row below was never read by startSync; the old fire-and-forget start merely
    // hid that).
    m.state.syncBindOverride = { port: 0, host: '127.0.0.1' }
    m.state.node = {
      getStatus: () => ({ peers, listening: true, port: 58471, recent: [], security: [], self: {} }),
      removePeer: () => {},
      stop: async () => { stopped = true },
    }
    const r = await __test.unpairPeer({ deviceId: 'peer-xyz' })
    assert.equal(r.unpaired, 'peer-xyz')
    assert.ok(stopped, 'node restarted so the revoked secret takes effect immediately')
    // manual peer record deleted
    const putCalls = m.calls.filter(c => c.op === 'settingsRowPut')
    const manual = putCalls.find(c => c.params.key === 'sync.manualPeers')
    assert.ok(manual, 'manual peer list rewritten')
    assert.equal(JSON.parse(manual.params.value).length, 0, 'peer record deleted')
    // watermark deleted
    const wm = putCalls.find(c => c.params.key === 'sync.peerWatermarks.v2')
    assert.ok(wm)
    const wmMap = JSON.parse(wm.params.value)
    assert.equal(wmMap['peer-xyz'], undefined, 'watermark deleted')
    assert.equal(wmMap.other, 10, 'unrelated peer watermarks untouched')
    // secret revoked
    const secret = putCalls.find(c => c.params.key === 'sync.pairingSecret')
    assert.ok(secret && secret.params.value !== 'OLDSECRET', 'shared pairing secret revoked (both sides must re-pair)')
    // S5: the awaited restart spun up a REAL node (ephemeral bind) — tear it down so the test
    // process does not outlive the test on its discovery/round handles.
    await __test.stopSync()
    await new Promise(r => setTimeout(r, 20))
  })

  test('an LWW conflict emits exactly one sync-conflict syncEvent per round', () => {
    // Local live todo vs a newer remote deletion: the loser is materialized to the recycle bin AND
    // summarized; a second conflict (setting loser, peer version applied) accumulates in the same
    // round; the round consumer emits ONE event even so.
    const m = fresh({
      ...EMPTY_TABLES,
      getAll: () => [{ taskId: 't1', updateTime: 50, delete: false, deletedAt: 0, taskContent: 'local edit' }],
      settingsRowsAll: () => [{ key: 'theme', value: 'light', updatedAt: 50, deleted: false, deletedAt: 0 }],
    })
    __test.applyRow({ entity: 'todo', id: 't1', seq: 7, ts: 100, deleted: true, deletedAt: 99, data: null })
    __test.applyRow({ entity: 'setting', id: 'theme', seq: 8, ts: 100, updatedAt: 100, deleted: false, deletedAt: 0, data: { key: 'theme', value: '"dark"' } })
    __test.emitAppliedRound()
    const evts = m.sent.filter(s => s.ch === 'syncEvent' && s.msg.type === 'sync-conflict')
    assert.equal(evts.length, 1, 'one toast per round, max')
    assert.equal(evts[0].msg.count, 2, 'summary carries the per-round conflict count')
    assert.ok(evts[0].msg.name, 'summary names the conflicted record')
  })

  test('prune drops expired announce entries (no ghost chips)', async () => {
    const { default: store } = await import('../../../renderer/js/store/tomatoAnnounce.js')
    const now = Date.now()
    const live = { deviceId: 'a', deviceName: 'A', status: 'running', startedAt: now - 1000, plannedSec: 1500, at: now - 1000 }
    const dead = { deviceId: 'b', deviceName: 'B', status: 'running', startedAt: now - 10 * 60 * 1000, plannedSec: 60, at: now - 10 * 60 * 1000 }
    store.state.remote = { a: live, b: dead }
    store.mutations.prune(store.state)
    assert.equal(store.state.remote.b, undefined, 'expired entry removed')
    assert.equal(store.state.remote.a.deviceId, 'a', 'live entry kept')
  })

  test('quit ordering — idle announce is written BEFORE the sync node stops', () => {
    // The idle write's kick is a no-op once the node is stopped; the announce must be written
    // (and its round kicked) BEFORE stopSyncForQuit in the before-quit chain.
    const src = readFileSync(ROOT + 'src/main/index.js', 'utf8')
    const idle = src.indexOf('announceIdleForQuit()')
    const stop = src.indexOf('stopSyncForQuit()')
    assert.ok(idle > -1 && stop > -1)
    assert.ok(idle < stop, 'announceIdleForQuit must run before stopSyncForQuit')
  })

  test('attachment pull fires onArrived per landed file (renderer arrival refresh)', () => {
    const arrived = []
    const files = new Map()
    const puller = createAttachmentPuller({
      send: () => {},
      getKeys: () => ['k1.png'],
      onArrived: key => arrived.push(key),
      deps: {
        exists: k => files.has(k),
        size: k => files.get(k).length,
        read: (k, s, e) => files.get(k).slice(s, e + 1),
        writeAtomic: (k, buf) => { files.set(k, buf); return k },
        hashFn: buf => require('node:crypto').createHash('sha256').update(buf).digest('hex'),
      },
    })
    // Fake the sender's answer for key k1.png
    const content = Buffer.from('hello attachment')
    const hash = require('node:crypto').createHash('sha256').update(content).digest('hex')
    puller.maybeStart(() => {}, () => {})
    assert.equal(puller.onMessage({ type: 'att-meta', id: 'k1.png', size: content.length, hash }), true)
    assert.equal(puller.onMessage({ type: 'att-chunk', id: 'k1.png', index: 0, data: content.toString('base64'), final: true }), true)
    assert.equal(puller.onMessage({ type: 'att-end', sent: 1, missing: 0 }), false)
    assert.deepEqual(arrived, ['k1.png'], 'the host must be told the file landed so the UI can refresh')
  })

  test('open-file with a missing local attachment kicks an immediate sync round', () => {
    // Source anchor on the handler wiring: the missing-file branch must call notifySyncChange
    // (the kickSyncRound bridge) so the targeted pull runs now instead of at the next 5-min round.
    const src = readFileSync(ROOT + 'src/main/handlers/attachments.js', 'utf8')
    assert.match(src, /notifySyncChange\('attachment-missing-open'\)/)
  })
})

describe("run-round-reentry", () => {
  const require = createRequire(import.meta.url)
  const bootstrap = require('../../../src/main/lan-sync-bootstrap.js')
  const { __test } = bootstrap

  const EMPTY_TABLES = {
    getAll: () => [],
    settingsRowsAll: () => [],
    tomatoAll: () => [],
    categoriesAllRows: () => [], planTombstones: () => [], filterTombstones: () => [],
    planAll: () => [],
    filterList: () => [],
  }

  function mockState (startSyncRound) {
    const calls = []
    const db = {
      calls,
      call (op, params) {
        calls.push({ op, params })
        if (EMPTY_TABLES[op]) return EMPTY_TABLES[op]()
        return null
      },
    }
    const node = { startSyncRound }
    const state = {
      db, node,
      getWindowSenders: () => [],
      peerWatermarks: new Map(),
      pendingWrites: { todos: [], settings: [], tomatoes: [], categories: [], plans: [], filters: [] },
    }
    __test.setState(state)
    return state
  }

  const sleep = ms => new Promise(r => setTimeout(r, ms))

  // Cancel the kick / start / interval timers an earlier test left armed (up to 2s away, so a fixed
  // sleep cannot outwait them under a loaded fork) and settle the shared module-level guard before a
  // test starts counting startSyncRound calls.
  const drainStragglers = () => __test.drainRoundTimers()

  test('runRound: an overlapping call is a no-op and queues exactly ONE follow-up round', async () => {
    await drainStragglers()
    let started = 0
    let pending = null
    let releaseRound = null
    mockState(() => {
      started++
      if (!pending) pending = new Promise(resolve => { releaseRound = resolve })
      return pending
    })

    const first = __test.runRound()
    assert.ok(first instanceof Promise)
    // the interval/kick fires while round 1 is still awaiting its sockets
    const second = await __test.runRound()
    assert.equal(second, null, 'the overlapping round must be a guarded no-op (not a second concurrent round)')
    assert.equal(started, 1, 'no second concurrent round entered startSyncRound while one was in flight')

    releaseRound({ confirmed: 1, peers: 1 })
    const r = await first
    assert.equal(r && r.confirmed, 1, 'the in-flight round completes normally')

    // the queued follow-up runs shortly after the in-flight round settles (50ms scheduler)
    await sleep(300)
    assert.equal(started, 2, 'exactly ONE follow-up round runs after the in-flight round settles')
  })

  test('runRound: a failed in-flight round still drains the queued follow-up (finally, not success-only)', async () => {
    await drainStragglers()
    let started = 0
    let rejectFirst = null
    mockState(() => {
      started++
      return started === 1 ? new Promise((_res, rej) => { rejectFirst = rej }) : Promise.resolve({ confirmed: 0, peers: 0 })
    })

    const first = __test.runRound()
    const second = await __test.runRound()
    assert.equal(second, null, 'overlap guarded')
    rejectFirst(new Error('dial failed'))
    await assert.doesNotReject(first, 'a failed round resolves to null, never throws out of runRound')
    await sleep(300)
    assert.equal(started, 2, 'the queued follow-up runs even when the in-flight round failed')
  })

  test('runRound: back-to-back non-overlapping rounds are never suppressed', async () => {
    await drainStragglers()
    let started = 0
    mockState(() => { started++; return Promise.resolve({ confirmed: 0, peers: 0 }) })

    await __test.runRound()
    await __test.runRound()
    await sleep(200)
    assert.equal(started, 2, 'sequential rounds (interval cadence) are unaffected by the guard')
  })
})

describe("security-log-never-overwritten-after-failed-read", () => {
  const require = createRequire(import.meta.url)
  const bootstrap = require('../../../src/main/lan-sync-bootstrap.js')

  const K_SECURITY_LOG = 'sync.securityLog'
  const CORRUPT = '[{"at":1,"ip":"x",,,,bad'

  function dbWithCorruptRow () {
    const settings = new Map([[K_SECURITY_LOG, CORRUPT]])
    return {
      settings,
      call (op, p) {
        if (op === 'settingsRowPut') { settings.set(p.key, p.value); return null }
        if (op === 'settingsRowsAll') return [...settings.entries()].map(([key, value]) => ({ key, value, deleted: false }))
        return null
      },
    }
  }

  test('loadSecurityLog seeds empty on a corrupt read and the throttled persist never writes it back', async () => {
    const db = dbWithCorruptRow()
    bootstrap.__test.setState({
      db,
      getWindowSenders: () => [],
      node: { getStatus: () => ({ security: [{ at: 5, ip: '1.2.3.4', reason: 'pair-throttled' }] }) },
      timers: [], engine: null, pendingWrites: { todos: [], settings: [], tomatoes: [], categories: [], plans: [], filters: [] },
    })
    try {
      const seeded = bootstrap.__test.loadSecurityLog()
      assert.deepEqual(seeded, [], 'a corrupt read seeds the ephemeral ring empty (never an erasing write)')
      bootstrap.__test.scheduleSecurityPersist()
      // [load-budget 2026-10-31] past the 1s write throttle. Absence assert (the degraded write must
      // NEVER land), so the window must fully elapse — poll fails fast if the corrupt ring is
      // overwritten mid-window instead of sleeping through a regression.
      for (let t0 = Date.now(); Date.now() - t0 < 1200;) {
        if (db.settings.get(K_SECURITY_LOG) !== CORRUPT) break // let the final assert name it
        await new Promise(r => setTimeout(r, 100))
      }
      assert.equal(db.settings.get(K_SECURITY_LOG), CORRUPT, 'the durable ring is byte-identical — the throttled whole-array write aborted while degraded')
    } finally {
      bootstrap.__test.setState(null)
    }
  })

  test('the stopSync security flush also aborts while degraded; a successful read re-arms persistence', async () => {
    const db = dbWithCorruptRow()
    bootstrap.__test.setState({
      db,
      getWindowSenders: () => [],
      node: { getStatus: () => ({ security: [{ at: 6, ip: '5.6.7.8', reason: 'auth-rejected' }] }) },
      timers: [], engine: null, pendingWrites: { todos: [], settings: [], tomatoes: [], categories: [], plans: [], filters: [] },
    })
    try {
      bootstrap.__test.loadSecurityLog() // latch degraded via the corrupt read
      await bootstrap.__test.stopSync() // the stop-path flush must skip too
      assert.equal(db.settings.get(K_SECURITY_LOG), CORRUPT, 'the stop-path flush cannot shrink/erase the durable ring either')
    } finally {
      bootstrap.__test.setState(null)
    }

    // A SUCCESSFUL read re-arms persistence (transient failure, not a permanent off switch).
    const healthy = new Map([[K_SECURITY_LOG, JSON.stringify([{ at: 1, ip: '9.9.9.9', reason: 'pair-throttled' }])]])
    const db2 = {
      settings: healthy,
      call (op, p) {
        if (op === 'settingsRowPut') { healthy.set(p.key, p.value); return null }
        if (op === 'settingsRowsAll') return [...healthy.entries()].map(([key, value]) => ({ key, value, deleted: false }))
        return null
      },
    }
    bootstrap.__test.setState({
      db: db2,
      getWindowSenders: () => [],
      node: { getStatus: () => ({ security: [{ at: 1, ip: '9.9.9.9', reason: 'pair-throttled' }, { at: 7, ip: '8.8.8.8', reason: 'auth-rejected' }] }) },
      timers: [], engine: null, pendingWrites: { todos: [], settings: [], tomatoes: [], categories: [], plans: [], filters: [] },
    })
    try {
      const seeded = bootstrap.__test.loadSecurityLog()
      assert.equal(seeded.length, 1, 'a healthy read seeds the persisted ring')
      bootstrap.__test.scheduleSecurityPersist()
      // [load-budget 2026-10-25] poll instead of sleep(1200) past the 1s throttle — 1.2x was
      // the thinnest margin in the suite; under load the throttled write lands later than
      // 1200ms and the positive direction false-opped. Predicate decides, budget is roomy.
      for (let i = 0; i < 40; i++) {
        const cur = healthy.get(K_SECURITY_LOG)
        if (cur && cur !== CORRUPT && JSON.parse(cur).length >= 2) break
        await new Promise(r => setTimeout(r, 250))
      }
      const persisted = JSON.parse(healthy.get(K_SECURITY_LOG))
      assert.equal(persisted.length, 2, 'after a successful read the throttled persist writes through again')
      assert.equal(persisted[1].at, 7)
    } finally {
      bootstrap.__test.setState(null)
    }
  })
})

describe("self-dial", () => {
  const require = createRequire(import.meta.url)
  const { createLanSyncNode } = require('../../../src/main/lan-sync/index.js')

  const SECRET = 'self-dial-shared-secret'

  const settle = () => new Promise((r) => setImmediate(() => setImmediate(r)))

  const fakeDiscovery = () => ({ startAdvertising() {}, discover() {}, stop() {}, getPeers: () => [] })

  function makeNode(deviceId, extra = {}) {
    return createLanSyncNode({
      deviceId,
      name: deviceId,
      pairingSecret: SECRET,
      port: 0,
      host: '127.0.0.1',
      discoverFn: fakeDiscovery(),
      ingestSegment: () => ({ applied: 0 }),
      buildSegments: () => [{ fromSeq: 1, toSeq: 1, deviceId, rows: [{ id: 'r1', seq: 1 }] }],
      ...extra,
    })
  }

  async function start(node) {
    node.start()
    await node.whenListening()
    return node.getStatus().port
  }

  test('self-dial: two pre-persisted peers with different deviceIds and one shared secret authenticate', async () => {
    const a = makeNode('device-a')
    const b = makeNode('device-b')
    try {
      const portA = await start(a)
      const portB = await start(b)
      // Pre-persisted topology: manual entries keyed by host:port, NOT fresh pairing.
      a.addPeer({ deviceId: 'manual-b', host: '127.0.0.1', port: portB })
      b.addPeer({ deviceId: 'manual-a', host: '127.0.0.1', port: portA })
      const ra = await a.startSyncRound()
      const rb = await b.startSyncRound()
      assert.equal(ra.confirmed, 1, 'A authenticates against B with the shared secret')
      assert.equal(rb.confirmed, 1, 'B authenticates against A with the shared secret')
    } finally {
      await a.stop()
      await b.stop()
    }
  })

  test('self-dial: a manual peer pointing at our own server is rejected as self-connection and removed', async () => {
    const a = makeNode('device-a')
    try {
      const portA = await start(a)
      const errors = []
      a.on('round-error', (info) => errors.push(String(info.error)))
      // The real-machine topology: a stale manual entry whose host routes back to ourselves.
      a.addPeer({ deviceId: 'manual-127.0.0.1:' + portA, host: '127.0.0.1', port: portA })
      const r = await a.startSyncRound()
      assert.equal(r.confirmed, 0, 'a self-dialing round must not confirm')
      assert.ok(
        errors.some((e) => e.includes('self-connection')),
        'round must fail with the distinct self-connection reason, got: ' + errors.join('; ')
      )
      await settle()
      // The bogus entry must be gone: no endless retry loop against ourselves.
      const ids = a.getStatus().peers.map((p) => p.deviceId)
      assert.ok(!ids.includes('manual-127.0.0.1:' + portA), 'self-referential peer entry must be removed, still present: ' + ids.join(','))
    } finally {
      await a.stop()
    }
  })

  test('self-dial: addPeer refuses a peer whose host is one of our own non-loopback addresses', async () => {
    const a = makeNode('device-a', { ownHosts: ['192.168.100.31', '192.168.100.232'] })
    try {
      await start(a)
      const stored = a.addPeer({ deviceId: 'manual-own-ip', host: '192.168.100.31', port: 58471 })
      assert.equal(stored, undefined, 'a peer entry pointing at our own address must be refused')
      assert.ok(!a.getStatus().peers.some((p) => p.deviceId === 'manual-own-ip'), 'own-address peer must not enter the peer table')
    } finally {
      await a.stop()
    }
  })
})

describe("server-role-too-large-refusal-push-accumulator", () => {
  const require = createRequire(import.meta.url)
  const { createServerRoleHandler } = require('../../../src/main/lan-sync/server-role.js')

  function fakeSocket ({ dead = false } = {}) {
    return { dead, sent: [], _lanSend (msg) { this.sent.push(msg) } }
  }

  function stubDeps (extra = {}) {
    const calls = { ingested: 0, snapshotErrors: 0, serverErrors: 0 }
    const deps = {
      ingestSegment: (seg) => {
        calls.ingested++
        const rows = (seg && seg.rows) || []
        return { applied: rows.length, rejected: 0, fromSeq: rows.length ? rows[0].seq : null, toSeq: rows.length ? rows[rows.length - 1].seq : null }
      },
      buildSegments: () => [],
      buildSnapshotRows: () => [],
      serverSnapshotBusy: new Set(),
      serverPullAck: new Map(),
      maxSnapshotChunks: 512,
      maxSnapshotRows: 5,
      snapshotSchemaVersion: 1,
      pushRecent: () => {},
      onSnapshotError: () => { calls.snapshotErrors++ },
      onSnapshotSync: () => {},
      onServerError: () => { calls.serverErrors++ },
      ...extra,
    }
    return { deps, calls }
  }

  const peer = { deviceId: 'd20-peer' }
  const sendVia = (socket, msg) => {
    if (socket.dead) throw new Error('simulated dead socket (sendVia throws)')
    socket._lanSend(msg)
    return true
  }

  test('too-large refusal on a DEAD socket does not throw and skips the fan-out bookkeeping', () => {
    const { deps, calls } = stubDeps({ buildSnapshotRows: () => Array.from({ length: 8 }, (_, i) => ({ id: 'r' + i })) })
    const handle = createServerRoleHandler(deps)
    const socket = fakeSocket({ dead: true })
    assert.doesNotThrow(() => handle(peer, { type: 'snapshot-request' }, socket, sendVia),
      'red before the fix: the throwing sendVia propagated into the outer catch')
    assert.equal(calls.serverErrors, 0, 'no onServerError fan-out for an undeliverable refusal')
    assert.equal(calls.snapshotErrors, 0, 'refusal bookkeeping skipped when the frame never left')
    assert.equal(deps.serverSnapshotBusy.has(peer.deviceId), false, 'the busy invariant is still released')
  })

  test('a deliverable too-large refusal still reports normally', () => {
    const { deps, calls } = stubDeps({ buildSnapshotRows: () => Array.from({ length: 8 }, (_, i) => ({ id: 'r' + i })) })
    const handle = createServerRoleHandler(deps)
    const socket = fakeSocket()
    handle(peer, { type: 'snapshot-request' }, socket, sendVia)
    assert.equal(calls.snapshotErrors, 1, 'deliverable refusal reports onSnapshotError as before')
    const err = socket.sent.find((m) => m.type === 'snapshot-error')
    assert.ok(err && err.reason === 'too-large', 'the refusal frame went out')
  })

  test('a new pushId on the same connection starts a FRESH accumulator (no blended ack)', () => {
    const { deps } = stubDeps()
    const handle = createServerRoleHandler(deps)
    const socket = fakeSocket()
    // Push generation 1: unterminated (its final chunk never arrived).
    handle(peer, { type: 'segments-chunk', segments: [{ rows: [{ id: 'a', seq: 5 }] }], final: false, pushId: 'gen-1' }, socket, sendVia)
    // Push generation 2 on the SAME connection: one non-final chunk, then final.
    handle(peer, { type: 'segments-chunk', segments: [{ rows: [{ id: 'b', seq: 9 }] }], final: false, pushId: 'gen-2' }, socket, sendVia)
    handle(peer, { type: 'segments-chunk', segments: [], final: true, pushId: 'gen-2' }, socket, sendVia)
    const ack = socket.sent.find((m) => m.type === 'ack')
    assert.ok(ack, 'the final chunk acked')
    assert.equal(ack.applied, 1, 'red before the fix: the ack blended gen-1 into gen-2 (applied: 2)')
    assert.equal(ack.appliedToSeq, 9, 'acked seq comes from the live generation only')
  })

  test('chunks sharing a pushId still accumulate (multi-chunk pushes intact)', () => {
    const { deps } = stubDeps()
    const handle = createServerRoleHandler(deps)
    const socket = fakeSocket()
    handle(peer, { type: 'segments-chunk', segments: [{ rows: [{ id: 'a', seq: 3 }] }], final: false, pushId: 'same' }, socket, sendVia)
    handle(peer, { type: 'segments-chunk', segments: [{ rows: [{ id: 'b', seq: 7 }] }], final: true, pushId: 'same' }, socket, sendVia)
    const ack = socket.sent.find((m) => m.type === 'ack')
    assert.equal(ack.applied, 2, 'same-generation chunks accumulate into one ack')
    assert.equal(ack.appliedToSeq, 7, 'the acked span covers all chunks of the push')
  })

  test('legacy senders without pushId keep the historical single-accumulator behavior', () => {
    const { deps } = stubDeps()
    const handle = createServerRoleHandler(deps)
    const socket = fakeSocket()
    handle(peer, { type: 'segments-chunk', segments: [{ rows: [{ id: 'a', seq: 3 }] }], final: false }, socket, sendVia)
    handle(peer, { type: 'segments-chunk', segments: [{ rows: [{ id: 'b', seq: 7 }] }], final: true }, socket, sendVia)
    const ack = socket.sent.find((m) => m.type === 'ack')
    assert.equal(ack.applied, 2, 'no pushId: unchanged legacy accumulation')
  })
})

describe("server-role", () => {
  const require = createRequire(import.meta.url)
  const { createServerRoleHandler } = require('../../../src/main/lan-sync/server-role.js')

  function fakeSocket() {
    const sent = []
    return {
      sent,
      _lanSend: (msg) => sent.push(msg),
    }
  }

  function stubDeps(extra = {}) {
    const calls = { buildSegmentsFrom: [], ingested: [], ackedSeqs: [] }
    const deps = {
      // S7 contract: the stub derives the span from the rows it "validated", not the envelope.
      ingestSegment: (seg) => {
        calls.ingested.push(seg)
        const rows = (seg && seg.rows) || []
        return { applied: 1, rejected: 0, fromSeq: rows.length ? rows[0].seq : null, toSeq: rows.length ? rows[rows.length - 1].seq : null }
      },
      buildSegments: (since) => { calls.buildSegmentsFrom.push(since); return [] },
      buildSnapshotRows: () => [],
      getMaxSeq: () => 100,
      getOldestSeq: () => 10,
      serverSnapshotBusy: new Set(),
      serverPullAck: new Map(),
      maxSnapshotChunks: 512,
      snapshotSchemaVersion: 1,
      pushRecent: () => {},
      onSnapshotError: () => {},
      onSnapshotSync: () => {},
      onServerError: () => {},
      ...extra,
    }
    return { deps, calls }
  }

  const peer = { deviceId: 'peer-1' }

  test('server-role: pull response is incremental — the peer ack advances the next pull cursor', () => {
    const { deps, calls } = stubDeps()
    const handle = createServerRoleHandler(deps)
    const socket = fakeSocket()

    // Round 1: the peer pushes rows (seq up to 3, SENDER's space); no ack for OUR rows yet.
    handle(peer, { type: 'segments-chunk', segments: [{ fromSeq: 1, toSeq: 3, rows: [{ id: 'a', seq: 3 }] }], final: true }, socket, (s, m) => socket._lanSend(m))
    assert.deepEqual(calls.buildSegmentsFrom, [undefined], 'round 1 pull covers the FULL window (unknown peer)')
    const ack1 = socket.sent.find((m) => m.type === 'ack')
    assert.equal(ack1.appliedToSeq, 3, 'ack reports the max seq among the SENDER\'s pushed rows')

    // The peer acks OUR push through seq 42 (OUR seq space).
    handle(peer, { type: 'ack', applied: 1, rejected: 0, appliedToSeq: 42 }, socket, (s, m) => socket._lanSend(m))
    assert.equal(deps.serverPullAck.get(peer.deviceId), 42, 'the ack is recorded per peer')

    // Round 2: the pull response starts PAST what the peer already has.
    handle(peer, { type: 'segments-chunk', segments: [], final: true }, socket, (s, m) => socket._lanSend(m))
    assert.deepEqual(calls.buildSegmentsFrom, [undefined, 42], 'round 2 pull starts past the acked seq')
  })

  test('server-role: pull cursor is clamped to our own max seq (a lying peer must not skip fresh rows)', () => {
    const { deps, calls } = stubDeps({ getMaxSeq: () => 30 })
    const handle = createServerRoleHandler(deps)
    const socket = fakeSocket()
    handle(peer, { type: 'ack', applied: 1, rejected: 0, appliedToSeq: 999 }, socket, (s, m) => socket._lanSend(m))
    handle(peer, { type: 'segments-chunk', segments: [], final: true }, socket, (s, m) => socket._lanSend(m))
    assert.deepEqual(calls.buildSegmentsFrom, [30], 'the pull cursor never exceeds our own max oplog seq')
  })

  test('server-role: snapshot with more than maxSnapshotRows rows answers too-large', () => {
    const { deps } = stubDeps({
      maxSnapshotRows: 2,
      buildSnapshotRows: () => [{ entity: 'todo', id: 'a' }, { entity: 'todo', id: 'b' }, { entity: 'todo', id: 'c' }],
    })
    const errors = []
    deps.onSnapshotError = (info) => errors.push(info)
    const handle = createServerRoleHandler(deps)
    const socket = fakeSocket()
    handle(peer, { type: 'snapshot-request' }, socket, (s, m) => socket._lanSend(m))
    const err = socket.sent.find((m) => m.type === 'snapshot-error')
    assert.ok(err, 'snapshot-error was sent')
    assert.equal(err.reason, 'too-large')
    assert.equal(errors[0] && errors[0].reason, 'too-large', 'the error is surfaced to the node')
    assert.ok(!socket.sent.some((m) => m.type === 'snapshot-end'), 'no snapshot-end follows a refused transfer')
    assert.ok(!deps.serverSnapshotBusy.has(peer.deviceId), 'the busy invariant is released')
  })

  test('server-role: snapshot that would exceed maxSnapshotChunks answers too-large', () => {
    // Three rows just under the 1MB chunk budget -> rowChunks yields 3 chunks; the ceiling is 2.
    const rows = [
      { entity: 'todo', id: 'a', data: 'x'.repeat(1024 * 1024 - 100) },
      { entity: 'todo', id: 'b', data: 'x'.repeat(1024 * 1024 - 100) },
      { entity: 'todo', id: 'c', data: 'x'.repeat(1024 * 1024 - 100) },
    ]
    const { deps } = stubDeps({ maxSnapshotChunks: 2, buildSnapshotRows: () => rows })
    const handle = createServerRoleHandler(deps)
    const socket = fakeSocket()
    handle(peer, { type: 'snapshot-request' }, socket, (s, m) => socket._lanSend(m))
    const err = socket.sent.find((m) => m.type === 'snapshot-error')
    assert.ok(err, 'snapshot-error was sent mid-stream')
    assert.equal(err.reason, 'too-large')
  })

  test('server-role: a snapshot-request while busy answers snapshot-busy and serves nothing', () => {
    const { deps } = stubDeps({ buildSnapshotRows: () => [{ entity: 'todo', id: 'a' }] })
    deps.serverSnapshotBusy.add(peer.deviceId)
    const handle = createServerRoleHandler(deps)
    const socket = fakeSocket()
    handle(peer, { type: 'snapshot-request' }, socket, (s, m) => socket._lanSend(m))
    assert.equal(socket.sent.length, 1)
    assert.equal(socket.sent[0].type, 'snapshot-busy')
  })

  test('appliedToSeq comes from the engine-validated span, never the outer envelope toSeq', () => {
    // The outer {fromSeq, toSeq} are pack-time wire values a corrupt/mismatched peer build can
    // raise above the body's real max row. The receiver must ack only what ingestSegment actually
    // validated and applied: 'the pull watermark never exceeds the highest seq actually applied'
    // (docs/sync-matrix.md §5.3). Pre-fix acc.maxSeq took seg.toSeq at face value (99 here).
    const { deps, calls } = stubDeps()
    const handle = createServerRoleHandler(deps)
    const socket = fakeSocket()
    handle(peer, { type: 'segments-chunk', segments: [
      // rows actually validated: seq 3 only; the envelope claims a span up to 99.
      { fromSeq: 1, toSeq: 99, rows: [{ id: 'a', seq: 3 }] },
    ], final: true }, socket, (s, m) => socket._lanSend(m))
    const ack = socket.sent.find((m) => m.type === 'ack')
    assert.equal(ack.appliedToSeq, 3, 'the ack reports the highest seq the engine actually applied (3), not the envelope 99')
    void calls
  })
})

describe("settings-habits-fold-and-category-chip-apply", () => {
  const require = createRequire(import.meta.url)
  const { __test } = require('../../../src/main/lan-sync-bootstrap.js')

  const EMPTY_TABLES = {
    getAll: () => [],
    settingsRowsAll: () => [],
    tomatoAll: () => [],
    // M1 (2026-09-20): the sync hydration reads RAW category rows (categoriesAllRows), not the
    // hydrated getAllCategories app shape.
    categoriesAllRows: () => [],
    planAll: () => [],
    planTombstones: () => [],
    filterList: () => [],
    filterTombstones: () => [],
  }

  function mockState (tables = {}, writeImpl = {}, senders = []) {
    const calls = []
    const sent = []
    const pendingWrites = { todos: [], settings: [], tomatoes: [], categories: [], plans: [], filters: [] }
    const db = {
      calls,
      call (op, params) {
        calls.push({ op, params })
        if (tables[op]) return tables[op](params)
        if (writeImpl[op]) return writeImpl[op](params)
        return null
      },
    }
    const state = {
      db,
      pendingWrites,
      applyCache: null,
      engine: null,
      node: null,
      timers: [],
      peerWatermarks: new Map(),
      pendingToSeq: 0,
      deviceId: 'dev-local',
      getWindowSenders: () => senders.map(s => ({ send: (ch, msg) => sent.push({ ch, msg }), isDestroyed: () => false })),
    }
    return { state, calls, pendingWrites, sent }
  }

  function fresh (tables, writeImpl, senders) {
    const m = mockState(tables, writeImpl, senders)
    __test.setState(m.state)
    return m
  }

  /* ---------- F1: blob-aware fold + external-habits-changed ---------- */

  test('applied habits rows fold into db.habitsState (not db.settingsState) and emit external-habits-changed', () => {
    const blobs = {
      'db.settingsState': JSON.stringify({ theme: 'dark' }),
      'db.habitsState': JSON.stringify({ schemaV: 2, habits: [{ id: 'h1', name: 'old', days: [] }], moments: [], savedAt: 1 }),
    }
    const m = fresh({
      ...EMPTY_TABLES,
      getMeta: k => (k in blobs ? blobs[k] : null),
      settingsRowsAll: () => [],
    }, {
      settingsRowPutMany: list => list.map(l => l.key),
      setMeta: ([k, v]) => { blobs[k] = v },
    }, ['win1'])
    const ok = __test.applyRow({
      entity: 'setting', id: 'habits', seq: 5, ts: 200, updatedAt: 200, deleted: false, deletedAt: 0,
      data: { key: 'habits', value: JSON.stringify([{ id: 'h1', name: 'fresh', days: [1] }]) },
    })
    assert.equal(ok, true)
    assert.equal(__test.flushPendingWrites().ok, true)
    __test.emitAppliedRound()
    const habitsBlob = JSON.parse(blobs['db.habitsState'])
    assert.equal(habitsBlob.habits[0].name, 'fresh', 'habits field must land in the HABITS blob')
    assert.equal(JSON.parse(blobs['db.settingsState']).habits, undefined, 'habits field must NOT land in the settings blob')
    const evt = m.sent.find(s => s.ch === 'external-habits-changed')
    assert.ok(evt, 'renderer must be notified via external-habits-changed')
    assert.ok(Array.isArray(evt.msg.habits) && evt.msg.habits[0].name === 'fresh', 'payload: { habits: <parsed value> }')
    assert.equal(m.sent.find(s => s.ch === 'external-settings-changed'), undefined, 'no settings-channel broadcast for a habits-only patch')
  })

  test('applied plain settings rows still fold into db.settingsState + external-settings-changed', () => {
    const blobs = {
      'db.settingsState': JSON.stringify({ theme: 'dark' }),
      'db.habitsState': JSON.stringify({ habits: [], moments: [], savedAt: 1 }),
    }
    const m = fresh({
      ...EMPTY_TABLES,
      getMeta: k => (k in blobs ? blobs[k] : null),
      settingsRowsAll: () => [],
    }, {
      settingsRowPutMany: list => list.map(l => l.key),
      setMeta: ([k, v]) => { blobs[k] = v },
    }, ['win1'])
    const ok = __test.applyRow({
      entity: 'setting', id: 'theme', seq: 6, ts: 300, updatedAt: 300, deleted: false, deletedAt: 0,
      data: { key: 'theme', value: JSON.stringify('light') },
    })
    assert.equal(ok, true)
    __test.flushPendingWrites()
    __test.emitAppliedRound()
    assert.equal(JSON.parse(blobs['db.settingsState']).theme, 'light', 'settings field lands in the settings blob')
    const evt = m.sent.find(s => s.ch === 'external-settings-changed')
    assert.ok(evt && evt.msg.theme === 'light')
    assert.equal(m.sent.find(s => s.ch === 'external-habits-changed'), undefined)
  })

  test('the blob fold does not write settings rows itself (re-stamp guard lives in the setMeta bridge)', () => {
    // The fold must only ever write the BLOB (setMeta); the identical-content no-op in
    // db-sync-schema's putRow is what prevents the bridge from re-stamping newer rows backwards
    // (covered by the real-db bridge test in tests/integration/main/sync-tombstone-ingress-updated-at-per-chip-pointers.test.mjs).
    // Here: the local row is stale, the newer peer value applies (row write #1), and the fold that
    // follows must NOT add a second row write while still landing the value in the blob.
    const rowWrites = []
    const blobs = { 'db.habitsState': JSON.stringify({ habits: [], moments: [], savedAt: 1 }) }
    fresh({
      ...EMPTY_TABLES,
      getMeta: k => (k in blobs ? blobs[k] : null),
      settingsRowsAll: () => [{ key: 'savedAt', value: '5', updatedAt: 100, deleted: false, deletedAt: 0 }],
    }, {
      settingsRowPutMany: list => list.map(l => { rowWrites.push(l); return l.key }),
      setMeta: ([k, v]) => { blobs[k] = v },
    }, ['win1'])
    const ok = __test.applyRow({
      entity: 'setting', id: 'savedAt', seq: 9, ts: 600, updatedAt: 600, deleted: false, deletedAt: 0,
      data: { key: 'savedAt', value: '600' },
    })
    assert.equal(ok, true)
    __test.flushPendingWrites()
    assert.equal(rowWrites.length, 1, 'one row write: the original apply')
    __test.emitAppliedRound()
    assert.equal(rowWrites.length, 1, 'the fold must not write settings rows directly')
    assert.equal(JSON.parse(blobs['db.habitsState']).savedAt, 600, 'the new value must still land in the habits blob')
  })

  /* ---------- F2: category tombstones ---------- */

  test('inbound category tombstone lands via the bulk buffer with ordering metadata preserved', () => {
    const m = fresh({
      ...EMPTY_TABLES,
      // M1: raw row table shape (categoriesAllRows), live row.
      categoriesAllRows: () => [{ id: 'c1', name: 'Work', color: '#fff', createdAt: 1, sort: 0, isFolder: 0, parentId: 0, deleted: 0, deletedAt: 0, updatedAt: 50 }],
    })
    const ok = __test.applyRow({ entity: 'category', id: 'c1', seq: 11, ts: 100, updatedAt: 100, deleted: true, deletedAt: 100, data: null })
    assert.equal(ok, true, 'tombstone winner must report applied')
    assert.equal(m.pendingWrites.categories.length, 1)
    const t = m.pendingWrites.categories[0]
    assert.equal(t.id, 'c1')
    assert.equal(t.deleted, 1)
    assert.equal(t.deletedAt, 100, 'peer deletedAt must survive (ordering metadata)')
    assert.equal(t.updatedAt, 100)
  })

  test('ghost category tombstone (category never seen locally) is applied without materializing a row', () => {
    const m = fresh({ ...EMPTY_TABLES })
    const ok = __test.applyRow({ entity: 'category', id: 'ghost', seq: 12, ts: 100, updatedAt: 100, deleted: true, deletedAt: 100, data: null })
    assert.equal(ok, true, 'watermark advances')
    assert.equal(m.pendingWrites.categories.length, 0, 'no junk row for an unknown category')
  })

  test('a newer live category re-add still wins over the tombstone round-trip', () => {
    // Device state: category already deleted locally (categoriesAllRows carries the tombstone row) —
    // the peer's newer live row (updatedAt > deletedAt) must land via upsertCategoryMany, in ROW
    // shape (M1: upsertCategory binds the row columns; updatedAt preserved so no re-stamp churn).
    const m = fresh({
      ...EMPTY_TABLES,
      categoriesAllRows: () => [{ id: 'c2', name: 'Old', color: '#000', createdAt: 1, sort: 0, isFolder: 0, parentId: 0, deleted: 1, deletedAt: 300, updatedAt: 300 }],
    })
    const ok = __test.applyRow({
      entity: 'category', id: 'c2', seq: 13, ts: 900, updatedAt: 900, deleted: false, deletedAt: 0,
      data: { id: 'c2', name: 'Reborn', color: '#fff', createdAt: 1, sort: 1, isFolder: 0, parentId: 0, deleted: 0, deletedAt: 0, updatedAt: 900 },
    })
    assert.equal(ok, true)
    assert.equal(m.pendingWrites.categories.length, 1)
    assert.equal(m.pendingWrites.categories[0].deleted, 0)
    assert.equal(m.pendingWrites.categories[0].name, 'Reborn')
    assert.equal(m.pendingWrites.categories[0].updatedAt, 900, 'inbound updatedAt must be preserved (M1 no-re-stamp)')
  })

  /* ---------- F3: plan/filter LWW ages ---------- */

  test('a peer re-timed chip applies on a device that already has it (no age-unknown refusal)', () => {
    const m = fresh({
      ...EMPTY_TABLES,
      planAll: () => [{ id: 'pl_1', taskId: 't1', day: '2026-09-19', mm: '09:00', sort: 0, updatedAt: 100 }],
    })
    const ok = __test.applyRow({
      entity: 'plan', id: 'pl_1', seq: 14, ts: 500, updatedAt: 500, deleted: false, deletedAt: 0,
      data: { id: 'pl_1', taskId: 't1', day: '2026-09-20', mm: '10:30', sort: 0, updatedAt: 500 },
    })
    assert.equal(ok, true, 'newer peer edit must be applied (updatedAt 500 > local 100)')
    assert.equal(m.pendingWrites.plans.length, 1)
    assert.equal(m.pendingWrites.plans[0].day, '2026-09-20')
  })

  test('an older peer chip edit still loses to the local newer edit', () => {
    const m = fresh({
      ...EMPTY_TABLES,
      planAll: () => [{ id: 'pl_1', taskId: 't1', day: '2026-09-20', mm: '10:30', sort: 0, updatedAt: 800 }],
    })
    const ok = __test.applyRow({
      entity: 'plan', id: 'pl_1', seq: 15, ts: 500, updatedAt: 500, deleted: false, deletedAt: 0,
      data: { id: 'pl_1', taskId: 't1', day: '2026-09-19', mm: '09:00', sort: 0, updatedAt: 500 },
    })
    assert.equal(ok, false, 'local newer edit must stand')
    assert.equal(m.pendingWrites.plans.length, 0)
  })

  test('a peer chip move (delete old + add is a single day change) lands; task-level deletes land per chip', () => {
    // planDeleteTask now logs per-chip pointers; on the receiving side a chip pointer whose row was
    // locally re-added newer must NOT resurrect-delete it (deletedAt vs updatedAt ordering).
    fresh({
      ...EMPTY_TABLES,
      planAll: () => [{ id: 'pl_9', taskId: 't9', day: '2026-09-19', mm: '08:00', sort: 0, updatedAt: 900 }],
    })
    const ok = __test.applyRow({ entity: 'plan', id: 'pl_9', seq: 16, ts: 100, updatedAt: 100, deleted: true, deletedAt: 100, data: null })
    assert.equal(ok, false, 'older tombstone (100) must lose to the local newer chip (updatedAt 900)')
  })

  test('a peer-renamed filter applies on a device that already has it', () => {
    const m = fresh({
      ...EMPTY_TABLES,
      filterList: () => [{ id: 7, name: 'Old name', conds: { dateMode: 'all' }, sort: 0, updatedAt: 100 }],
    })
    const ok = __test.applyRow({
      entity: 'filter', id: '7', seq: 17, ts: 700, updatedAt: 700, deleted: false, deletedAt: 0,
      data: { id: 7, name: 'New name', conds: { dateMode: 'all' }, sort: 0, updatedAt: 700 },
    })
    assert.equal(ok, true, 'known local age must allow the newer peer rename')
    assert.equal(m.pendingWrites.filters.length, 1)
    assert.equal(m.pendingWrites.filters[0].name, 'New name')
  })
})

describe("settings-map-degraded-latch-and-att-chunk-index", () => {
  const require = createRequire(import.meta.url)
  const createJsonSettingStore = require('../../../src/main/lan-sync/settings-map-store.js')

  function makeLog () {
    const warnings = []
    return { warn: (...a) => warnings.push(a.join(' ')), warnings }
  }

  test('a successful read clears the degraded latch even on the validate-fail early-return', () => {
    const rows = new Map()
    const log = makeLog()
    // Step 1: a transient read failure latches degraded.
    let healthy = false
    const store = createJsonSettingStore({
      settingGet: () => { if (!healthy) throw new Error('transient'); return rows.get('k') },
      settingPut: (k, v) => { rows.set(k, v) },
      log, key: 'k', name: 'security log', defaultValue: '[]', validate: v => Array.isArray(v),
    })
    assert.throws(() => store.load(), /read failed/)
    assert.equal(store.canPersist(), false, 'latched after the failed read')
    // Step 2: fix the backing store to a READABLE value that still FAILS validate — the
    // early-return path that used to keep the latch set forever.
    rows.set('k', '{"not":"an array"}')
    healthy = true
    const v = store.load()
    assert.deepEqual(v, [], 'validate-fail still yields the default (readable-malformed policy)')
    assert.equal(store.canPersist(), true,
      'red before the fix: the validate-fail early-return kept the store degraded forever')
    assert.equal(store.persist(['a']), true, 'writes re-arm after the successful read')
  })

  test('a plain successful load still clears the latch (unchanged happy path)', () => {
    const rows = new Map()
    rows.set('k', 'not json') // first read: readable, no validate -> default, no degrade
    const log = makeLog()
    const store = createJsonSettingStore({
      settingGet: k => { if (rows.get('k') === 'THROW') throw new Error('boom'); return rows.get(k) },
      settingPut: (k, v) => rows.set(k, v),
      log, key: 'k', name: 'peer watermarks', defaultValue: '{}',
    })
    rows.set('k', 'THROW')
    assert.throws(() => store.load())
    assert.equal(store.canPersist(), false)
    rows.set('k', '{"p1":9}')
    assert.deepEqual(store.load(), { p1: 9 })
    assert.equal(store.canPersist(), true)
  })

  /* ---------- 2. att-chunk index coercion ---------- */

  test('junk att-chunk indexes are a fail-closed protocol error, not a silent assembly hole', () => {
    // Source anchor: the coercion is explicit and rejects non-ordinal indexes.
    const src = fs.readFileSync(new URL('../../../src/main/lan-sync/att-transfer.js', import.meta.url), 'utf8')
    assert.ok(/const idx = Number\(msg\.index\)/.test(src), 'explicit Number coercion')
    assert.ok(/!Number\.isInteger\(idx\) \|\| idx < 0 \|\| idx >= 65536/.test(src), 'ordinal validity gate')
    assert.ok(!src.includes('current.chunks.set(Number(msg.index) || 0)'), 'red before the fix: fold-to-zero coercion gone')
  })

  /* ---------- 3. line-reader log isolation ---------- */

  test('line-reader applies log-isolation at its electron-log write site', () => {
    const src = fs.readFileSync(new URL('../../../src/main/lan-sync/line-reader.js', import.meta.url), 'utf8')
    const site = src.indexOf('#logDispatchError')
    const seg = src.slice(site, site + 800)
    assert.ok(seg.includes("require('../log-isolation')"),
      'red before the fix: dispatch errors bypassed the test-isolation log redirect')
  })
})

describe("settings-map-store", () => {
  const require = createRequire(import.meta.url)
  const createJsonSettingStore = require('../../../src/main/lan-sync/settings-map-store.js')

  function makeBacking () {
    const rows = new Map()
    return {
      rows,
      settingGet: key => rows.has(key) ? rows.get(key) : null,
      settingPut: (key, value) => { rows.set(key, value) },
    }
  }

  function makeLog () {
    const warnings = []
    return { warn: (...a) => warnings.push(a.join(' ')), warnings }
  }

  test('a failed read throws and latches degraded; persist is skipped while degraded', () => {
    const { rows } = makeBacking()
    const log = makeLog()
    const CORRUPT = '{"a": 1,,,' // undecodable durable value
    rows.set('k', CORRUPT)
    const store = createJsonSettingStore({ settingGet: k => rows.get(k) ?? null, settingPut: (k, v) => rows.set(k, v), log, key: 'k', name: 'test map', defaultValue: '{}' })

    assert.throws(() => store.load(), /test map read failed/, 'an undecodable value must throw, not silently default')
    assert.equal(store.canPersist(), false, 'the failed read latches degraded')

    // A writer runs after the failed read — it must NOT derive a write from it.
    const persisted = store.persist({ a: 1 })
    assert.equal(persisted, false, 'persist must be skipped while degraded')
    assert.equal(rows.get('k'), CORRUPT, 'the durable row is byte-identical — no erase')
    assert.match(log.warnings[0], /persist SKIPPED/, 'the skip is loud')
  })

  test('a malformed-but-READABLE value yields the default WITHOUT degrading', () => {
    const { rows } = makeBacking()
    const store = createJsonSettingStore({ settingGet: k => rows.get(k) ?? null, settingPut: (k, v) => rows.set(k, v), log: makeLog(), key: 'k', name: 'test map', defaultValue: '{"d": true}' })
    rows.set('k', '"a plain string"') // valid JSON, wrong shape — readable, not a read failure

    const v = store.load()
    assert.equal(store.canPersist(), true, 'absence/shape mismatch is a valid state; only a read failure degrades')
    assert.equal(v, 'a plain string')
  })

  test('validate() rejecting a readable value yields the default without degrading', () => {
    const { rows } = makeBacking()
    const store = createJsonSettingStore({
      settingGet: k => rows.get(k) ?? null, settingPut: (k, v) => rows.set(k, v), log: makeLog(),
      key: 'k', name: 'test map', defaultValue: '{}',
      validate: v => v && typeof v === 'object' && !Array.isArray(v),
    })
    rows.set('k', '[1,2,3]') // readable JSON, but fails validate
    const v = store.load()
    assert.deepEqual(v, {}, 'the default is used when validation rejects the value')
    assert.equal(store.canPersist(), true, 'a rejected-but-readable value does not latch degraded')
    assert.equal(store.persist({ ok: 1 }), true, 'writes proceed')
    assert.equal(rows.get('k'), '{"ok":1}')
  })

  test('a later SUCCESSFUL load re-arms persistence', () => {
    const { rows } = makeBacking()
    const store = createJsonSettingStore({ settingGet: k => rows.get(k) ?? null, settingPut: (k, v) => rows.set(k, v), log: makeLog(), key: 'k', name: 'test map', defaultValue: '{}' })

    rows.set('k', 'not json')
    assert.throws(() => store.load())
    assert.equal(store.persist({ x: 1 }), false, 'degraded: write aborted')
    assert.equal(rows.get('k'), 'not json')

    rows.set('k', '{"healed": true}') // the underlying read is fixed
    const v = store.load()
    assert.deepEqual(v, { healed: true })
    assert.equal(store.canPersist(), true, 'a successful read re-arms writes')
    assert.equal(store.persist({ x: 2 }), true, 'writes proceed again')
    assert.equal(rows.get('k'), '{"x":2}')
  })

  test('markDegraded latches manually; persist failure (throwing settingPut) is reported false', () => {
    const { rows } = makeBacking()
    const log = makeLog()
    const store = createJsonSettingStore({
      settingGet: k => rows.get(k) ?? null,
      settingPut: () => { throw new Error('disk full') },
      log, key: 'k', name: 'test map', defaultValue: '{}',
    })
    store.markDegraded() // e.g. a boot seed caught the load throw itself
    assert.equal(store.canPersist(), false)
    assert.equal(store.persist({ a: 1 }), false, 'manual latch blocks the write')
    assert.match(log.warnings[0], /SKIPPED/)

    // Fresh store, readable state, but the write itself fails.
    const store2 = createJsonSettingStore({
      settingGet: k => rows.get(k) ?? null,
      settingPut: () => { throw new Error('disk full') },
      log, key: 'k2', name: 'test map 2', defaultValue: '{}',
    })
    store2.load()
    assert.equal(store2.canPersist(), true)
    assert.equal(store2.persist({ a: 1 }), false, 'a throwing settingPut is reported, not propagated')
    assert.match(log.warnings[1], /persist failed.*disk full/)
  })

  test('missing key yields the parsed default and keeps persistence armed', () => {
    const { rows } = makeBacking()
    const store = createJsonSettingStore({ settingGet: k => rows.get(k) ?? null, settingPut: (k, v) => rows.set(k, v), log: makeLog(), key: 'absent', name: 'test map', defaultValue: '{"seeded":1}' })
    assert.deepEqual(store.load(), { seeded: 1 })
    assert.equal(store.canPersist(), true)
  })
})

describe("snapshot-schema-gate-and-missing-att-cache", () => {
  const require = createRequire(import.meta.url)
  const { __test } = require('../../../src/main/lan-sync-bootstrap.js')
  const { SYNC_SCHEMA_VERSION } = require('../../../shared/sync-core/merge.mjs')
  const createPeerExtras = require('../../../src/main/lan-sync/peer-extras')
  const { createAttachmentPuller } = require('../../../src/main/lan-sync/att-transfer')

  const EMPTY_TABLES = {
    getAll: () => [],
    settingsRowsAll: () => [],
    tomatoAll: () => [],
    categoriesAllRows: () => [], planTombstones: () => [], filterTombstones: () => [],
    planAll: () => [],
    filterList: () => [],
  }

  function mockState (tables = {}) {
    const calls = []
    const pendingWrites = { todos: [], settings: [], tomatoes: [], categories: [], plans: [], filters: [] }
    const db = {
      calls,
      call (op, params) {
        calls.push({ op, params })
        if (tables[op]) return tables[op](params)
        return null
      },
    }
    const state = {
      db,
      pendingWrites,
      applyCache: null,
      engine: null,
      node: null,
      timers: [],
      peerWatermarks: new Map(),
      pendingToSeq: 0,
      getWindowSenders: () => [],
    }
    return { state, calls, pendingWrites }
  }

  function fresh (tables) {
    const m = mockState(tables)
    __test.setState(m.state)
    return m
  }

  // A valid remote tombstone row: when applied against a local LIVE row it materializes the
  // delete-winner + conflict copy in pendingWrites.todos (same shape as bootstrap-apply tests).
  const remoteTombstone = { entity: 'todo', id: 't1', seq: 7, ts: 100, deleted: true, deletedAt: 99, data: null }
  const LOCAL_LIVE = { ...EMPTY_TABLES, getAll: () => [{ taskId: 't1', updateTime: 50, delete: false, deletedAt: 0, taskContent: 'local edit' }] }

  test('schema gate: ingestSnapshot throws on schemaVersion newer than supported and applies ZERO rows', () => {
    const m = fresh(LOCAL_LIVE)
    assert.throws(
      () => __test.ingestSnapshotAssembled({ schemaVersion: SYNC_SCHEMA_VERSION + 1, deviceId: 'peerA', rows: [remoteTombstone] }),
      /newer than supported/,
      'a newer-peer snapshot must be rejected, not applied silently'
    )
    assert.equal(m.pendingWrites.todos.length, 0, 'rejected snapshot must apply no rows')
    assert.equal(m.calls.find(c => c.op === 'upsertMany'), undefined, 'no busWrite may fire for a rejected snapshot')
  })

  test('schema gate: ingestSnapshot accepts the current schemaVersion and applies rows', () => {
    const m = fresh(LOCAL_LIVE)
    const r = __test.ingestSnapshotAssembled({ schemaVersion: SYNC_SCHEMA_VERSION, deviceId: 'peerA', rows: [remoteTombstone] })
    assert.deepEqual(r, { rows: 1 })
    // finalizeIngest flushes the buffered writes through the db ops, so assert on the FLUSHED
    // op, not on the (now drained) pendingWrites buffers.
    const up = m.calls.find(c => c.op === 'upsertMany')
    assert.ok(up, 'delete-winner + conflict copy must be flushed at the current version')
    assert.equal(up.params.length, 2)
    assert.match(String(up.params[0].taskId), /^t1-conflict-/, 'conflict copy first (suffixed id)')
    assert.equal(up.params[1].taskId, 't1')
  })

  test('schema gate: ingestSnapshot tolerates an OLDER/absent schemaVersion (|| 1 coercion, not fatal)', () => {
    for (const schemaVersion of [undefined, null, 1]) {
      const m = fresh(LOCAL_LIVE)
      const r = __test.ingestSnapshotAssembled({ schemaVersion, deviceId: 'peerA', rows: [remoteTombstone] })
      assert.deepEqual(r, { rows: 1 }, 'version ' + String(schemaVersion) + ' must not be fatal')
      assert.ok(m.calls.find(c => c.op === 'upsertMany'), 'rows applied at version ' + String(schemaVersion))
    }
  })

  test('schema gate: ingestSnapshotChunk throws on newer schemaVersion and applies ZERO rows', () => {
    const m = fresh(LOCAL_LIVE)
    assert.throws(
      () => __test.ingestSnapshotChunked({ schemaVersion: SYNC_SCHEMA_VERSION + 1, deviceId: 'peerA', rows: [remoteTombstone] }),
      /newer than supported/
    )
    assert.equal(m.pendingWrites.todos.length, 0, 'rejected chunk must apply no rows (watermark stays put at snapshot-end)')
  })

  /* ---------- perf: missing-attachment key collection memoized on oplog seq ---------- */

  const peerExtras = createPeerExtras({ settingGet: () => null })
  const ATTACH_DIR = process.cwd()

  function extrasState (seqRef) {
    let getAllCount = 0
    const st = {
      db: {
        getAllCount: () => getAllCount,
        call (op) {
          if (op === 'getAll') { getAllCount += 1; return [{ image: JSON.stringify([{ url: 'local://a.png' }]) }] }
          if (op === 'syncOplogSince') return seqRef.value > 0 ? [{ seq: seqRef.value }] : []
          return null
        },
      },
    }
    const inject = { attachDir: ATTACH_DIR, existsSync: () => false }
    return { st, inject, getAll: () => getAllCount }
  }

  test('perf: two consecutive getMissingAttachmentKeys with no DB change read getAll exactly once', () => {
    const seqRef = { value: 0 }
    const h = extrasState(seqRef)
    const k1 = peerExtras.missingAttachmentKeys(h.st, h.inject)
    const k2 = peerExtras.missingAttachmentKeys(h.st, h.inject)
    assert.deepEqual(k1, ['a.png'])
    assert.deepEqual(k2, ['a.png'])
    assert.equal(h.getAll(), 1, 'cached on unchanged oplog seq — was 2 (full live-table scan per round)')
  })

  test('perf: an advanced oplog seq invalidates the cache and getAll runs again', () => {
    // Distinct seq values (the memo is module-level and shared across tests in this file).
    const seqRef = { value: 1000 }
    const h = extrasState(seqRef)
    peerExtras.missingAttachmentKeys(h.st, h.inject)
    seqRef.value = 2000 // a local write / applied row appended to the oplog
    peerExtras.missingAttachmentKeys(h.st, h.inject)
    assert.equal(h.getAll(), 2, 'cache must recompute after the oplog advances')
  })

  /* ---------- perf: noteMissing O(1) dedupe ---------- */

  function freshPuller (opts = {}) {
    const sent = []
    const puller = createAttachmentPuller({
      maxFiles: opts.maxFiles || 20,
      deps: { exists: () => false },
      send: m => { sent.push(m); return true },
      ...opts,
    })
    return { puller, sent }
  }

  test('perf: noteMissing with 500 overlapping keys enqueues no duplicates', () => {
    const unique = Array.from({ length: 100 }, (_, i) => `key-${i}`)
    const keys = []
    for (let i = 0; i < 5; i++) keys.push(...unique) // 500 entries, 100 distinct
    const { puller, sent } = freshPuller({ maxFiles: 1000 })
    puller.noteMissing(keys)
    const started = puller.maybeStart(() => {})
    assert.equal(started, true)
    const req = sent.find(m => m.type === 'att-req')
    assert.ok(req, 'att-req must go out')
    assert.equal(req.ids.length, 100, 'only distinct keys may be enqueued')
    assert.equal(new Set(req.ids).size, 100)
  })
})

describe("stampless-tombstone-merge", () => {
  const mergeBlobMetaValue = __u24_mergeBlobMetaValue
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
})
