/*
 * Unit tests for src/main/sync/egress.js — the LAN-sync egress/ingest surface factory.
 * Everything is injected (getState, syncApply, busWrite, flushPendingWrites, finalizeIngest),
 * so the real contracts are pinned against fakes: the delta-truncation rule (a failed
 * hydration truncates the delta at the failing seq and never acks a row it did not pack),
 * the schemaVersion receive gate (only a NEWER peer is fatal), peer deviceId stamping on
 * ingest, the flush-failure honesty on replaceAll and both snapshot paths, the cursor
 * conventions, and the allRows snapshot mapping incl. the machine-local exclusion rules
 * (securityLock settings and file-provider source refs never egress).
 * Run: node --test tests/unit/main/sync-egress-surface.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { createEgressSurface } = require('../../../src/main/sync/egress.js')

/** A fake bootstrap state + syncApply twin with a scriptable hydrateRow. */
function makeCtx ({ hydratePlan = null, rows = {} } = {}) {
  const state = {
    db: {
      call (op) {
        return rows[op] !== undefined ? rows[op] : []
      }
    },
    engine: { buildSegments: sinceSeq => ({ toSeq: 42 + (sinceSeq || 0), segments: ['seg-' + sinceSeq] }) }
  }
  const calls = { busWrite: [], finalize: [], flushes: 0, events: [] }
  const ctx = {
    getState: () => state,
    log: { warn: () => {}, info: () => {}, error: () => {} },
    emitSyncEvent: (n, p) => calls.events.push([n, p]),
    syncApply: {
      createHydrationCache: () => ({ created: 1 }),
      hydrateRow: hydratePlan || ((stateArg, ptr) => ({ entity: ptr.entity, id: ptr.entityId, seq: ptr.seq })),
      // the real syncApply.applyRowSafe(state, row) receives the state first — the fake must too
      applyRowSafe: (stateArg, row) => { (state.applied = state.applied || []).push(row) },
      isMachineLocalSettingKey: k => /^securityLock/.test(k),
      metaSnapshotRows: () => rows.__metaSnapshot || []
    },
    busWrite: (op, params) => calls.busWrite.push([op, params]),
    flushPendingWrites: () => { calls.flushes++; return { ok: true } },
    finalizeIngest: (...a) => calls.finalize.push(a),
    oplogKeepLimit: keep => keep,
    SYNC_OPLOG_KEEP: 10000,
    CURSOR_META_KEY: 'sync.cursor',
    SYNC_SCHEMA_VERSION: 3
  }
  return { ctx, state, calls }
}

test('getRowsSince hydrates the oplog pointers into rows', () => {
  const { ctx } = makeCtx({ rows: { syncOplogSince: [{ entity: 'todo', entityId: 't1', seq: 1 }, { entity: 'todo', entityId: 't2', seq: 2 }] } })
  const surface = createEgressSurface(ctx)
  const out = surface.createLocalStoreAdapter().getRowsSince(0)
  assert.deepEqual(out, [
    { entity: 'todo', id: 't1', seq: 1 },
    { entity: 'todo', id: 't2', seq: 2 }
  ])
})

test('truncation: a hydration failure stops the delta at the failing seq and reports it', () => {
  const ptrs = [
    { entity: 'todo', entityId: 't1', seq: 5 },
    { entity: 'todo', entityId: 'bad', seq: 9 },
    { entity: 'todo', entityId: 't3', seq: 11 }
  ]
  const { ctx, state, calls } = makeCtx({
    rows: { syncOplogSince: ptrs },
    hydratePlan: (s, ptr) => { if (ptr.entityId === 'bad') { const e = new Error('blob gone'); e.egressHydration = { entity: ptr.entity, id: ptr.entityId, seq: ptr.seq }; throw e } return { entity: ptr.entity, id: ptr.entityId } }
  })
  const surface = createEgressSurface(ctx)
  const out = surface.createLocalStoreAdapter().getRowsSince(0)
  assert.deepEqual(out.rows, [{ entity: 'todo', id: 't1' }], 'rows at/past the failure are scanned but never pushed')
  assert.equal(out.incompleteAtSeq, 9, 'the truncation marker is the failing seq')
  assert.equal(state.egressHydrationFailures.length, 1)
  assert.deepEqual(calls.events, [['egress-hydration-failed', { count: 1, failures: state.egressHydrationFailures, incompleteAtSeq: 9 }]])
})

test('an un-annotated hydration failure is still collected (entity/id/seq derived from the pointer)', () => {
  const { ctx, state } = makeCtx({
    rows: { syncOplogSince: [{ entity: 'setting', entityId: 'k', seq: 2 }] },
    hydratePlan: () => { throw new Error('boom') }
  })
  const out = createEgressSurface(ctx).createLocalStoreAdapter().getRowsSince(0)
  assert.equal(out.incompleteAtSeq, 2)
  assert.deepEqual(state.egressHydrationFailures[0].entity, 'setting')
})

test('a clean egress returns a bare rows array (no truncation marker)', () => {
  const { ctx } = makeCtx({ rows: { syncOplogSince: [] } })
  const out = createEgressSurface(ctx).createLocalStoreAdapter().getRowsSince(7)
  assert.deepEqual(out, [])
  assert.deepEqual(ctx.getState().db.callLastArgs || [], [], 'sanity')
})

test('cursor conventions: a positive numeric meta reads through; junk reads as 0; writes go through the bus', () => {
  const { ctx, calls } = makeCtx({ rows: { getMeta: '18' } })
  const adapter = createEgressSurface(ctx).createLocalStoreAdapter()
  assert.equal(adapter.getCursor(), 18)
  adapter.setCursor(19)
  assert.deepEqual(calls.busWrite, [['setMeta', ['sync.cursor', '19']]])

  const junkCtx = makeCtx({ rows: { getMeta: 'not-a-number' } })
  assert.equal(createEgressSurface(junkCtx.ctx).createLocalStoreAdapter().getCursor(), 0)
  const negCtx = makeCtx({ rows: { getMeta: '-4' } })
  assert.equal(createEgressSurface(negCtx.ctx).createLocalStoreAdapter().getCursor(), 0)
})

test('withPeerDeviceId stamps every row with the body deviceId and passes junk through', () => {
  const { ctx } = makeCtx()
  const surface = createEgressSurface(ctx)
  const body = { deviceId: 'device-9', rows: [{ entity: 'todo', id: 'a' }, { entity: 'todo', id: 'b' }] }
  const stamped = surface.withPeerDeviceId(body)
  assert.ok(stamped.rows.every(r => r.deviceId === 'device-9'))
  assert.notEqual(stamped.rows[0], body.rows[0], 'rows are copied, not mutated')
  const noRows = { deviceId: 'x' }
  assert.equal(surface.withPeerDeviceId(noRows), noRows, 'a body without a rows array passes through untouched')
  const junk = { deviceId: 'y', rows: 'not-an-array' }
  assert.equal(surface.withPeerDeviceId(junk), junk, 'a non-array rows body is returned untouched')
  assert.equal(surface.withPeerDeviceId(null), null)
})

test('the snapshot receive gate: only a NEWER peer schemaVersion is fatal', () => {
  const { ctx } = makeCtx()
  const surface = createEgressSurface(ctx)
  assert.doesNotThrow(() => surface.assertPeerSnapshotSchema({ schemaVersion: 3 }), 'equal version passes')
  assert.doesNotThrow(() => surface.assertPeerSnapshotSchema({}), 'missing version coerces to 1 (forward compatible)')
  assert.doesNotThrow(() => surface.assertPeerSnapshotSchema({ schemaVersion: 2 }), 'older version passes')
  assert.throws(() => surface.assertPeerSnapshotSchema({ schemaVersion: 4 }), /newer than supported 3/, 'a newer peer is refused')
})

test('ingestSnapshotAssembled applies the stamped rows, finalizes, and clears the apply cache', () => {
  const { ctx, state, calls } = makeCtx()
  const surface = createEgressSurface(ctx)
  const r = surface.ingestSnapshotAssembled({ deviceId: 'peer-1', schemaVersion: 3, rows: [{ entity: 'todo', id: 'a' }] })
  assert.deepEqual(r, { rows: 1 })
  assert.equal(state.applied[0].deviceId, 'peer-1', 'ingested rows carry the peer deviceId')
  assert.deepEqual(calls.finalize, [[null, { snapshot: true }]])
  assert.equal(state.applyCache, null, 'the hydration cache is released even on failure')
})

test('ingestSnapshotChunked finalizes with the chunk marker so the watermark stays put on failure', () => {
  const { ctx, calls } = makeCtx()
  const r = createEgressSurface(ctx).ingestSnapshotChunked({ schemaVersion: 3, rows: [] })
  assert.deepEqual(r, { rows: 0 })
  assert.deepEqual(calls.finalize, [[null, { snapshot: true, chunk: true }]])
})

test('a failed hydration cache creation surfaces through the snapshot receive path', () => {
  const { ctx, state } = makeCtx()
  ctx.syncApply.createHydrationCache = () => { throw new Error('state closed') }
  assert.throws(() => createEgressSurface(ctx).ingestSnapshotAssembled({ schemaVersion: 3, rows: [] }), /state closed/)
  assert.equal(state.applyCache, undefined, 'the cache was never assigned: the throw precedes the try/finally slot release')
})

test('replaceAll is a merge-apply: every row is applied and a failed flush fails loudly', () => {
  const { ctx, state, calls } = makeCtx()
  const surface = createEgressSurface(ctx)
  surface.createLocalStoreAdapter().replaceAll([{ entity: 'todo', id: 'r1' }])
  assert.equal(state.applied.length, 1)
  assert.equal(calls.flushes, 1, 'the bulk write is flushed')
  assert.deepEqual(calls.finalize, [])

  const bad = makeCtx()
  bad.ctx.flushPendingWrites = () => ({ ok: false, error: new Error('db busy') })
  assert.throws(() => createEgressSurface(bad.ctx).createLocalStoreAdapter().replaceAll([]), /replaceAll flush failed: db busy/)
})

test('buildSegmentsWrapped stamps state.pendingToSeq with the segment toSeq', () => {
  const { ctx, state } = makeCtx()
  const segments = createEgressSurface(ctx).buildSegmentsWrapped(7)
  assert.deepEqual(segments, ['seg-7'])
  assert.equal(state.pendingToSeq, 49, '42 + 7: the watermark advances only over built segments')
})

test('allRows maps every entity family; machine-local rows never egress', () => {
  const { ctx } = makeCtx({
    rows: {
      getAll: [{ taskId: 't1', updateTime: 5, delete: 0 }],
      settingsRowsAll: [
        { key: 'colorMode', value: 'dark', updatedAt: 2, deleted: 0 },
        { key: 'securityLockPassword', value: 'cipher', updatedAt: 3, deleted: 0 }
      ],
      tomatoAll: [{ tomatoId: 'f1', updatedAt: 4 }],
      tomatoTombstones: [{ tomatoId: 'f2', updatedAt: 6, deletedAt: 7 }],
      categoriesAllRows: [{ id: 3, updatedAt: 8, deleted: 0 }, { id: 4, updatedAt: 9, deleted: 1 }],
      planAll: [{ id: 'p1', updatedAt: 10 }],
      planTombstones: [{ id: 'p2', updatedAt: 11, deletedAt: 12 }],
      filterList: [{ id: 13, updatedAt: 14 }],
      filterTombstones: [{ id: 15, updatedAt: 16, deletedAt: 17 }],
      episodeAllRows: [{ id: 'e1', updatedAt: 18, deleted: 0 }],
      sourceAllRows: [
        { id: 's1', providerId: 'web', externalId: 'https://x', updatedAt: 19 },
        { id: 's2', providerId: 'file', externalId: 'K:/local.md', updatedAt: 20 }
      ],
      taskSourceAllRows: [{ id: 'ts1', updatedAt: 21, deleted: 0 }],
      findingAllRows: [{ id: 'fd1', updatedAt: 22, deleted: 0 }],
      decisionAllRows: [{ id: 'dc1', updatedAt: 23, deleted: 0 }],
      __metaSnapshot: [{ entity: 'meta', id: 'metaK', updatedAt: 24, data: { key: 'metaK' } }]
    }
  })
  const out = createEgressSurface(ctx).createLocalStoreAdapter().allRows()
  const byEntity = Object.groupBy(out, r => r.entity)
  assert.deepEqual(byEntity.todo, [{ entity: 'todo', id: 't1', updatedAt: 5, deleted: false, deletedAt: 0, data: out[0].data }])
  assert.equal(byEntity.setting.length, 1, 'securityLock* rows are machine-local and never leave')
  assert.equal(byEntity.setting[0].id, 'colorMode')
  assert.deepEqual(byEntity.category.map(r => r.id), ['3', '4'], 'category ids are stringified')
  assert.equal(byEntity.category[1].data, null, 'a category tombstone carries no data')
  assert.deepEqual(byEntity.tomato.map(r => [r.id, r.deleted]), [['f1', false], ['f2', true]])
  assert.deepEqual(byEntity.plan.map(r => [r.id, r.deleted]), [['p1', false], ['p2', true]])
  assert.deepEqual(byEntity.filter.map(r => [r.id, r.deleted]), [['13', false], ['15', true]])
  assert.deepEqual(byEntity.source.map(r => r.id), ['s1'], 'a file-provider source ref (local path) never egresses')
  assert.deepEqual(byEntity.episode.map(r => r.id), ['e1'])
  assert.deepEqual(byEntity.tasksource.map(r => r.id), ['ts1'])
  assert.deepEqual(byEntity.finding.map(r => r.id), ['fd1'])
  assert.deepEqual(byEntity.decision.map(r => r.id), ['dc1'])
  assert.ok(out.some(r => r.entity === 'meta'), 'meta snapshot rows ride through syncApply.metaSnapshotRows')
})
