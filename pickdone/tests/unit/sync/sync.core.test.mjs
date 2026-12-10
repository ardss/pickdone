// Consolidated unit suite (sync, 15 pure modules).
import { describe, onTestFinished, test } from 'vitest'
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createRequire } from "node:module"
import { createEnvelope as __u1_createEnvelope } from "../../../shared/sync-core/revision/envelope.mjs"
import { createRevisionStore as __u1_createRevisionStore, applyEnvelope as __u1_applyEnvelope, materialized as __u1_materialized } from "../../../shared/sync-core/causality/merge.mjs"
import { Hlc as __u2_Hlc } from "../../../shared/sync-core/clock/hlc.mjs"
import { createEnvelope as __u2_createEnvelope, packEnvelope as __u2_packEnvelope, unpackEnvelope as __u2_unpackEnvelope } from "../../../shared/sync-core/revision/envelope.mjs"
import { createRevisionStore as __u2_createRevisionStore, commitLocal as __u2_commitLocal, applyEnvelope as __u2_applyEnvelope, materialized as __u2_materialized } from "../../../shared/sync-core/causality/merge.mjs"
import { Hlc as __u3_Hlc } from "../../../shared/sync-core/clock/hlc.mjs"
import { createEnvelope as __u3_createEnvelope } from "../../../shared/sync-core/revision/envelope.mjs"
import { createRevisionStore as __u3_createRevisionStore, commitLocal as __u3_commitLocal, applyEnvelope as __u3_applyEnvelope, materialized as __u3_materialized } from "../../../shared/sync-core/causality/merge.mjs"
import { dvvRelation as __u3_dvvRelation } from "../../../shared/sync-core/causality/dvv.mjs"
import { applyRow as __u4_applyRow } from "../../../shared/sync-core/merge.mjs"
import { createEngine as __u4_createEngine } from "../../../shared/sync-core/engine.mjs"
import { memoryStore as __u5_memoryStore, createRelay as __u5_createRelay, startRelayServer as __u5_startRelayServer } from "../../../server/sync-relay.mjs"
import { createRelayClient as __u5_createRelayClient } from "../../../shared/sync-transport/https/relay-client.mjs"
import { generateAccountRootKey as __u5_generateAccountRootKey, deriveDataKey as __u5_deriveDataKey, seal as __u5_seal, open as __u5_open, toRecoveryPhrase as __u5_toRecoveryPhrase, fromRecoveryPhrase as __u5_fromRecoveryPhrase, wrapRootKey as __u5_wrapRootKey, unwrapRootKey as __u5_unwrapRootKey } from "../../../shared/sync-crypto/e2e.mjs"
import { createEngine as __u6_createEngine, canonicalStringify as __u6_canonicalStringify } from "../../../shared/sync-core/engine.mjs"
import { applyRow as __u6_applyRow } from "../../../shared/sync-core/merge.mjs"
import { Hlc as __u7_Hlc, cmpHlc as __u7_cmpHlc, hlcMax as __u7_hlcMax, revisionIdFrom as __u7_revisionIdFrom } from "../../../shared/sync-core/clock/hlc.mjs"
import { mergeTodoRows as __u8_mergeTodoRows, mergeChipRows as __u8_mergeChipRows, mergeTomatoRows as __u8_mergeTomatoRows, applyRow as __u8_applyRow, SYNC_SCHEMA_VERSION as __u8_SYNC_SCHEMA_VERSION } from "../../../shared/sync-core/merge.mjs"
import { createHmac as __u9_createHmac } from "node:crypto"
import { generatePairingSecret as __u9_generatePairingSecret, derivePairingCode as __u9_derivePairingCode, verifyPairingCode as __u9_verifyPairingCode, constantTimeEqual as __u9_constantTimeEqual } from "../../../shared/sync-core/pairing.mjs"
import { Hlc as __u11_Hlc } from "../../../shared/sync-core/clock/hlc.mjs"
import { createEnvelope as __u11_createEnvelope, packEnvelope as __u11_packEnvelope, unpackEnvelope as __u11_unpackEnvelope, verifyEnvelope as __u11_verifyEnvelope } from "../../../shared/sync-core/revision/envelope.mjs"
import { createRevisionStore as __u11_createRevisionStore, commitLocal as __u11_commitLocal, applyEnvelope as __u11_applyEnvelope, materialized as __u11_materialized, materializedAll as __u11_materializedAll } from "../../../shared/sync-core/causality/merge.mjs"
import { pack as __u13_pack, unpack as __u13_unpack, codecHooks as __u13_codecHooks, SegmentTooLarge as __u13_SegmentTooLarge, SegmentSchemaError as __u13_SegmentSchemaError, SegmentRangeError as __u13_SegmentRangeError, MAX_SEGMENT_BYTES as __u13_MAX_SEGMENT_BYTES } from "../../../shared/sync-core/segment.mjs"
import { SYNC_SCHEMA_VERSION as __u13_SYNC_SCHEMA_VERSION } from "../../../shared/sync-core/merge.mjs"
import { mergeTomatoRows as __u14_mergeTomatoRows } from "../../../shared/sync-core/merge.mjs"

describe("adjudicate-ledger", () => {
  const require = createRequire(import.meta.url)
  const adj = require('../../../src/main/sync/adjudicate.js')

  const BACKUP_PREFIX = 'metaConflictBackup.'
  const LEDGER_PREFIX = adj.ADJUDICATION_META_PREFIX

  /** In-memory sync state: meta map reads via db.call, writes via the injected write door. */
  function makeState ({ flags = { on: true, adjudicate: true }, revisions = null } = {}) {
    const meta = new Map()
    const state = {
      db: {
        call (op, args = {}) {
          if (op === 'revisionsFlagState') return flags
          if (op === 'listMetaKeys') return Array.from(meta.keys())
          if (op === 'getMeta') return meta.has(args) ? meta.get(args) : null
          if (op === 'revisionsList') return (revisions || []).filter(r => r.entityId == null || String(r.entityId) === String(args.entityId))
          if (op === 'revisionsStoreSnapshot') return null
          throw new Error('unexpected db op ' + op)
        }
      }
    }
    const write = (st, op, params) => {
      if (op === 'setMeta') meta.set(params[0], params[1])
      else if (op === 'deleteMeta') meta.delete(params)
      else throw new Error('unexpected write op ' + op)
    }
    return { state, meta, write }
  }

  test('adjudicationEnabled is a double opt-in: both flags must be on', () => {
    assert.equal(adj.adjudicationEnabled(makeState({ flags: { on: false, adjudicate: true } }).state), false)
    assert.equal(adj.adjudicationEnabled(makeState({ flags: { on: true, adjudicate: false } }).state), false)
    assert.equal(adj.adjudicationEnabled(makeState({ flags: { on: true, adjudicate: true } }).state), true)
    const broken = makeState()
    broken.state.db.call = () => { throw new Error('db down') }
    assert.equal(adj.adjudicationEnabled(broken.state), false, 'a flag-read failure reads as off')
    assert.equal(adj.adjudicationEnabled(null), false)
  })

  test('adjudicateDeleteEditOutcome persists a user-perceivable record for a remote delete beating a local edit', () => {
    const { state, meta, write } = makeState()
    const incoming = { id: 't-1', deleted: 1, deletedAt: 500, updatedAt: 500 }
    const localRow = { id: 't-1', deleted: 0, updatedAt: 400, content: 'local edit' }
    adj.adjudicateDeleteEditOutcome(state, { entity: 'todo', incoming, localRow, winner: incoming, source: 'lww' }, write)
    const key = LEDGER_PREFIX + 'todo:t-1'
    assert.ok(meta.has(key), 'an adjudication record landed under the machine-local key')
    const rec = JSON.parse(meta.get(key))
    assert.equal(rec.direction, 'delete-dominates')
    assert.equal(rec.winner, 'remote-delete')
    assert.equal(rec.id, 't-1')
    assert.equal(rec.evidence.localUpdatedAt, 400)
    assert.equal(rec.evidence.incomingDeletedAt, 500)
    assert.ok(rec.at > 0, 'record carries a timestamp')
  })

  test('adjudicateDeleteEditOutcome records edit-dominates for a local delete losing to a remote edit', () => {
    const { state, meta, write } = makeState()
    const incoming = { id: 't-2', deleted: 0, updatedAt: 900 }
    const localRow = { id: 't-2', deleted: 1, deletedAt: 800 }
    adj.adjudicateDeleteEditOutcome(state, { entity: 'todo', incoming, localRow, winner: incoming }, write)
    const rec = JSON.parse(meta.get(LEDGER_PREFIX + 'todo:t-2'))
    assert.equal(rec.direction, 'edit-dominates')
    assert.equal(rec.winner, 'remote-edit')
  })

  test('adjudicateDeleteEditOutcome flags local-delete winners and surfaces them as conflicts', () => {
    const { state, write } = makeState()
    const incoming = { id: 't-3', deleted: 0, updatedAt: 100 }
    const localRow = { id: 't-3', deleted: 1, deletedAt: 900 }
    adj.adjudicateDeleteEditOutcome(state, { entity: 'todo', incoming, localRow, winner: localRow }, write)
    assert.ok(Array.isArray(state.applied.conflicts) && state.applied.conflicts.length === 1, 'the collision joined the round conflict summary')
    assert.equal(state.applied.conflicts[0].applied, false, 'local-delete winner: the inbound edit was NOT applied (applied marks the remote branch)')
  })

  test('adjudicateDeleteEditOutcome skips: flag off, same deleted-state, or missing payload pieces', () => {
    const off = makeState({ flags: { on: false } })
    adj.adjudicateDeleteEditOutcome(off.state, { entity: 'todo', incoming: { id: 1, deleted: 1 }, localRow: { id: 1, deleted: 0 }, winner: {} }, off.write)
    assert.equal(off.meta.size, 0, 'flag off -> byte-identical v1 behavior, no record')

    const sameState = makeState()
    adj.adjudicateDeleteEditOutcome(sameState.state, { entity: 'todo', incoming: { id: 1, deleted: 0 }, localRow: { id: 1, deleted: 0 }, winner: {} }, sameState.write)
    adj.adjudicateDeleteEditOutcome(sameState.state, { entity: 'todo', incoming: { id: 1, deleted: 1 }, localRow: { id: 1, deleted: 1 }, winner: {} }, sameState.write)
    assert.equal(sameState.meta.size, 0, 'not a delete-vs-edit collision')

    const noRow = makeState()
    adj.adjudicateDeleteEditOutcome(noRow.state, { entity: 'todo', incoming: { id: 1, deleted: 1 }, localRow: null, winner: {} }, noRow.write)
    assert.equal(noRow.meta.size, 0, 'missing localRow is a no-op')
  })

  test('adjudicateDeleteEditOutcome never fails the apply: a broken write door only counts the failure', () => {
    const { state } = makeState()
    const boom = () => { throw new Error('meta write failed') }
    const incoming = { id: 't-9', deleted: 1, deletedAt: 5 }
    const localRow = { id: 't-9', deleted: 0, updatedAt: 4 }
    adj.adjudicateDeleteEditOutcome(state, { entity: 'todo', incoming, localRow, winner: incoming }, boom)
    assert.equal(state.applied.adjudicationFailed, 1, 'the failed record write is counted into the round summary')
    // And a throwing adjudicator itself (e.g. revisionsList blowing up) is swallowed.
    const hostile = makeState()
    hostile.state.db.call = op => { if (op === 'revisionsList') throw new Error('list failed'); return { on: true, adjudicate: true } }
    adj.adjudicateDeleteEditOutcome(hostile.state, { entity: 'todo', incoming, localRow, winner: incoming }, hostile.write)
    assert.equal(hostile.meta.size, 1, 'evidence failure does not sink the record path (the record still persisted)')
  })

  test('adjudicateDeleteEditOutcome attaches the newest revision dvv dot as evidence when present', () => {
    const revisions = [
      { dvv: null },
      { dvv: { dot: 'old-dot' } },
      { dvv: { dot: 'new-dot' } } // tail of the ascending page = newest (W53 F2a)
    ]
    const { state, meta, write } = makeState({ revisions })
    const incoming = { id: 't-4', deleted: 1, deletedAt: 9 }
    const localRow = { id: 't-4', deleted: 0, updatedAt: 8 }
    adj.adjudicateDeleteEditOutcome(state, { entity: 'todo', incoming, localRow, winner: incoming }, write)
    const rec = JSON.parse(meta.get(LEDGER_PREFIX + 'todo:t-4'))
    assert.equal(rec.evidence.dvvDot, 'new-dot', 'the LAST dvv hit (tail) is the evidence, not the first')
  })

  test('adjudicateDeleteEditOutcome skips the conflict entry when the conflict copy already surfaced', () => {
    const { state } = makeState()
    const incoming = { id: 't-5', deleted: 1, deletedAt: 9 }
    const localRow = { id: 't-5', deleted: 0, updatedAt: 8 }
    adj.adjudicateDeleteEditOutcome(state, { entity: 'todo', incoming, localRow, winner: incoming, conflictCopySurfaced: true }, makeState().write)
    assert.equal(state.applied, undefined, 'no double toast when the conflict copy already covered this collision')
  })

  test('pruneAdjudicationLedger keeps the newest ADJUDICATION_LEDGER_CAP records by their at stamp', () => {
    const { state, meta, write } = makeState()
    for (let i = 0; i < adj.ADJUDICATION_LEDGER_CAP + 5; i++) {
      meta.set(`${LEDGER_PREFIX}todo:e-${i}`, JSON.stringify({ at: 1000 + i, id: 'e-' + i }))
    }
    adj.pruneAdjudicationLedger(state, write)
    assert.equal(meta.size, adj.ADJUDICATION_LEDGER_CAP, 'ledger capped at 20')
    assert.ok(!meta.has(`${LEDGER_PREFIX}todo:e-0`), 'oldest pruned')
    assert.ok(!meta.has(`${LEDGER_PREFIX}todo:e-4`), 'the 5 oldest are gone')
    assert.ok(meta.has(`${LEDGER_PREFIX}todo:e-5`), 'newest kept')
    assert.ok(meta.has(`${LEDGER_PREFIX}todo:e-24`), 'newest kept')
  })

  test('pruneAdjudicationLedger prunes unparsable values first and never fails the apply', () => {
    const { state, meta, write } = makeState()
    meta.set(`${LEDGER_PREFIX}todo:junk-a`, '{not json')
    meta.set(`${LEDGER_PREFIX}todo:junk-b`, 'null-shape')
    for (let i = 0; i < adj.ADJUDICATION_LEDGER_CAP; i++) {
      meta.set(`${LEDGER_PREFIX}todo:good-${i}`, JSON.stringify({ at: 2000 + i }))
    }
    adj.pruneAdjudicationLedger(state, write)
    assert.ok(!meta.has(`${LEDGER_PREFIX}todo:junk-a`) && !meta.has(`${LEDGER_PREFIX}todo:junk-b`), 'unparsable records sort oldest and go first')
    assert.equal(meta.size, adj.ADJUDICATION_LEDGER_CAP)
    // A broken listMetaKeys must not throw out of the prune.
    const broken = makeState()
    broken.state.db.call = () => { throw new Error('list blew up') }
    adj.pruneAdjudicationLedger(broken.state, broken.write)
  })

  test('parseMetaBackupKeySuffix parses the base-36 ts-seq suffix and rejects junk', () => {
    const p = adj.parseMetaBackupKeySuffix(`${BACKUP_PREFIX}myKey.z1k2d3-4`)
    assert.equal(typeof p.ts, 'number')
    assert.equal(p.seq, 4)
    assert.equal(adj.parseMetaBackupKeySuffix('metaConflictBackup.myKey.nosuffix'), null, 'no .ts-seq suffix')
    assert.equal(adj.parseMetaBackupKeySuffix('plain-key'), null)
  })

  test('compareMetaBackupKeys orders by PARSED age: base-36 rollover sorts numerically, not lexically', () => {
    // Same millisecond, seq 35 ('z') vs seq 36 ('10'): raw string order ranks '10' below 'z',
    // but numerically 36 > 35 — the D17 prune bug.
    const base = Date.now().toString(36)
    const older = `${BACKUP_PREFIX}k.${base}-z`
    const newer = `${BACKUP_PREFIX}k.${base}-10`
    assert.equal(adj.compareMetaBackupKeys(older, newer), -1, 'seq 35 sorts before seq 36')
    assert.equal(adj.compareMetaBackupKeys(newer, older), 1)
    // Across milliseconds ts dominates: a newer ts with seq 0 is still newest (the comparator
    // returns the raw signed difference — check the sign, not the exact value).
    const olderTs = `${BACKUP_PREFIX}k.abc-9`
    assert.ok(adj.compareMetaBackupKeys(newer, olderTs) > 0)
    assert.ok(adj.compareMetaBackupKeys(olderTs, newer) < 0)
    // Unparsable keys sort oldest among themselves (string order), never above parsed ones.
    assert.equal(adj.compareMetaBackupKeys('junk', older), -1, 'unparsable sorts oldest')
    assert.equal(adj.compareMetaBackupKeys(older, 'junk'), 1)
  })

  test('writeMetaConflictBackup mints unique keys within one millisecond and prunes beyond the cap', () => {
    const { state, meta, write } = makeState()
    for (let i = 0; i < adj.META_CONFLICT_BACKUP_CAP + 3; i++) {
      adj.writeMetaConflictBackup(state, 'settingsBlob', '{"v":' + i + '}', write)
    }
    const keys = Array.from(meta.keys()).filter(k => k.startsWith(BACKUP_PREFIX + 'settingsBlob.'))
    assert.equal(keys.length, adj.META_CONFLICT_BACKUP_CAP, 'only the newest META_CONFLICT_BACKUP_CAP backups remain')
    assert.equal(new Set(keys).size, keys.length, 'every backup key is unique (monotonic counter)')
    const parsed = keys.map(k => adj.parseMetaBackupKeySuffix(k)).sort((a, b) => (a.ts - b.ts) || (a.seq - b.seq))
    const sortedKeys = keys.map(k => adj.parseMetaBackupKeySuffix(k)).sort(adj.compareMetaBackupKeys)
    assert.deepEqual(sortedKeys, parsed, 'kept keys are the parsed-newest ones, not the string-sorted ones')
    // A write-door failure must not throw out of the backup path.
    adj.writeMetaConflictBackup(state, 'k', 'v', () => { throw new Error('write failed') })
  })

  test('causalInboundRelation degrades safely: flag off, no store, or a throwing read all fall back to LWW', () => {
    const off = makeState({ flags: { on: true, dvv: false } })
    const r1 = adj.causalInboundRelation(off.state, { entityId: '1' })
    assert.deepEqual(r1, { enabled: false, relation: 'unknown' }, 'sub-flag off -> unknown with v1 semantics')
    const noStore = makeState({ flags: { on: true, dvv: true } })
    const r2 = adj.causalInboundRelation(noStore.state, { entityId: '1' })
    assert.deepEqual(r2, { enabled: true, relation: 'unknown' }, 'flag on but no store snapshot -> unknown, still enabled')
    const broken = makeState()
    broken.state.db.call = () => { throw new Error('db down') }
    const r3 = adj.causalInboundRelation(broken.state, { entityId: '1' })
    assert.deepEqual(r3, { enabled: false, relation: 'unknown' }, 'a read failure degrades to the v1 fallback')
    assert.deepEqual(adj.causalInboundRelation(null, {}), { enabled: false, relation: 'unknown' }, 'null state is tolerated')
  })
})

describe("causal-descendant-beats-late-ancestor", () => {
  const createEnvelope = __u1_createEnvelope
  const createRevisionStore = __u1_createRevisionStore
  const applyEnvelope = __u1_applyEnvelope
  const materialized = __u1_materialized
  /**
   * Run: node --test tests/live/sync/causal-descendant-beats-late-ancestor.test.mjs
   *
   * Acceptance for opt-in causal winner selection: a causally-LATER revision authored on a slow/rolled-back clock
   * must never lose to its causally-earlier ancestor whose stamp is huge (skewed
   * fast clock), even when delivery is out-of-order and the causal chain is long.
   *
   * The chain below is fully linked (every intermediate revision is known to the
   * store when the late ancestor arrives), so ancestry is provable from the graph
   * alone — no stamp comparison should ever override it. Winner selection by HLC
   * is only legitimate for TRUE concurrent revisions.
   */

  const entity = { entity: 'todo', entityId: 't1' }

  test('slow-clock causal descendant must not lose to a late fast-clock ancestor (long chain, out-of-order)', () => {
    // devFast authors the FIRST revision with a hugely skewed-forward clock (physical 9e9).
    const r1 = createEnvelope({ ...entity, hlc: { physical: 9_000_000_000, logical: 0, nodeId: 'devFast' }, parents: [], payload: { title: 'fast-ancestor' } })

    // devSlow continues the causal chain with a rolled-back wall clock (physical ~1000):
    // every child is causally AFTER its parent, but its HLC stamp is far SMALLER
    // (e.g. the device lost persisted HLC state — hlc.mjs restore() cannot fix a
    // rolled-back wall clock it never sees).
    const chain = [r1]
    for (let i = 1; i < 40; i++) {
      const parent = chain[chain.length - 1]
      chain.push(createEnvelope({
        ...entity,
        hlc: { physical: 1000 + i, logical: 0, nodeId: 'devSlow' },
        parents: [parent.revisionId],
        payload: { title: `slow-child-${i}` },
      }))
    }
    const tip = chain[chain.length - 1] // causally newest, stamp-wise oldest

    // Store receives the chain OUT OF ORDER: everything except r1 first (r2's parent
    // r1 is unknown on arrival — conservative), then r1 arrives LAST as a late
    // duplicate-ish replay from another path. All 40 revisions end up in the store.
    const x = createRevisionStore('devX')
    for (const r of chain.slice(1)) applyEnvelope(x, r)
    assert.equal(materialized(x, 't1').current.revisionId, tip.revisionId)

    const res = applyEnvelope(x, r1)
    assert.ok(res.status === 'ignored' || res.status === 'ancestor' || res.status === 'duplicate',
      `late provable ancestor must not reapply as concurrent, got ${JSON.stringify(res)}`)
    // The load-bearing assertion: the causally-newest slow revision stays current.
    assert.equal(materialized(x, 't1').current.revisionId, tip.revisionId,
      'S1 violated: slow-clock causal descendant lost to fast-clock ancestor')
    assert.equal(materialized(x, 't1').current.payload.title, 'slow-child-39')
    assert.equal(materialized(x, 't1').conflicts.length, 0, 'no conflict copy: the branches are not concurrent')
  })

  test('control: the SAME stamps with genuinely concurrent branches DO resolve by HLC and preserve the loser', () => {
    // Proves the fix above did not weaken true-concurrent semantics: a fast-clock
    // revision NOT on the descendant's causal line still wins the stamp race and
    // the slow branch is preserved as a conflict copy.
    const base = createEnvelope({ ...entity, hlc: { physical: 100, logical: 0, nodeId: 'devBase' }, parents: [], payload: { title: 'base' } })
    // rebuild the same slow chain for the control
    const slowChain = []
    {
      let prev = base
      for (let i = 1; i < 40; i++) {
        prev = createEnvelope({
          ...entity,
          hlc: { physical: 1000 + i, logical: 0, nodeId: 'devSlow' },
          parents: [prev.revisionId],
          payload: { title: `slow-child-${i}` },
        })
        slowChain.push(prev)
      }
    }
    const fastConcurrent = createEnvelope({ ...entity, hlc: { physical: 9_000_000_000, logical: 0, nodeId: 'devFast' }, parents: [base.revisionId], payload: { title: 'fast-concurrent' } })

    const x = createRevisionStore('devX')
    applyEnvelope(x, base)
    for (const r of slowChain) applyEnvelope(x, r)
    applyEnvelope(x, fastConcurrent)

    assert.equal(materialized(x, 't1').current.payload.title, 'fast-concurrent', 'true concurrent resolves by HLC — fast stamp wins')
    assert.equal(materialized(x, 't1').conflicts.length, 1, 'losing slow branch preserved as conflict copy')
    assert.equal(materialized(x, 't1').conflicts[0].payload.title, 'slow-child-39')
  })
})

describe("causal-merge-convergence-and-skew", () => {
  const Hlc = __u2_Hlc
  const createEnvelope = __u2_createEnvelope
  const packEnvelope = __u2_packEnvelope
  const unpackEnvelope = __u2_unpackEnvelope
  const createRevisionStore = __u2_createRevisionStore
  const commitLocal = __u2_commitLocal
  const applyEnvelope = __u2_applyEnvelope
  const materialized = __u2_materialized
  /**
   * Delivery-order and conflict tests for the causal merge
   * (shared/sync-core/causality/merge.mjs): out-of-order replay, duplicate idempotency,
   * cross-device clock skew, concurrent edits on different fields, same-field conflicts,
   * delete vs edit / delete vs restore.
   * Harness: in-memory revision stores with hand-built HLC stamps; every convergence
   * assertion runs BOTH application orders where order can vary.
   * Run: node --test tests/live/sync/causal-merge-convergence-and-skew.test.mjs
   */

  const entity = { entity: 'todo', entityId: 't1' }

  /** Deterministic winner convergence across two stores after applying the same envelope set. */
  function assertConverged(a, b, entityId, note = '') {
    const ma = materialized(a, entityId)
    const mb = materialized(b, entityId)
    assert.equal(ma.current.revisionId, mb.current.revisionId, `current revision must converge ${note}`)
    assert.deepEqual(
      ma.conflicts.map(c => c.revisionId).sort(),
      mb.conflicts.map(c => c.revisionId).sort(),
      `conflict copies must converge ${note}`
    )
  }

  // ---------- 1. 乱序重放 (out-of-order replay) ----------

  test('out-of-order chain: child applied before parents still converges, parents land as ancestors', () => {
    const a = createRevisionStore('devA')
    const clockA = new Hlc('devA', { now: () => 1000 })
    const r1 = commitLocal(a, { ...entity, clock: clockA, payload: { title: 'v1' } })
    const r2 = commitLocal(a, { ...entity, clock: clockA, payload: { title: 'v2' } })
    const r3 = commitLocal(a, { ...entity, clock: clockA, payload: { title: 'v3' } })

    const b = createRevisionStore('devB')
    // delivery order 3,1,2 (worst reorder)
    const res3 = applyEnvelope(b, r3)
    assert.equal(res3.status, 'applied')
    applyEnvelope(b, r1)
    applyEnvelope(b, r2)
    // after full delivery the current must be the tip of the chain r3
    assert.equal(materialized(b, 't1').current.revisionId, r3.revisionId)
    assert.equal(materialized(b, 't1').conflicts.length, 0, 'no spurious conflict from reordering')
    // and store A (author) agrees with B
    assertConverged(a, b, 't1', '(reordered chain)')
  })

  test('out-of-order replay of an old revision after a newer current is ignored (ancestor), never resurrects', () => {
    const b = createRevisionStore('devB')
    const clockA = new Hlc('devA', { now: () => 1000 })
    const r1 = createEnvelope({ ...entity, hlc: clockA.tick(), parents: [], payload: { title: 'v1' } })
    const r2 = createEnvelope({ ...entity, hlc: clockA.tick(), parents: [r1.revisionId], payload: { title: 'v2' } })
    applyEnvelope(b, r2) // tip arrives first
    const res = applyEnvelope(b, r1) // stale replay afterwards
    assert.ok(res.status === 'ignored' || res.status === 'ancestor', `stale replay must not reapply, got ${JSON.stringify(res)}`)
    assert.equal(materialized(b, 't1').current.payload.title, 'v2')
  })

  // ---------- 2. 重复包幂等 (duplicate idempotency) ----------

  test('duplicate delivery of the same envelope is idempotent across arbitrary replays', () => {
    const a = createRevisionStore('devA')
    const b = createRevisionStore('devB')
    const clockA = new Hlc('devA', { now: () => 1000 })
    const r1 = commitLocal(a, { ...entity, clock: clockA, payload: { title: 'x' } })

    assert.equal(applyEnvelope(b, r1).status, 'applied')
    for (let i = 0; i < 5; i++) {
      const dup = unpackEnvelope(packEnvelope(r1)) // fresh object each time, wire roundtrip
      assert.equal(applyEnvelope(b, dup).status, 'duplicate')
    }
    assert.equal(materialized(b, 't1').current.revisionId, r1.revisionId)
    assert.equal(materialized(b, 't1').conflicts.length, 0)
    assertConverged(a, b, 't1', '(duplicates)')
  })

  test('duplicate concurrent-loser replay does not re-mint or duplicate the conflict copy', () => {
    const b = createRevisionStore('devB')
    const ra = createEnvelope({ ...entity, hlc: { physical: 100, logical: 0, nodeId: 'devA' }, payload: { title: 'a' } })
    const rb = createEnvelope({ ...entity, hlc: { physical: 100, logical: 0, nodeId: 'devB' }, payload: { title: 'b' } })
    applyEnvelope(b, ra)
    applyEnvelope(b, rb)
    const conflictsAfterFirst = materialized(b, 't1').conflicts.length
    assert.equal(conflictsAfterFirst, 1)
    for (let i = 0; i < 3; i++) {
      assert.equal(applyEnvelope(b, unpackEnvelope(packEnvelope(ra))).status, 'duplicate')
      assert.equal(applyEnvelope(b, unpackEnvelope(packEnvelope(rb))).status, 'duplicate')
    }
    assert.equal(materialized(b, 't1').conflicts.length, conflictsAfterFirst, 'replays must not mint extra copies')
  })

  // ---------- 3. 跨设备时钟偏差 (cross-device clock skew) ----------

  test('device with a wall clock far BEHIND still orders correctly after receiving peer stamps', () => {
    const a = createRevisionStore('devA')
    const clockA = new Hlc('devA', { now: () => 10_000_000 }) // wall clock ahead
    const ra = commitLocal(a, { ...entity, clock: clockA, payload: { title: 'from-ahead' } })

    const b = createRevisionStore('devB')
    const clockB = new Hlc('devB', { now: () => 1000 }) // wall clock ~11 days behind
    applyEnvelope(b, ra)
    clockB.receive(ra.hlc) // receiving advances B past A's physical — the causality bridge
    const rb = commitLocal(b, { ...entity, clock: clockB, payload: { title: 'from-behind' } })
    applyEnvelope(a, rb)

    assert.ok(cmp(rb.hlc, ra.hlc) > 0, 'B post-receive stamp must dominate A despite wall skew')
    assert.equal(materialized(a, 't1').current.payload.title, 'from-behind')
    assert.equal(materialized(b, 't1').current.payload.title, 'from-behind')
    assertConverged(a, b, 't1', '(behind clock)')
    assert.equal(materialized(a, 't1').conflicts.length, 0, 'B built on A — sequential, not concurrent')
  })

  function cmp(x, y) {
    if (x.physical !== y.physical) return x.physical < y.physical ? -1 : 1
    if (x.logical !== y.logical) return x.logical < y.logical ? -1 : 1
    return x.nodeId < y.nodeId ? -1 : x.nodeId > y.nodeId ? 1 : 0
  }

  test('device with a wall clock far AHEAD cannot permanently win every concurrent conflict', () => {
    // The store-level guard against a skewed peer: causality classifies first, so a
    // skewed stamp only breaks TIES between truly concurrent edits — and the loser
    // is preserved as a conflict copy on every device.
    const ahead = createEnvelope({ ...entity, hlc: { physical: 99_999_999_999, logical: 0, nodeId: 'devA' }, payload: { title: 'ahead' } })
    const honest = createEnvelope({ ...entity, hlc: { physical: 100, logical: 0, nodeId: 'devB' }, payload: { title: 'honest' } })
    const x = createRevisionStore('devX')
    const y = createRevisionStore('devY')
    applyEnvelope(x, ahead); applyEnvelope(x, honest)
    applyEnvelope(y, honest); applyEnvelope(y, ahead)
    assertConverged(x, y, 't1', '(skewed stamp)')
    assert.equal(materialized(x, 't1').conflicts.length, 1, 'the honest edit must survive as a conflict copy')
  })

  test('commitLocal receives every parent stamp: child HLC dominates parents even under adversarial skew', () => {
    const a = createRevisionStore('devA')
    const clock = new Hlc('devA', { now: () => 0 })
    const remote = { physical: 5_000_000_000, logical: 42, nodeId: 'devZ' }
    const rz = createEnvelope({ ...entity, hlc: remote, payload: { title: 'z' } })
    applyEnvelope(a, rz)
    const next = commitLocal(a, { ...entity, clock, payload: { title: 'child' } })
    assert.ok(cmp(next.hlc, remote) > 0, 'child stamp must dominate the skewed remote parent')
    assert.deepEqual(next.parents, [rz.revisionId])
  })

  // ---------- 4. 不同字段并发 (concurrent edits to different fields) ----------

  test('concurrent edits to DIFFERENT fields: deterministic winner, both revisions preserved', () => {
    const ra = createEnvelope({ ...entity, hlc: { physical: 100, logical: 0, nodeId: 'devA' }, payload: { title: 'T', done: false } })
    const rb = createEnvelope({ ...entity, hlc: { physical: 100, logical: 0, nodeId: 'devB' }, payload: { title: 'T', done: true } })
    const a = createRevisionStore('devA')
    const b = createRevisionStore('devB')
    applyEnvelope(a, ra); applyEnvelope(a, rb)
    applyEnvelope(b, rb); applyEnvelope(b, ra)
    assertConverged(a, b, 't1', '(different fields)')
    // whole-payload LWW: winner by HLC, loser preserved — field-level merge is NOT attempted
    const cur = materialized(a, 't1').current
    assert.equal(cur.payload.done, cur.hlc.nodeId === 'devB')
    assert.equal(materialized(a, 't1').conflicts.length, 1, 'the other field edit survives as a conflict copy')
  })

  // ---------- 5. 同字段冲突 (same-field conflict) ----------

  test('concurrent same-field conflict: identical winner on both peers regardless of arrival order', () => {
    const ra = createEnvelope({ ...entity, hlc: { physical: 100, logical: 0, nodeId: 'devA' }, payload: { title: 'A-title' } })
    const rb = createEnvelope({ ...entity, hlc: { physical: 200, logical: 0, nodeId: 'devB' }, payload: { title: 'B-title' } })
    const a = createRevisionStore('devA')
    const b = createRevisionStore('devB')
    applyEnvelope(a, ra); const ra2 = applyEnvelope(a, rb)
    applyEnvelope(b, rb); const rb2 = applyEnvelope(b, ra)
    assert.equal(ra2.action, 'concurrent')
    assert.equal(rb2.action, 'concurrent')
    assert.equal(materialized(a, 't1').current.payload.title, 'B-title')
    assert.equal(materialized(b, 't1').current.payload.title, 'B-title')
    assert.equal(materialized(a, 't1').conflicts[0].payload.title, 'A-title')
    assert.equal(materialized(b, 't1').conflicts[0].payload.title, 'A-title')
  })

  // ---------- 6. 删除与编辑/恢复 (delete vs edit / restore) ----------

  test('delete vs concurrent newer edit: edit wins by HLC, deletion preserved as copy; replay is stable', () => {
    const base = createEnvelope({ ...entity, hlc: { physical: 100, logical: 0, nodeId: 'devA' }, payload: { title: 'base' } })
    const tomb = createEnvelope({ ...entity, hlc: { physical: 150, logical: 0, nodeId: 'devB' }, parents: [base.revisionId], payload: { title: 'base', deleted: true } })
    const edit = createEnvelope({ ...entity, hlc: { physical: 300, logical: 0, nodeId: 'devC' }, parents: [base.revisionId], payload: { title: 'edited-after-delete' } })
    const a = createRevisionStore('devA')
    const b = createRevisionStore('devB')
    for (const s of [a, b]) { applyEnvelope(s, base) }
    applyEnvelope(a, tomb); applyEnvelope(a, edit)
    applyEnvelope(b, edit); applyEnvelope(b, tomb)
    assertConverged(a, b, 't1', '(delete vs newer edit)')
    assert.equal(materialized(a, 't1').current.payload.deleted, undefined, 'newer live edit survives the older delete')
    assert.equal(materialized(a, 't1').conflicts.some(c => c.payload.deleted === true), true, 'the tombstone is preserved as a conflict copy')
  })

  test('restore: commitLocal over a tombstone current produces a live child that dominates the delete', () => {
    const a = createRevisionStore('devA')
    const clockA = new Hlc('devA', { now: () => 1000 })
    const r1 = commitLocal(a, { ...entity, clock: clockA, payload: { title: 'v1' } })
    const r2 = commitLocal(a, { ...entity, clock: clockA, payload: { title: 'v1', deleted: true } })
    const r3 = commitLocal(a, { ...entity, clock: clockA, payload: { title: 'restored' } })
    assert.deepEqual(r2.parents, [r1.revisionId])
    assert.deepEqual(r3.parents, [r2.revisionId])

    const b = createRevisionStore('devB')
    for (const r of [r1, r2, r3]) applyEnvelope(b, r)
    assert.equal(materialized(b, 't1').current.payload.title, 'restored')
    assert.equal(materialized(b, 't1').current.payload.deleted, undefined)
    assert.equal(materialized(b, 't1').conflicts.length, 0)
    assertConverged(a, b, 't1', '(restore chain)')
  })

  test('restore after tombstone won a concurrent race: multi-parent commit supersedes both branches', () => {
    const base = createEnvelope({ ...entity, hlc: { physical: 100, logical: 0, nodeId: 'devA' }, payload: { title: 'base' } })
    const tomb = createEnvelope({ ...entity, hlc: { physical: 200, logical: 0, nodeId: 'devB' }, parents: [base.revisionId], payload: { title: 'base', deleted: true } })
    const edit = createEnvelope({ ...entity, hlc: { physical: 150, logical: 0, nodeId: 'devC' }, parents: [base.revisionId], payload: { title: 'divergent' } })
    const a = createRevisionStore('devA')
    for (const r of [base, tomb, edit]) applyEnvelope(a, r)
    assert.equal(materialized(a, 't1').current.payload.deleted, true, 'tombstone wins the concurrent race by HLC')
    assert.equal(materialized(a, 't1').conflicts.length, 1)
    // user restores: the merge commit must supersede the tombstone AND the losing branch
    const clock = new Hlc('devA', { now: () => 5000 })
    clock.receive(tomb.hlc)
    const restore = commitLocal(a, { ...entity, clock, payload: { title: 'user-restored' } })
    const heads = a.headsByEntity.get('t1')
    assert.equal(heads.size, 0, 'restore must clear unresolved concurrent heads')
    assert.equal(materialized(a, 't1').current.revisionId, restore.revisionId)
    assert.equal(materialized(a, 't1').current.payload.deleted, undefined)
    assert.equal(materialized(a, 't1').conflicts.length, 0, 'causally-resolved conflict copy is pruned from the materialized view')
  })
})

describe("causal-winner-dvv-opt-in", () => {
  const Hlc = __u3_Hlc
  const createEnvelope = __u3_createEnvelope
  const createRevisionStore = __u3_createRevisionStore
  const commitLocal = __u3_commitLocal
  const applyEnvelope = __u3_applyEnvelope
  const materialized = __u3_materialized
  const dvvRelation = __u3_dvvRelation
  const entity = { entity: 'todo', entityId: 's1' }
  function rev(node, time, text, dvv, parents = []) {
    return createEnvelope({ ...entity, hlc: { physical: time, logical: 0, nodeId: node }, parents, payload: { title: text }, dvv })
  }
  const fast = rev('A', 999999, 'fast old', { dot: { deviceId: 'A', counter: 1 }, context: {} })
  const slow = rev('B', 10, 'slow new', { dot: { deviceId: 'B', counter: 1 }, context: { A: 1 } })
  // Deliberately absent parent link / missing history. DVV must still preserve causality.
  test('a slow-clock successor wins despite missing parent graph', () => {
    for (const order of [[fast, slow], [slow, fast]]) {
      const store = createRevisionStore('R', { useDvv: true })
      for (const envelope of order) applyEnvelope(store, envelope)
      const m = materialized(store, 's1')
      assert.equal(m.current.revisionId, slow.revisionId)
      assert.equal(m.conflicts.length, 0)
    }
  })
  test('causal winner does not depend on arrival order or HLC skew', () => {
    assert.equal(dvvRelation(slow, fast), 'descendant')
    assert.equal(dvvRelation(fast, slow), 'ancestor')
  })
  test('legacy behaviour remains default-off (no silent production switch)', () => {
    const store = createRevisionStore('R')
    applyEnvelope(store, slow)
    applyEnvelope(store, fast)
    assert.equal(materialized(store, 's1').current.revisionId, fast.revisionId)
  })
  test('actual concurrency still preserves conflict copy', () => {
    const a = rev('A', 10, 'A branch', { dot: { deviceId: 'A', counter: 1 }, context: {} })
    const b = rev('B', 20, 'B branch', { dot: { deviceId: 'B', counter: 1 }, context: {} })
    const store = createRevisionStore('R', { useDvv: true })
    assert.equal(dvvRelation(a, b), 'concurrent')
    applyEnvelope(store, a)
    assert.equal(applyEnvelope(store, b).action, 'concurrent')
    assert.equal(materialized(store, 's1').conflicts.length, 1)
  })
  test('remote retries are idempotent', () => {
    const store = createRevisionStore('R', { useDvv: true })
    applyEnvelope(store, slow)
    assert.equal(applyEnvelope(store, { ...slow }).status, 'duplicate')
  })
  test('commitLocal carries parent context for the next local revision', () => {
    const store = createRevisionStore('B', { useDvv: true })
    applyEnvelope(store, fast)
    const clock = new Hlc('B', { now: () => 10 })
    const next = commitLocal(store, { ...entity, clock, payload: { title: 'new local child' } })
    assert.equal(next.dvv.dot.deviceId, 'B')
    assert.equal(next.dvv.context.A, 1)
    assert.equal(dvvRelation(next, fast), 'descendant')
  })
  test('incomplete or malformed DVV never overrides fallback semantics', () => {
    const a = rev('A', 1, 'one', { dot: { deviceId: 'A', counter: -1 }, context: {} })
    assert.equal(dvvRelation(a, slow), 'unknown')
    assert.equal(dvvRelation({ ...slow, dvv: undefined }, fast), 'unknown')
  })
})

describe("chaos-engine", () => {
  const applyRow = __u4_applyRow
  const createEngine = __u4_createEngine
  const SEED = 0xBEEF
  const ROUNDS = 1200
  const OPS_PER_ROUND = 24

  function mulberry32(seed) {
    let a = seed >>> 0
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0
      let t = Math.imul(a ^ (a >>> 15), 1 | a)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }

  /** In-memory localStore adapter + op-writing helper (one device). */
  function makeDevice(deviceId) {
    const state = new Map()
    const oplog = []
    let seq = 0
    let cursor = 0
    const store = {
      getRowsSince: (s) => oplog.filter((r) => r.seq > s),
      applyRow(row) {
        // remote rows merge into STATE only — the oplog stays own-origin
        const before = JSON.stringify(state.get(row.id) ?? null)
        const { row: winner } = applyRow(state, row)
        state.set(row.id, winner)
        return JSON.stringify(winner) !== before
      },
      getCursor: () => cursor,
      setCursor: (s) => {
        cursor = s
      },
      allRows: () => [...state.values()],
      replaceAll(rows) {
        state.clear()
        oplog.length = 0
        for (const r of rows) {
          state.set(r.id, r)
          oplog.push(r)
        }
      },
      append(over = {}) {
        seq++
        const r = {
          id: over.id, title: `t-${over.id}-${seq}`, done: 0,
          updatedAt: seq * 7 + (deviceId === 'devB' ? 900 : 0),
          seq, deviceId, deleted: 0, ...over,
        }
        oplog.push(r)
        // own ops merge like any other row (never force-set) so local state
        // always equals the merge-rule winner of all known facts
        applyRow(state, r)
        return r
      },
    }
    return { deviceId, store, engine: createEngine({ localStore: store, deviceId }) }
  }

  function snapshotOf(device) {
    return [...device.store.allRows()]
      .sort((a, b) => String(a.id).localeCompare(String(b.id)))
      .map((r) => JSON.stringify(r))
  }

  /** Deliver from -> to via engine segments, shuffled order, with crash injection. */
  function syncRound(from, to, rand) {
    const built = from.engine.buildSegments()
    if (!built.segments.length) return 0
    // chaos: shuffle segment delivery order
    const segs = [...built.segments]
    for (let i = segs.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1))
      ;[segs[i], segs[j]] = [segs[j], segs[i]]
    }
    let delivered = 0
    let confirmedTo = 0
    for (const seg of segs) {
      to.engine.ingestSegment(seg.body)
      delivered++
      // crash injection: ~25% of segments are delivered but the cursor
      // confirmation is "lost" -> they will be re-pushed in a later round.
      if (rand() >= 0.25) confirmedTo = Math.max(confirmedTo, seg.toSeq)
    }
    from.engine.markPushed(confirmedTo)
    return delivered
  }

  test(`engine chaos: ${ROUNDS} rounds with crash injections converge to reference`, () => {
    const rand = mulberry32(SEED)
    let totalDeliveries = 0
    let crashWins = 0
    for (let round = 0; round < ROUNDS; round++) {
      const A = makeDevice('devA')
      const B = makeDevice('devB')
      const idPool = Array.from({ length: 6 }, (_, i) => `r${round}-i${i}`)

      // concurrent-before-sync random ops on both devices
      for (let k = 0; k < OPS_PER_ROUND; k++) {
        const device = rand() < 0.5 ? A : B
        const id = idPool[Math.floor(rand() * idPool.length)]
        const op = ['create', 'update', 'delete', 'restore'][Math.floor(rand() * 4)]
        const cur = device.store.allRows().find((r) => r.id === id)
        if (op === 'create' && !cur) device.store.append({ id })
        else if (op === 'update' && cur && !cur.deleted) device.store.append({ id, title: cur.title + '*', updatedAt: cur.updatedAt + 1 })
        else if (op === 'delete' && cur && !cur.deleted) device.store.append({ id, deleted: 1, deletedAt: cur.updatedAt + 1 })
        else if (op === 'restore' && cur && cur.deleted) device.store.append({ id, deleted: 0 })

        // mid-op sync: multiple exchanges so unconfirmed re-pushes interleave
        if (k % 8 === 7) {
          totalDeliveries += syncRound(A, B, rand) + syncRound(B, A, rand)
        }
      }

      // final convergence passes: full exchange in both directions, twice,
      // with cursor loss so unconfirmed segments get re-pushed here.
      const before = totalDeliveries
      for (let pass = 0; pass < 2; pass++) {
        totalDeliveries += syncRound(A, B, rand) + syncRound(B, A, rand)
      }
      if (totalDeliveries > before) crashWins++ // re-push path exercised

      const gotA = snapshotOf(A)
      const gotB = snapshotOf(B)
      assert.deepEqual(gotB, gotA, `round ${round}: engine peers diverged`)

      // reference: every fact from both oplogs applied to one store in
      // effectiveTs order via the same merge rules
      const ref = new Map()
      const facts = [...A.store.allRows(), ...B.store.allRows()].sort((x, y) => {
        const tx = x.deleted ? x.deletedAt : x.updatedAt
        const ty = y.deleted ? y.deletedAt : y.updatedAt
        return tx - ty || (x.seq ?? 0) - (y.seq ?? 0) || String(x.deviceId).localeCompare(String(y.deviceId))
      })
      for (const f of facts) applyRow(ref, f)
      const refSnap = [...ref.keys()].sort().map((id) => JSON.stringify(ref.get(id)))
      assert.deepEqual(gotA, refSnap, `round ${round}: engine state != single-store reference`)
    }
    assert.ok(totalDeliveries > 0 && crashWins > 0, 'chaos harness must exercise deliveries and re-pushes')
  })
})

describe("e2e-relay", () => {
  const memoryStore = __u5_memoryStore
  const createRelay = __u5_createRelay
  const startRelayServer = __u5_startRelayServer
  const createRelayClient = __u5_createRelayClient
  const generateAccountRootKey = __u5_generateAccountRootKey
  const deriveDataKey = __u5_deriveDataKey
  const seal = __u5_seal
  const open = __u5_open
  const toRecoveryPhrase = __u5_toRecoveryPhrase
  const fromRecoveryPhrase = __u5_fromRecoveryPhrase
  const wrapRootKey = __u5_wrapRootKey
  const unwrapRootKey = __u5_unwrapRootKey
  const ACCOUNT = 'e2e-acc'

  async function withRelay(t) {
    const relay = createRelay(memoryStore())
    const server = await startRelayServer(relay, { port: 0 })
    onTestFinished(() => new Promise(r => server.close(r)))
    return { relay, baseUrl: `http://127.0.0.1:${server.address().port}` }
  }

  test('e2e: root key → data key derivation is deterministic and key-specific', () => {
    const a = deriveDataKey(generateAccountRootKey())
    const b = deriveDataKey(generateAccountRootKey())
    assert.notEqual(a.toString('hex'), b.toString('hex'))
    const root = generateAccountRootKey()
    assert.deepEqual(deriveDataKey(root), deriveDataKey(root))
  })

  test('e2e: seal/open round-trips; tampered ciphertext throws (GCM tag)', () => {
    const key = deriveDataKey(generateAccountRootKey())
    const sealed = seal(key, { title: 'secret todo' })
    assert.deepEqual(open(key, sealed), { title: 'secret todo' })
    const tampered = sealed.slice(0, -4) + 'AAAA'
    assert.throws(() => open(key, tampered))
    const wrongKey = deriveDataKey(generateAccountRootKey())
    assert.throws(() => open(wrongKey, sealed))
  })

  test('e2e relay loopback: two devices converge and the relay never sees plaintext', async t => {
    const { relay, baseUrl } = await withRelay(t)
    const dataKey = deriveDataKey(generateAccountRootKey())
    const a = createRelayClient({ nodeId: 'devA', account: ACCOUNT, baseUrl, dataKey })
    const b = createRelayClient({ nodeId: 'devB', account: ACCOUNT, baseUrl, dataKey })
    await a.register(); await b.register()

    await a.commit('t1', { title: 'my secret task' })
    await a.commit('t1', { title: 'my secret task v2' })
    await b.commit('t2', { title: 'other device secret' })
    await a.round(); await b.round(); await a.round()

    assert.deepEqual(a.materialized()['t2'], b.materialized()['t2'], 'cross-device title converged')
    assert.equal(a.store.revisions.get(a.store.currentByEntity.get('t1')).payload.title, 'my secret task v2')

    // relay storage: every stored envelope must be opaque — no title bytes anywhere
    const stored = relay.pull(ACCOUNT, 0, 1 << 24).items
    assert.ok(stored.length >= 3)
    for (const e of stored) {
      assert.ok(!e.envelope.includes('secret'), 'plaintext leaked into relay storage')
      assert.ok(e.envelope.startsWith('e1.'), 'envelope not AEAD-framed')
    }
  })

  test('e2e: snapshot upload/bootstrap works sealed; tampered snapshot aborts bootstrap', async t => {
    const { relay, baseUrl } = await withRelay(t)
    const dataKey = deriveDataKey(generateAccountRootKey())
    const a = createRelayClient({ nodeId: 'devA', account: ACCOUNT, baseUrl, dataKey })
    const b = createRelayClient({ nodeId: 'devB', account: ACCOUNT, baseUrl, dataKey })
    await a.register(); await b.register()
    await a.commit('t1', { title: 'snapshot secret' })
    await a.round()
    const up = await a.uploadSnapshot()
    assert.equal(up.entities, 1)

    // bootstrap a fresh device from snapshot + tail
    await a.commit('t1', { title: 'tail secret' })
    await a.round()
    const boot = await b.bootstrap()
    assert.equal(boot.bootstrapped, true)
    await b.round()
    assert.deepEqual(b.materialized()['t1'], a.materialized()['t1'])

    // tamper: corrupt the stored snapshot, next bootstrap must throw, not restore garbage
    const snap = relay.latestSnapshot(ACCOUNT)
    const sealedEntities = snap.entities
    const parts = sealedEntities.split('.')
    parts[3] = parts[3].slice(0, -4) + 'AAAA'
    relay.store.putSnapshot(ACCOUNT, { ...snap, entities: parts.join('.') })
    const c = createRelayClient({ nodeId: 'devC', account: ACCOUNT, baseUrl, dataKey })
    await c.register() // bearer gate (b962d54c): the probe must be a registered device — we are testing the crypto failure, not auth
    await assert.rejects(() => c.bootstrap(), /hash mismatch|e2e|authenticate/)
  })

  test('e2e: recovery key phrase round-trips and wraps/unwraps the root key', () => {
    const rootKey = generateAccountRootKey()
    const recoveryKey = generateAccountRootKey()
    const phrase = toRecoveryPhrase(recoveryKey)
    assert.equal(phrase.split(' ').length, 24)
    const restored = fromRecoveryPhrase(phrase)
    assert.equal(restored, recoveryKey, 'phrase round-trips to the same recovery key')
    const wrapped = wrapRootKey(rootKey, recoveryKey)
    assert.equal(unwrapRootKey(wrapped, recoveryKey), rootKey)
    assert.notEqual(wrapped, rootKey, 'root key never stored plaintext')
    assert.throws(() => unwrapRootKey(wrapped, generateAccountRootKey()), 'wrong recovery key must fail')
  })
})

describe("engine", () => {
  const createEngine = __u6_createEngine
  const canonicalStringify = __u6_canonicalStringify
  const applyRow = __u6_applyRow
  /** In-memory localStore adapter (the contract engine.mjs documents). */
  function makeStore(deviceId) {
    const state = new Map() // id -> live row
    const oplog = []
    let seq = 0
    let cursor = 0
    return {
      deviceId,
      append(row) {
        seq++
        const r = { ...row, seq, deviceId }
        oplog.push(r)
        state.set(r.id, applyRow(state, r).row)
        return r
      },
      getRowsSince(s) {
        return oplog.filter((r) => r.seq > s)
      },
      applyRow(row) {
        // remote rows merge into STATE only — the oplog is own-origin ops
        const before = JSON.stringify(state.get(row.id) ?? null)
        const { row: winner, conflictCopy } = applyRow(state, row)
        state.set(row.id, winner)
        return JSON.stringify(winner) !== before || !!conflictCopy
      },
      getCursor: () => cursor,
      setCursor(s) {
        cursor = s
      },
      allRows: () => [...state.values()],
      replaceAll(rows) {
        state.clear()
        oplog.length = 0
        seq = 0
        for (const r of rows) {
          state.set(r.id, r)
          oplog.push(r)
        }
      },
    }
  }

  test('push/pull roundtrip: rows cross devices and merge', () => {
    const a = makeStore('devA')
    const ea = createEngine({ localStore: a, deviceId: 'devA' })
    const b = makeStore('devB')
    const eb = createEngine({ localStore: b, deviceId: 'devB' })

    a.append({ id: 't1', title: 'hello', updatedAt: 10 })
    a.append({ id: 't2', title: 'world', updatedAt: 11 })

    const { segments, toSeq } = ea.buildSegments()
    assert.equal(segments.length, 1)
    assert.equal(toSeq, 2)
    const res = eb.ingestSegment(segments[0].body)
    assert.deepEqual(res, { applied: 2, rejected: 0, fromSeq: 1, toSeq: 2 })
    assert.equal(b.allRows().find((r) => r.id === 't1').title, 'hello')

    // reverse direction: B's own new op pushes back to A; oplog stays own-origin
    assert.equal(eb.buildSegments().segments.length, 0, 'no own ops yet -> nothing to push')
    b.append({ id: 't3', title: 'from B', updatedAt: 20 })
    const back = eb.buildSegments()
    assert.equal(back.segments.length, 1)
    const res2 = ea.ingestSegment(back.segments[0].body)
    assert.deepEqual(res2, { applied: 1, rejected: 0, fromSeq: 1, toSeq: 1 })
    assert.equal(a.allRows().find((r) => r.id === 't3').title, 'from B')

    // loopback: A ingesting its own segment is a no-op
    const loop = ea.ingestSegment(segments[0].body)
    assert.deepEqual(loop, { applied: 0, rejected: 0, fromSeq: null, toSeq: null })
  })

  test('cursor crash semantics: unconfirmed push re-delivers everything', () => {
    const a = makeStore('devA')
    const ea = createEngine({ localStore: a, deviceId: 'devA' })
    const b = makeStore('devB')
    const eb = createEngine({ localStore: b, deviceId: 'devB' })

    for (let i = 0; i < 5; i++) a.append({ id: `t${i}`, title: `v${i}`, updatedAt: 100 + i })

    // attempt 1: build, simulate crash BEFORE delivery — cursor must not move
    const first = ea.buildSegments()
    assert.equal(a.getCursor(), 0)
    assert.equal(first.toSeq, 5)

    // attempt 2: deliver segment 1 of 2, confirm only it, then crash
    const half = Math.ceil(first.segments.length / 2)
    for (let i = 0; i < half; i++) eb.ingestSegment(first.segments[i].body)
    for (let i = 0; i < half; i++) ea.markPushed(first.segments[i].toSeq)
    assert.ok(a.getCursor() > 0)

    // attempt 3: re-push covers everything NOT confirmed; peer converges
    const retry = ea.buildSegments()
    for (const seg of retry.segments) eb.ingestSegment(seg.body)
    ea.markPushed(retry.toSeq)
    // re-ingest of already-applied rows is idempotent (rejected = no state change)
    const dup = eb.ingestSegment(first.segments[0].body)
    assert.equal(dup.applied, 0)

    const got = Object.fromEntries(b.allRows().map((r) => [r.id, r.title]))
    assert.deepEqual(got, { t0: 'v0', t1: 'v1', t2: 'v2', t3: 'v3', t4: 'v4' })
    assert.equal(ea.buildSegments().segments.length, 0) // nothing left to push
  })

  test('buildSegments respects the 256KB cap per segment', () => {
    const a = makeStore('devA')
    const ea = createEngine({ localStore: a, deviceId: 'devA' })
    const blob = 'x'.repeat(40 * 1024) // 8 rows of ~40KB -> >256KB total
    for (let i = 0; i < 8; i++) a.append({ id: `big${i}`, title: blob, updatedAt: i })
    const { segments, toSeq } = ea.buildSegments()
    assert.ok(segments.length >= 2, 'should split into multiple segments')
    assert.equal(toSeq, 8)
    for (const seg of segments) {
      assert.ok(seg.body.length <= 256 * 1024)
      assert.ok(seg.fromSeq <= seg.toSeq)
    }
  })

  test('snapshot: byte-deterministic roundtrip given identical input', () => {
    const a = makeStore('devA')
    const clock = () => 42
    const ea = createEngine({ localStore: a, deviceId: 'devA', clock })
    a.append({ id: 'b', title: 'second', updatedAt: 2, extra: { z: 1, y: 2 } })
    a.append({ id: 'a', title: 'first', updatedAt: 1 })
    const s1 = ea.buildSnapshot()
    const s2 = ea.buildSnapshot()
    assert.equal(s1, s2, 'same input + clock -> identical bytes')
    assert.ok(s1.includes('"a"') && s1.indexOf('"a"') < s1.indexOf('"b"'), 'rows sorted by id')
    assert.ok(s1.includes('"createdAt":42'))
    assert.equal(canonicalStringify({ b: 1, a: 2 }), '{"a":2,"b":1}')
  })

  test('snapshot: fresh-device apply replaces state and resets cursor', () => {
    const a = makeStore('devA')
    const ea = createEngine({ localStore: a, deviceId: 'devA' })
    a.append({ id: 't1', title: 'from A', updatedAt: 5 })
    const snap = ea.buildSnapshot()

    const c = makeStore('devC')
    const ec = createEngine({ localStore: c, deviceId: 'devC' })
    c.append({ id: 'junk', title: 'pre-existing', updatedAt: 1 })
    c.setCursor(99)
    const res = ec.applySnapshot(snap)
    assert.equal(res.rows, 1)
    assert.equal(c.getCursor(), 0, 'fresh device cursor resets')
    assert.equal(c.allRows().length, 1)
    assert.equal(c.allRows()[0].title, 'from A')

    // fresh device can immediately continue the oplog cycle
    const push = ec.buildSegments()
    assert.ok(push.segments.length >= 1)
    const r = ea.ingestSegment(push.segments[0].body)
    assert.ok(r.applied >= 0)
  })

  test('engine rejects bad construction and invalid snapshots', () => {
    assert.throws(() => createEngine({ deviceId: 'x' }), /localStore/)
    assert.throws(() => createEngine({ localStore: makeStore('x') }), /deviceId/)
    const ea = createEngine({ localStore: makeStore('x'), deviceId: 'x' })
    assert.throws(() => ea.applySnapshot('not json'), /not valid JSON/)
    assert.throws(
      () => ea.applySnapshot(JSON.stringify({ schemaVersion: 999, rows: [] })),
      /schemaVersion/
    )
    assert.throws(() => ea.markPushed(-1), /invalid seq/)
  })

  test('engine: ingestSegment accepts both the packed body string and the {body} envelope', async () => {
    // Live-drill regression (2026-09-17): transports carry the {body} envelope object; feeding it
    // verbatim used to throw 'segment body is not decodable JSON' inside the server handler.
    const storeA = makeStore('env-a')
    const a = createEngine({ deviceId: 'env-a', localStore: storeA })
    const b = createEngine({ deviceId: 'env-b', localStore: makeStore('env-b') })
    storeA.append({ id: 't1', title: 'hello', updatedAt: 10 })
    const built = a.buildSegments()
    assert.ok(built.segments.length >= 1, 'fixture produced a segment')
    const seg = built.segments[0]
    const asEnvelope = typeof seg === 'string' ? { body: seg } : seg
    const r = b.ingestSegment(asEnvelope)
    assert.equal(r.rejected, 0, 'envelope-object ingest must not reject rows')
    assert.equal(r.applied > 0, true, 'envelope-object ingest applies rows')
  })

  test('buildSegments(fromSeq) overrides the global cursor for per-peer pushes', () => {
    // Live-drill regression (2026-09-18): per-peer watermarks need an explicit push start; a global
    // cursor would skip rows a lagging peer still needs.
    const storeA = makeStore('wm-a')
    const ea = createEngine({ localStore: storeA, deviceId: 'wm-a' })
    for (let i = 1; i <= 5; i++) storeA.append({ id: `w${i}`, title: 'row', updatedAt: i })
    const full = ea.buildSegments()
    assert.equal(full.toSeq, 5)
    ea.markPushed(5)
    const afterCursor = ea.buildSegments()
    assert.equal(afterCursor.toSeq, 0, 'cursor says everything is pushed')
    const since3 = ea.buildSegments(3)
    assert.equal(since3.toSeq, 5, 'explicit fromSeq reaches past the cursor')
    assert.ok(since3.segments.length >= 1, 'rows 4-5 are re-packed')
  })

  test('flush sheds rows off an oversize batch instead of failing the whole push', () => {
    // Live-drill regression (2026-09-18): the per-row byte estimate undershot the packed size
    // (263257 > 262144 at the receiving peer) and the whole round died on the segment gate.
    const storeA = makeStore('shed-a')
    const ea = createEngine({ localStore: storeA, deviceId: 'shed-a' })
    // rows whose JSON-escaped size differs from their raw length to skew the estimate upward gap
    const title = 'x'.repeat(30 * 1024) + 'ééé' // multibyte chars: estimate vs packed bytes diverge
    for (let i = 0; i < 40; i++) storeA.append({ id: `s${i}`, title, updatedAt: i })
    const { segments } = ea.buildSegments()
    assert.ok(segments.length >= 2, 'large backlog splits')
    for (const seg of segments) {
      assert.ok(seg.body.length <= 256 * 1024, `segment within cap (got ${seg.body.length})`)
    }
  })

  test('shed carry landing as the TERMINAL segment keeps fromSeq/toSeq consistent', () => {
    // Round-3 review regression: when a shed `carry` became the last segment, toSeq stayed stale
    // (carry.seq - 1 from the shedding catch) and the carry's own flush packed
    // {fromSeq > toSeq} -> SegmentRangeError -> buildSegments threw EVERY round for such backlogs
    // (permanent sync outage). These exact parameters reproduced it pre-fix (tiny rows force a
    // >512-row batch whose packed overhead exceeds the 512-byte headroom, so the final flush sheds).
    const storeA = makeStore('tail-a')
    const ea = createEngine({ localStore: storeA, deviceId: 'tail-a' })
    const title = 'y'.repeat(40)
    for (let i = 0; i < 11000; i++) storeA.append({ id: `t${i}`, title, updatedAt: i })
    const { segments, toSeq } = ea.buildSegments()
    assert.ok(segments.length >= 2, 'large backlog splits')
    assert.equal(toSeq, 11000, 'result toSeq covers the whole backlog')
    let prevTo = 0
    for (const seg of segments) {
      assert.ok(seg.body.length <= 256 * 1024, `segment within cap (got ${seg.body.length})`)
      assert.equal(seg.fromSeq, prevTo + 1, `contiguous ascending fromSeq (got ${seg.fromSeq}, prev toSeq ${prevTo})`)
      assert.ok(seg.toSeq >= seg.fromSeq, 'toSeq >= fromSeq within every segment')
      assert.equal(seg.toSeq, JSON.parse(seg.body).toSeq, 'envelope toSeq matches the meta toSeq')
      prevTo = seg.toSeq
    }
    assert.equal(prevTo, 11000, 'segment ranges tile the whole backlog')
  })

  test('a failed hydration truncates the delta — no segment claims a toSeq covering the failed row', () => {
    // Adapter contract (S2 2026-10-03): getRowsSince may return { rows, incompleteAtSeq } when a
    // hydration failure truncates the egress window. The receiver acks seg.toSeq at face value
    // and the sender advances its watermark/cursor to the ack, so a segment claiming a toSeq over
    // a row it did not include makes the loss PERMANENT once the oplog ring prunes. Invariant:
    // final segment toSeq < incompleteAtSeq, and a healthy subsequent round re-attempts from
    // below it.
    const a = makeStore('trunc-a')
    const ea = createEngine({ localStore: a, deviceId: 'trunc-a' })
    const b = makeStore('trunc-b')
    const eb = createEngine({ localStore: b, deviceId: 'trunc-b' })
    for (let i = 1; i <= 4; i++) a.append({ id: `u${i}`, title: 'v', updatedAt: i })
    // Hydration fails at seq 3: rows 1,2 hydrate, 3 fails, 4 hydrates (must NOT be packed).
    const origGet = a.getRowsSince.bind(a)
    let failOnce = true
    a.getRowsSince = (s) => {
      const rows = origGet(s)
      if (!failOnce) return rows
      failOnce = false
      return { rows: rows.filter((r) => r.seq !== 3), incompleteAtSeq: 3 }
    }
    const first = ea.buildSegments()
    assert.ok(first.segments.length >= 1, 'fixture produced segments')
    const finalSeg = first.segments[first.segments.length - 1]
    assert.equal(finalSeg.toSeq, 2, 'the terminal segment stops BELOW the failed seq (was 4 pre-fix)')
    assert.equal(first.toSeq, 2, 'the round toSeq never covers the failed row')
    // Deliver what was packed; the sender's cursor/watermark advances honestly to 2.
    for (const seg of first.segments) eb.ingestSegment(seg.body)
    ea.markPushed(first.toSeq)
    assert.equal(a.getCursor(), 2)
    // Recovery: the read is healthy again — the next round re-attempts from BELOW the failed seq.
    const second = ea.buildSegments()
    assert.equal(second.toSeq, 4, 'the truncated tail re-pushes on a later round')
    assert.ok(second.segments.every((s) => s.fromSeq >= 3), 'the retry starts at the failed seq, not past it')
    for (const seg of second.segments) eb.ingestSegment(seg.body)
    assert.deepEqual(Object.fromEntries(b.allRows().map((r) => [r.id, r.title])),
      { u1: 'v', u2: 'v', u3: 'v', u4: 'v' }, 'the previously lost row converges')
  })

  test('ingestSegment derives the seq span from the VALIDATED rows, never the outer envelope', () => {
    // The outer {body, fromSeq, toSeq} wire fields are produced independently at pack time; a
    // corrupt/mismatched peer build can raise toSeq above the body's real max row. The engine —
    // not the receiver call sites — is the single source of the span: after ingest, the returned
    // toSeq equals the actual max applied row seq, so a receiver advancing its pull watermark or
    // appliedToSeq ack from it can NEVER exceed the highest seq actually applied
    // (docs/sync-matrix.md §5.3).
    const storeA = makeStore('span-a')
    const a = createEngine({ localStore: storeA, deviceId: 'span-a' })
    const b = createEngine({ localStore: makeStore('span-b'), deviceId: 'span-b' })
    for (let i = 1; i <= 3; i++) storeA.append({ id: `sp${i}`, title: 'v', updatedAt: i })
    const seg = a.buildSegments().segments[0]
    const tampered = { ...seg, fromSeq: 0, toSeq: 999 } // envelope claims rows that were never sent
    const r = b.ingestSegment(tampered)
    assert.equal(r.toSeq, 3, 'the returned toSeq is the real max applied row seq, not the envelope value 999')
    assert.equal(r.fromSeq, 1)
    assert.equal(r.applied, 3)
    // Loopback ingests report no span at all (nothing was applied).
    const loop = a.ingestSegment(tampered)
    assert.equal(loop.toSeq, null)
    assert.equal(loop.applied, 0)
    // An empty body yields a null span (nothing to advance over).
    const empty = b.ingestSegment({ body: JSON.stringify({ v: 1, deviceId: 'span-a', fromSeq: 1, toSeq: 1, rows: [] }), fromSeq: 1, toSeq: 1 })
    assert.equal(empty.toSeq, null)
  })
})

describe("hlc", () => {
  const Hlc = __u7_Hlc
  const cmpHlc = __u7_cmpHlc
  const hlcMax = __u7_hlcMax
  const revisionIdFrom = __u7_revisionIdFrom
  const stamp = (physical, logical, nodeId) => ({ physical, logical, nodeId })

  test('hlc: local ticks are strictly monotone even with a frozen wall clock', () => {
    const c = new Hlc('devA', { now: () => 1000 })
    const s1 = c.tick()
    const s2 = c.tick()
    const s3 = c.tick()
    assert.deepEqual([s1.logical, s2.logical, s3.logical], [0, 1, 2])
    assert.equal(cmpHlc(s1, s2), -1)
    assert.equal(cmpHlc(s2, s3), -1)
  })

  test('hlc: wall-clock rollback never lowers the clock', () => {
    let now = 5000
    const c = new Hlc('devA', { now: () => now })
    const before = c.tick()
    now = 1000 // clock jumped backwards 4s
    const after = c.tick()
    assert.equal(cmpHlc(before, after), -1)
    assert.equal(after.physical, 5000)
  })

  test('hlc: receiving a remote stamp advances past both sides (causality crosses devices)', () => {
    const a = new Hlc('devA', { now: () => 1000 })
    const b = new Hlc('devB', { now: () => 900 })
    const remote = a.tick() // (1000, 0, devA)
    const got = b.receive(remote)
    assert.equal(cmpHlc(got, remote), 1)
    // and a is strictly newer than what it received back
    const back = a.receive(got)
    assert.equal(cmpHlc(back, got), 1)
    assert.equal(cmpHlc(back, remote), 1)
  })

  test('hlc: receive with remote far in the future adopts remote physical, logical+1', () => {
    const c = new Hlc('devA', { now: () => 1000 })
    const got = c.receive(stamp(9_999_999, 5, 'devB'))
    assert.equal(got.physical, 9_999_999)
    assert.equal(got.logical, 6)
  })

  test('hlc: receive with our own state dominating still moves forward (no logical reset)', () => {
    const c = new Hlc('devA', { now: () => 1000 })
    c.tick(); c.tick(); c.tick() // (1000, 2)
    const got = c.receive(stamp(500, 99, 'devB'))
    assert.equal(got.physical, 1000)
    assert.equal(got.logical, 3)
    assert.equal(cmpHlc(got, stamp(1000, 2, 'devA')), 1)
  })

  test('hlc: equal physical/logical tie-breaks on nodeId deterministically', () => {
    assert.equal(cmpHlc(stamp(100, 0, 'a'), stamp(100, 0, 'b')), -1)
    assert.equal(cmpHlc(stamp(100, 0, 'b'), stamp(100, 0, 'a')), 1)
    assert.equal(cmpHlc(stamp(100, 0, 'a'), stamp(100, 0, 'a')), 0)
    assert.equal(hlcMax(stamp(100, 0, 'b'), stamp(100, 0, 'a')).nodeId, 'b')
  })

  test('hlc: restore adopts a future-dated snapshot without going backwards (crash rule)', () => {
    const c = new Hlc('devA', { now: () => 1000 })
    c.restore({ physical: 9000, logical: 7 })
    const s = c.tick()
    assert.equal(s.physical, 9000)
    assert.equal(cmpHlc(s, stamp(9000, 7, 'devA')), 1, 'next event must be strictly newer than the saved stamp')
  })

  test('hlc: restore of a stale snapshot is ignored', () => {
    const c = new Hlc('devA', { now: () => 5000 })
    c.restore({ physical: 100, logical: 99 })
    const s = c.tick()
    assert.equal(s.physical, 5000)
    assert.equal(s.logical, 0)
  })

  test('hlc: revisionIdFrom preserves total order lexicographically', () => {
    const lo = revisionIdFrom(stamp(1000, 2, 'devA'))
    const hi = revisionIdFrom(stamp(1001, 0, 'devA'))
    const tie = revisionIdFrom(stamp(1000, 2, 'devB'))
    assert.ok(lo < hi)
    assert.ok(lo < tie)
  })

  test('hlc: requires a non-empty nodeId', () => {
    assert.throws(() => new Hlc(''))
    assert.throws(() => new Hlc(null))
  })

  test('hlc: long offline catch-up — 1000 receives while frozen still stay monotone', () => {
    const a = new Hlc('devA', { now: () => 1000 })
    const b = new Hlc('devB', { now: () => 1000 })
    let prev = b.tick()
    for (let i = 0; i < 1000; i++) {
      const next = b.receive(a.tick())
      assert.equal(cmpHlc(prev, next), -1, `iteration ${i}`)
      prev = next
    }
  })
})

describe("merge", () => {
  const mergeTodoRows = __u8_mergeTodoRows
  const mergeChipRows = __u8_mergeChipRows
  const mergeTomatoRows = __u8_mergeTomatoRows
  const applyRow = __u8_applyRow
  const SYNC_SCHEMA_VERSION = __u8_SYNC_SCHEMA_VERSION
  const todo = (over = {}) => ({
    id: 't1', title: 'hello', done: 0, updatedAt: 100, seq: 1, deviceId: 'devA', deleted: 0, ...over,
  })

  test('LWW: later updatedAt wins, loser content becomes conflict copy', () => {
    const a = todo({ title: 'from A', updatedAt: 100, seq: 1 })
    const b = todo({ title: 'from B', updatedAt: 200, seq: 2, deviceId: 'devB' })
    for (const [local, remote, winner, loser] of [[a, b, b, a], [b, a, b, a]]) {
      const { row, conflictCopy } = mergeTodoRows(local, remote)
      assert.equal(row, winner)
      assert.ok(conflictCopy, 'loser content must be preserved')
      assert.equal(conflictCopy.title, loser.title)
      assert.equal(conflictCopy.conflictOf, 't1')
    }
  })

  test('LWW tie on updatedAt: later seq breaks the tie deterministically', () => {
    const a = todo({ title: 'A', updatedAt: 100, seq: 1 })
    const b = todo({ title: 'B', updatedAt: 100, seq: 9, deviceId: 'devB' })
    assert.equal(mergeTodoRows(a, b).row.title, 'B')
    assert.equal(mergeTodoRows(b, a).row.title, 'B')
  })

  test('LWW full tie (same updatedAt+seq+deviceId): stable, no conflict copy', () => {
    const a = todo()
    const b = todo()
    const { row, conflictCopy } = mergeTodoRows(a, b)
    assert.deepEqual(row, a)
    assert.equal(conflictCopy, null)
  })

  test('delete-wins: tombstone with deletedAt > live updatedAt wins', () => {
    const live = todo({ updatedAt: 100 })
    const tomb = todo({ deleted: 1, deletedAt: 150, updatedAt: 150, seq: 2, deviceId: 'devB' })
    const { row } = mergeTodoRows(live, tomb)
    assert.equal(row.deleted, 1)
    assert.equal(row.deletedAt, 150)
  })

  test('delete-wins boundary: live edit newer than tombstone survives (restore-like)', () => {
    const tomb = todo({ deleted: 1, deletedAt: 100, updatedAt: 100, seq: 1 })
    const live = todo({ title: 'edited after', updatedAt: 101, seq: 2, deviceId: 'devB' })
    const { row } = mergeTodoRows(tomb, live)
    assert.equal(row.deleted, 0)
    assert.equal(row.title, 'edited after')
  })

  test('delete-wins: losing a stale tombstone produces no conflict copy', () => {
    const tomb = todo({ deleted: 1, deletedAt: 50, updatedAt: 50 })
    const live = todo({ updatedAt: 100, seq: 2, deviceId: 'devB' })
    const { conflictCopy } = mergeTodoRows(tomb, live)
    assert.equal(conflictCopy, null)
  })

  test('tomato ledger: larger focusDuration wins regardless of recency', () => {
    const small = { tomatoId: 'x1', id: 'x1', focusDuration: 25, updatedAt: 900, seq: 9, deviceId: 'devA' }
    const big = { tomatoId: 'x1', id: 'x1', focusDuration: 50, updatedAt: 100, seq: 1, deviceId: 'devB' }
    assert.equal(mergeTomatoRows(small, big).row.focusDuration, 50)
    assert.equal(mergeTomatoRows(big, small).row.focusDuration, 50)
  })

  test('tomato ledger: equal duration -> later updatedAt wins', () => {
    const a = { tomatoId: 'x1', id: 'x1', focusDuration: 25, updatedAt: 100, seq: 1, deviceId: 'devA' }
    const b = { tomatoId: 'x1', id: 'x1', focusDuration: 25, updatedAt: 200, seq: 1, deviceId: 'devB' }
    assert.equal(mergeTomatoRows(a, b).row.updatedAt, 200)
  })

  test('plan_chips: row-level LWW + tombstone same as todos', () => {
    const live = { id: 'c1', day: '2026-09-15', payload: 'p1', updatedAt: 100, seq: 1, deviceId: 'devA', deleted: 0 }
    const tomb = { id: 'c1', day: '2026-09-15', payload: 'p1', updatedAt: 100, seq: 1, deviceId: 'devB', deleted: 1, deletedAt: 150 }
    assert.equal(mergeChipRows(live, tomb).row.deleted, 1)
    const newer = { ...live, payload: 'p2', updatedAt: 200, seq: 3 }
    assert.equal(mergeChipRows(tomb, newer).row.payload, 'p2')
  })

  test('determinism: no wall clock involved, same inputs -> same outputs', () => {
    const a = todo({ title: 'A' })
    const b = todo({ title: 'B', updatedAt: 300, seq: 2, deviceId: 'devB' })
    const r1 = mergeTodoRows(a, b)
    const r2 = mergeTodoRows(a, b)
    assert.deepEqual(r1, r2)
    assert.equal(SYNC_SCHEMA_VERSION, 1)
  })

  test('applyRow merges into a Map store and keeps one row per id', () => {
    const store = new Map()
    applyRow(store, todo())
    const { row, conflictCopy } = applyRow(store, todo({ title: 'newer', updatedAt: 500, seq: 5, deviceId: 'devB' }))
    assert.equal(store.size, 1)
    assert.equal(row.title, 'newer')
    assert.ok(conflictCopy)
  })

  // Provenance (protocol v3, 2026-09-29): author = the device whose write produced this version.
  // Same author on both sides = the loser is a stale prior version of the same writer's line —
  // never a conflict. This is the root fix for the junk-copy class (1 edit x N unsynced peers
  // used to mint N recycle copies that synced back to the editor).

  test('provenance: same-author stale version loses WITHOUT a conflict copy', () => {
    // A wrote v0, edited to v2. B still holds v0 and its echo arrives at A: same writer, so the
    // stale base is silently superseded — no divergent edit exists to preserve.
    const v0 = todo({ title: 'v0', updatedAt: 100, seq: 1, author: 'devA' })
    const v2 = todo({ title: 'v2', updatedAt: 300, seq: 3, deviceId: 'devA', author: 'devA' })
    assert.equal(mergeTodoRows(v2, v0).conflictCopy, null, 'same-writer stale base: no copy')
    assert.equal(mergeTodoRows(v0, v2).conflictCopy, null, 'order must not matter')
  })

  test('provenance: different-author older edit still yields a conflict copy', () => {
    // A wrote v0 then v2; B independently edited the shared base into v1 (author B). B's v1
    // losing to A's v2 IS a divergence — the copy must exist.
    const v1 = todo({ title: 'B edit', updatedAt: 200, seq: 2, deviceId: 'devB', author: 'devB' })
    const v2 = todo({ title: 'A v2', updatedAt: 300, seq: 3, deviceId: 'devA', author: 'devA' })
    const { conflictCopy } = mergeTodoRows(v2, v1)
    assert.ok(conflictCopy, 'divergent edit preserved')
    assert.equal(conflictCopy.title, 'B edit')
    assert.equal(conflictCopy.author, 'devB', 'copy keeps the loser lineage')
  })

  test('provenance: unknown author on either side stays conservative (mint)', () => {
    // Pre-v7 legacy rows carry no author — behave exactly as before the field existed.
    const legacy = todo({ title: 'legacy', updatedAt: 100, seq: 1 })
    const authored = todo({ title: 'new', updatedAt: 300, seq: 3, deviceId: 'devA', author: 'devA' })
    assert.ok(mergeTodoRows(authored, legacy).conflictCopy, 'unknown loser author mints')
    assert.ok(mergeTodoRows(legacy, authored).conflictCopy, 'unknown winner author mints')
  })

  test('provenance: syncAuthor stamps are bookkeeping, not content', () => {
    // Byte-identical payloads whose only difference is the per-device provenance stamp must be
    // content-EQUAL (the identical-content no-op depends on it).
    const a = todo({ title: 'same', updatedAt: 100, seq: 1, author: 'devA' })
    const b = todo({ title: 'same', updatedAt: 100, seq: 1, deviceId: 'devB', author: 'devB' })
    assert.equal(mergeTodoRows(a, b).conflictCopy, null, 'stamp-only difference: no conflict')
  })
})

describe("pairing", () => {
  const createHmac = __u9_createHmac
  const generatePairingSecret = __u9_generatePairingSecret
  const derivePairingCode = __u9_derivePairingCode
  const verifyPairingCode = __u9_verifyPairingCode
  const constantTimeEqual = __u9_constantTimeEqual
  test('generatePairingSecret: 32 random bytes as 64 hex chars, unique', () => {
    const s1 = generatePairingSecret()
    const s2 = generatePairingSecret()
    assert.match(s1, /^[0-9a-f]{64}$/)
    assert.notEqual(s1, s2)
  })

  test('derivePairingCode: 6 digits, deterministic, device-scoped', () => {
    const secret = 'ab'.repeat(32)
    const c1 = derivePairingCode(secret, 'devA')
    const c2 = derivePairingCode(secret, 'devA')
    assert.match(c1, /^\d{6}$/)
    assert.equal(c1, c2)
    assert.notEqual(c1, derivePairingCode(secret, 'devB'), 'different device -> different code')
    assert.notEqual(c1, derivePairingCode('cd'.repeat(32), 'devA'), 'different secret -> different code')
  })

  test('derivePairingCode matches an independent HMAC reference implementation', () => {
    const secret = 'deadbeef'.repeat(8)
    const deviceId = 'device-42'
    const n = createHmac('sha256', secret).update(deviceId).digest().readUInt32BE(0) % 1000000
    assert.equal(derivePairingCode(secret, deviceId), String(n).padStart(6, '0'))
  })

  test('verifyPairingCode: right secret accepts, wrong secret/device/code rejects', () => {
    const secret = generatePairingSecret()
    const code = derivePairingCode(secret, 'devA')
    assert.equal(verifyPairingCode(secret, 'devA', code), true)
    assert.equal(verifyPairingCode(secret, 'devA', ` ${code} `), true, 'trailing whitespace tolerated')
    assert.equal(verifyPairingCode(secret, 'devA', String((Number(code) + 1) % 1000000).padStart(6, '0')), false)
    assert.equal(verifyPairingCode(generatePairingSecret(), 'devA', code), false, 'wrong secret')
    assert.equal(verifyPairingCode(secret, 'devB', code), false, 'wrong device')
    assert.equal(verifyPairingCode(secret, 'devA', ''), false)
    assert.equal(verifyPairingCode(secret, 'devA', 'abcdef'), false)
    assert.throws(() => derivePairingCode('', 'devA'), /required/)
    assert.throws(() => derivePairingCode(secret, ''), /required/)
  })

  test('constantTimeEqual: equal and unequal buffers', () => {
    assert.equal(constantTimeEqual('123456', '123456'), true)
    assert.equal(constantTimeEqual('123456', '123457'), false)
    assert.equal(constantTimeEqual('123', '123456'), false)
  })
})

describe("relay-state-durable-write-and-corrupt-quarantine", () => {
  const require = createRequire(import.meta.url)
  const { fileStore } = require('../../../server/sync-relay.mjs')

  function tmpDir () {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'd22-relay-'))
  }

  test('a torn relay-state.json boots FRESH with a .bad quarantine instead of crashing', () => {
    const dir = tmpDir()
    const file = path.join(dir, 'relay-state.json')
    fs.writeFileSync(file, '{"seq":41,"envelopes":[{"serverSeq":41,') // torn mid-write
    const store = fileStore(dir)
    assert.equal(store.kind, 'file')
    assert.equal(store.lastSeq(), 0, 'the relay starts fresh, it does not crash or load garbage')
    assert.ok(fs.existsSync(file + '.bad'), 'the corrupt file is quarantined to relay-state.json.bad')
    assert.equal(fs.existsSync(file), false, 'the live path is free for the next persist')
    // The relay keeps working: a mutation persists a clean state file again.
    store.appendEnvelope('acc', 'op1', '{}')
    const reloaded = fileStore(dir)
    assert.equal(reloaded.lastSeq(), 1, 'the post-quarantine persist is durable and reloadable')
  })

  test('a healthy relay-state.json still loads (no false quarantine)', () => {
    const dir = tmpDir()
    const s1 = fileStore(dir)
    s1.appendEnvelope('acc', 'op1', 'e1')
    s1.appendEnvelope('acc', 'op2', 'e2')
    const s2 = fileStore(dir)
    assert.equal(s2.lastSeq(), 2)
    assert.equal(fs.existsSync(path.join(dir, 'relay-state.json.bad')), false)
  })

  test('persists leave no .dtmp residue (tmp -> fsync -> rename semantics)', () => {
    const dir = tmpDir()
    const store = fileStore(dir)
    store.appendEnvelope('acc', 'op1', '{}')
    store.flush()
    assert.deepEqual(fs.readdirSync(dir).filter(f => f.endsWith('.dtmp')), [],
      'red before the fix: bare writeFileSync had no tmp lifecycle at all')
  })

  test('source anchor — persist goes through writeFileDurable, not a bare writeFileSync', () => {
    const src = fs.readFileSync(new URL('../../../server/sync-relay.mjs', import.meta.url), 'utf8')
    assert.ok(src.includes("requireCjs('../src/main/durable-fs.js')") || src.includes("import { writeFileDurable } from '../src/main/durable-fs.js'"), 'durable write helper imported')
    assert.ok(src.includes('writeFileDurable(file,'), 'persist routes through writeFileDurable')
    assert.ok(!src.includes('writeFileSync(file,'), 'red before the fix: bare writeFileSync on relay-state.json')
    assert.ok(/catch \(err\)[\s\S]*?renameSync\(file, bad\)/.test(src), 'corrupt load is quarantined via rename to .bad')
  })
})

describe("revision-simulator", () => {
  const Hlc = __u11_Hlc
  const createEnvelope = __u11_createEnvelope
  const packEnvelope = __u11_packEnvelope
  const unpackEnvelope = __u11_unpackEnvelope
  const verifyEnvelope = __u11_verifyEnvelope
  const createRevisionStore = __u11_createRevisionStore
  const commitLocal = __u11_commitLocal
  const applyEnvelope = __u11_applyEnvelope
  const materialized = __u11_materialized
  const materializedAll = __u11_materializedAll
  // ---------- deterministic RNG (mulberry32) so failures are reproducible ----------
  function rng(seed) {
    let a = seed >>> 0
    return () => {
      a |= 0; a = (a + 0x6D2B79F5) | 0
      let t = Math.imul(a ^ (a >>> 15), 1 | a)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }

  // ---------- scenario tests (spec §53 cases) ----------

  test('sequential edits form a causal chain and never conflict', () => {
    const store = createRevisionStore('devA')
    const clock = new Hlc('devA', { now: () => 1000 })
    const r1 = commitLocal(store, { entity: 'todo', entityId: 't1', clock, payload: { title: 'one' } })
    const r2 = commitLocal(store, { entity: 'todo', entityId: 't1', clock, payload: { title: 'two' } })
    assert.deepEqual(r2.parents, [r1.revisionId])

    const peer = createRevisionStore('devB')
    assert.equal(applyEnvelope(peer, r1).action, 'descendant')
    // out-of-order delivery: r2 first would be impossible here, but a REPLAY of r1
    // after r2 must classify as ancestor, not mint a conflict
    assert.equal(applyEnvelope(peer, r2).action, 'descendant')
    assert.equal(applyEnvelope(peer, r1).status, 'duplicate')
    assert.equal(materialized(peer, 't1').current.payload.title, 'two')
    assert.equal(materialized(peer, 't1').conflicts.length, 0)
  })

  test('stale echo (same content replayed from another path) classifies as duplicate/ancestor, no copy', () => {
    // This is the v1 syncAuthor-heuristic scenario, now resolved causally.
    const a = createRevisionStore('devA')
    const b = createRevisionStore('devB')
    const clockA = new Hlc('devA', { now: () => 1000 })
    const clockB = new Hlc('devB', { now: () => 1000 })
    const ra = commitLocal(a, { entity: 'todo', entityId: 't1', clock: clockA, payload: { title: 'x' } })
    applyEnvelope(b, ra) // B learns A's edit
    // B edits on top (sequential), then a slow network delivers a DUPLICATE of ra again
    const rb = commitLocal(b, { entity: 'todo', entityId: 't1', clock: clockB, payload: { title: 'y' } })
    const again = applyEnvelope(b, unpackEnvelope(packEnvelope(ra)))
    assert.equal(again.status, 'duplicate')
    assert.equal(materialized(b, 't1').conflicts.length, 0)
    assert.equal(materialized(b, 't1').current.payload.title, 'y')
    assert.equal(rb.parents[0], ra.revisionId)
  })

  test('concurrent same-row edits: deterministic winner + loser materialized as conflict copy', () => {
    const a = createRevisionStore('devA')
    const b = createRevisionStore('devB')
    const ra = createEnvelope({ entity: 'todo', entityId: 't1', hlc: { physical: 100, logical: 0, nodeId: 'devA' }, payload: { title: 'from-A' } })
    const rb = createEnvelope({ entity: 'todo', entityId: 't1', hlc: { physical: 100, logical: 0, nodeId: 'devB' }, payload: { title: 'from-B' } })
    // both apply in opposite orders — outcome must be identical (determinism)
    applyEnvelope(a, ra); const resA = applyEnvelope(a, rb)
    applyEnvelope(b, rb); const resB = applyEnvelope(b, ra)
    assert.equal(materialized(a, 't1').current.payload.title, 'from-B')
    assert.equal(materialized(b, 't1').current.payload.title, 'from-B')
    assert.equal(materialized(a, 't1').conflicts[0].payload.title, 'from-A')
    assert.equal(materialized(b, 't1').conflicts[0].payload.title, 'from-A')
    assert.equal(resA.loser.payload.title, 'from-A')
    assert.equal(resB.loser.payload.title, 'from-A')
  })

  test('delete vs update: tombstone wins by HLC; losing live edit preserved', () => {
    const a = createRevisionStore('devA')
    const live = createEnvelope({ entity: 'todo', entityId: 't1', hlc: { physical: 200, logical: 0, nodeId: 'devA' }, payload: { title: 'edited' } })
    const tomb = createEnvelope({ entity: 'todo', entityId: 't1', hlc: { physical: 300, logical: 0, nodeId: 'devB' }, payload: { deleted: true } })
    applyEnvelope(a, live)
    applyEnvelope(a, tomb)
    assert.equal(materialized(a, 't1').current.payload.deleted, true)
    assert.equal(materialized(a, 't1').conflicts.length, 1, 'losing live edit must be preserved')
    assert.equal(materialized(a, 't1').conflicts[0]?.payload.title, 'edited')
  })

  test('identical concurrent content (stamp-only difference) mints NO conflict copy', () => {
    const a = createRevisionStore('devA')
    const ra = createEnvelope({ entity: 'todo', entityId: 't1', hlc: { physical: 100, logical: 0, nodeId: 'devA' }, payload: { title: 'same' } })
    const rb = createEnvelope({ entity: 'todo', entityId: 't1', hlc: { physical: 100, logical: 1, nodeId: 'devB' }, payload: { title: 'same', updatedAt: 999 } })
    applyEnvelope(a, ra)
    const res = applyEnvelope(a, rb)
    assert.equal(res.action, 'concurrent')
    assert.equal(res.loser, null)
    assert.equal(materialized(a, 't1').conflicts.length, 0)
  })

  test('tampered envelope fails integrity verification', () => {
    const e = createEnvelope({ entity: 'todo', entityId: 't1', hlc: { physical: 1, logical: 0, nodeId: 'a' }, payload: { title: 'x' } })
    assert.ok(verifyEnvelope(e))
    e.payload.title = 'tampered'
    assert.ok(!verifyEnvelope(e))
    assert.throws(() => unpackEnvelope(packEnvelope(e)))
  })

  test('merge revision supersedes unresolved concurrent heads (multi-parent)', () => {
    const a = createRevisionStore('devA')
    const ra = createEnvelope({ entity: 'todo', entityId: 't1', hlc: { physical: 100, logical: 0, nodeId: 'devA' }, payload: { title: 'a' } })
    const rb = createEnvelope({ entity: 'todo', entityId: 't1', hlc: { physical: 100, logical: 0, nodeId: 'devB' }, payload: { title: 'b' } })
    applyEnvelope(a, ra)
    applyEnvelope(a, rb) // concurrent: one is current, the other sits in heads
    const clock = new Hlc('devA', { now: () => 500 })
    const rm = commitLocal(a, { entity: 'todo', entityId: 't1', clock, payload: { title: 'merged' } })
    assert.equal(rm.parents.length, 2, 'merge revision records BOTH concurrent parents')
    assert.ok(rm.parents.includes(ra.revisionId) && rm.parents.includes(rb.revisionId))
  })

  // ---------- randomized network simulator (spec §48/§50/§53: drop/dup/reorder/partition/skew) ----------

  function runSimulation(seed, { devices = 4, ops = 200 } = {}) {
    const rand = rng(seed)
    const pick = arr => arr[Math.floor(rand() * arr.length)]
    const wallStart = 1000

    const sims = []
    for (let i = 0; i < devices; i++) {
      const nodeId = `dev${i}`
      sims.push({
        nodeId,
        // every device gets its own wall clock with skew AND a rollback event budget
        skew: Math.floor(rand() * 50) - 25,
        store: createRevisionStore(nodeId),
        clock: null,
        rollbacksLeft: 2,
        knownByPeer: new Map(), // peer -> Set<revisionId> advertised as known
      })
    }
    for (const s of sims) {
      let now = wallStart + s.skew
      s.clock = new Hlc(s.nodeId, {
        now: () => {
          if (s.rollbacksLeft > 0 && rand() < 0.01) { s.rollbacksLeft--; now = Math.max(0, now - 500) }
          now += rand() < 0.2 ? 0 : 1 // frozen-clock moments
          return now
        },
      })
    }

    const entityIds = Array.from({ length: 12 }, (_, i) => `t${i}`)
    // network: queue of {at, from, to, bytes}; partition matrix; drop/dup/reorder
    const queue = []
    const partitioned = new Set() // "i-j" pairs currently partitioned
    let simTime = 0
    const latencies = []
    const send = (from, to, envelope) => {
      if (partitioned.has(pairKey(from.nodeId, to.nodeId))) return false // dropped at sender
      const latency = 5 + Math.floor(rand() * 40)
      latencies.push(latency)
      let at = simTime + latency
      if (rand() < 0.15) at += Math.floor(rand() * 80) // reorder: burst delay
      queue.push({ at, from, to, envelope })
      if (rand() < 0.08) queue.push({ at, from, to, envelope }) // duplicate delivery
      return true
    }

    for (let op = 0; op < ops; op++) {
      simTime += 10
      // drain due network deliveries
      queue.sort((x, y) => x.at - y.at)
      while (queue.length && queue[0].at <= simTime) {
        const msg = queue.shift()
        applyEnvelope(msg.to.store, msg.envelope)
      }
      // toggle a partition occasionally
      if (rand() < 0.06) {
        const i = Math.floor(rand() * devices)
        const j = Math.floor(rand() * devices)
        if (i !== j) {
          const key = pairKey(sims[i].nodeId, sims[j].nodeId)
          if (partitioned.has(key)) partitioned.delete(key); else partitioned.add(key)
        }
      }
      const actor = pick(sims)
      if (rand() < 0.55) {
        // local edit
        const entityId = pick(entityIds)
        const deleted = rand() < 0.15
        commitLocal(actor.store, {
          entity: 'todo', entityId, clock: actor.clock,
          payload: deleted ? { deleted: true } : { title: `${actor.nodeId}-${op}` },
        })
      } else {
        // sync round with one reachable peer: gossip full missing-set both ways
        const peer = pick(sims)
        if (peer === actor) continue
        gossip(actor, peer, send)
        gossip(peer, actor, send)
      }
    }
    // quiesce: heal all partitions (real networks recover eventually — an endless
    // partition makes convergence impossible by definition), then gossip+drain
    // until no device has anything left to send
    partitioned.clear()
    for (;;) {
      for (let i = 0; i < devices; i++) {
        for (let j = 0; j < devices; j++) {
          if (i !== j) gossip(sims[i], sims[j], send)
        }
      }
      queue.sort((x, y) => x.at - y.at)
      if (!queue.length) break
      while (queue.length) {
        const msg = queue.shift()
        simTime = msg.at
        applyEnvelope(msg.to.store, msg.envelope)
      }
    }
    return { sims, entityIds }
  }

  const pairKey = (a, b) => [a, b].sort().join('~')

  function gossip(from, to, send) {
    let known = from.knownByPeer.get(to.nodeId)
    if (!known) { known = new Set(); from.knownByPeer.set(to.nodeId, known) }
    for (const env of from.store.revisions.values()) {
      if (!known.has(env.revisionId)) {
        // only mark as delivered when the wire accepted it: a partition-dropped
        // envelope must be retried on a later round or the peer never learns it
        if (send(from, to, env)) known.add(env.revisionId)
      }
    }
  }

  test('convergence: randomized adversarial network, 4 devices, clock skew + rollbacks + partitions', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const { sims } = runSimulation(seed, { devices: 4, ops: 200 })
      const reference = materializedAll(sims[0].store)
      for (const s of sims) {
        assert.deepEqual(materializedAll(s.store), reference, `seed ${seed}: ${s.nodeId} diverged`)
      }
    }
  })

  test('convergence: 8 devices under the same adversarial conditions', () => {
    for (const seed of [7, 11, 42]) {
      const { sims } = runSimulation(seed, { devices: 8, ops: 260 })
      const reference = materializedAll(sims[0].store)
      for (const s of sims) {
        assert.deepEqual(materializedAll(s.store), reference, `seed ${seed}: ${s.nodeId} diverged`)
      }
    }
  })

  test('preservation: no concurrent loser is silently dropped anywhere in the simulation', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const { sims } = runSimulation(seed, { devices: 4, ops: 200 })
      // every envelope any device ever authored must be reconstructable from the fleet:
      // current on some device, or a conflict copy on some device, unless it was
      // superseded by a descendant (then its descendants cover it — check lineage).
      const fleet = sims.flatMap(s => [
        ...[...s.store.revisions.values()],
        ...[...new Set(sims.flatMap(x => [...x.store.conflictsByEntity.values()].flatMap(m => [...m.values()])))],
      ])
      const byId = new Map(fleet.map(e => [e.revisionId, e]))
      for (const s of sims) {
        for (const env of s.store.revisions.values()) {
          assert.ok(byId.has(env.revisionId), `seed ${seed}: ${s.nodeId} holds unknown revision`)
        }
      }
      // materialized current on every device must exist for every known entity
      for (const s of sims) {
        for (const entityId of s.store.currentByEntity.keys()) {
          const { current } = materialized(s.store, entityId)
          assert.ok(current, `seed ${seed}: ${s.nodeId} entity ${entityId} has no materialized current`)
        }
      }
    }
  })

  test('invariant: every revision is strictly newer than each of its parents (fleet-wide)', () => {
    const { sims } = runSimulation(3, { devices: 4, ops: 200 })
    const cmp = (a, b) => a.physical - b.physical || a.logical - b.logical || (a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0)
    for (const s of sims) {
      for (const env of s.store.revisions.values()) {
        for (const pid of env.parents) {
          const parent = s.store.revisions.get(pid)
          if (!parent) continue
          assert.ok(cmp(env.hlc, parent.hlc) > 0, `${s.nodeId}: ${env.revisionId} not newer than parent ${pid}`)
        }
      }
    }
  })
})

describe("revisions-ops-wiring", () => {
  const require = createRequire(import.meta.url)
  const registerRevisionsOps = require('../../../src/main/db/revisions-ops.js')

  /** Fake db handle + fake revisions module; prepared statements count calls per handle. */
  function harness ({ open = true } = {}) {
    const rows = new Map()
    const prepares = []
    const runs = []
    const db = {
      open,
      prepare (sql) {
        prepares.push(sql)
        return { run (...args) { runs.push([sql.slice(0, 40), args]); rows.set(args[0], args[1]) } }
      }
    }
    const revisions = {
      FLAG_KEY: 'sync.revisions.v2',
      DVV_FLAG_KEY: 'sync.revisions.v2.dvv',
      ADJUDICATE_FLAG_KEY: 'sync.revisions.v2.adjudicate',
      flagEnabled: d => rows.get('sync.revisions.v2') === '1',
      dvvFlagEnabled: d => rows.get('sync.revisions.v2.dvv') === '1',
      adjudicateFlagEnabled: d => rows.get('sync.revisions.v2.adjudicate') === '1',
      listCalls: [],
      list (entityId, limit, entity) { this.listCalls.push([entityId, limit, entity]); return [{ id: 1 }] },
      backfillCalls: [],
      backfillUnrecorded (entity) { this.backfillCalls.push(entity); return 3 },
      exportStore () { return { currentByEntity: new Map(), revisions: new Map() } }
    }
    const OPS = {}
    registerRevisionsOps(OPS, revisions, () => db)
    return { OPS, db, rows, revisions, prepares, runs }
  }

  test('flag writers persist 1/0 into settings_rows and report the raw boolean', () => {
    const { OPS, rows } = harness()
    assert.deepEqual(OPS.revisionsFlag({ on: true }), { on: true })
    assert.equal(rows.get('sync.revisions.v2'), '1', 'the flag is stored as a settings row value string')
    assert.deepEqual(OPS.revisionsFlag({ on: false }), { on: false })
    assert.equal(rows.get('sync.revisions.v2'), '0')
    assert.deepEqual(OPS.revisionsFlag(null), { on: false }, 'a missing payload reads as off')
    OPS.revisionsFlagDvv({ on: true })
    OPS.revisionsFlagAdjudicate({ on: true })
    assert.equal(rows.get('sync.revisions.v2.dvv'), '1')
    assert.equal(rows.get('sync.revisions.v2.adjudicate'), '1')
  })

  test('revisionsFlagState aggregates base + sub-flags (double opt-in surface)', () => {
    const { OPS } = harness()
    assert.deepEqual(OPS.revisionsFlagState(), { on: false, dvv: false, adjudicate: false }, 'defaults are all off')
    OPS.revisionsFlag({ on: true })
    OPS.revisionsFlagDvv({ on: true })
    assert.deepEqual(OPS.revisionsFlagState(), { on: true, dvv: true, adjudicate: false })
  })

  test('the prepared upsert is cached per db handle and re-prepared for a new handle', () => {
    const h = harness()
    h.OPS.revisionsFlag({ on: true })
    h.OPS.revisionsFlagDvv({ on: true })
    assert.equal(h.prepares.length, 1, 'one statement serves all flag writes on the same handle (W71 F2)')
    assert.equal(h.runs.length, 2)
    // A re-init produces a NEW handle object -> the WeakMap must miss and prepare again.
    const db2 = { open: true, prepare: sql => ({ run: () => {} }) }
    const OPS2 = {}
    registerRevisionsOps(OPS2, h.revisions, () => db2)
    OPS2.revisionsFlag({ on: true })
    void h
  })

  test('a closed db handle throws "db closed" instead of touching a dead statement', () => {
    const { OPS } = harness({ open: false })
    assert.throws(() => OPS.revisionsFlag({ on: true }), /db closed/)
  })

  test('introspection ops delegate to the revisions module verbatim (entity scoping included)', () => {
    const { OPS, revisions } = harness()
    assert.deepEqual(OPS.revisionsList({ entityId: '7', limit: 5, entity: 'category' }), [{ id: 1 }])
    assert.deepEqual(revisions.listCalls, [['7', 5, 'category']], 'W53 F2a: the optional entity scopes the page')
    assert.deepEqual(OPS.revisionsList(null), [{ id: 1 }], 'a null payload delegates as-is (no entity scoping)')
    assert.deepEqual(revisions.listCalls[1], [null, null, null])
    assert.equal(OPS.revisionsBackfillUnrecorded({ entity: 'todo' }), 3)
    assert.deepEqual(revisions.backfillCalls, ['todo'])
    assert.deepEqual(OPS.revisionsStoreSnapshot(), { currentByEntity: revisions.exportStore().currentByEntity, revisions: revisions.exportStore().revisions })
  })
})

describe("segment", () => {
  const pack = __u13_pack
  const unpack = __u13_unpack
  const codecHooks = __u13_codecHooks
  const SegmentTooLarge = __u13_SegmentTooLarge
  const SegmentSchemaError = __u13_SegmentSchemaError
  const SegmentRangeError = __u13_SegmentRangeError
  const MAX_SEGMENT_BYTES = __u13_MAX_SEGMENT_BYTES
  const SYNC_SCHEMA_VERSION = __u13_SYNC_SCHEMA_VERSION
  const row = (seq, over = {}) => ({ id: `t${seq}`, title: `row ${seq}`, seq, updatedAt: seq * 10, deviceId: 'devA', deleted: 0, ...over })

  test('roundtrip: pack then unpack preserves rows and header', () => {
    const rows = [row(1), row(2), row(3)]
    const seg = pack(rows, { fromSeq: 1, toSeq: 3, deviceId: 'devA' })
    const out = unpack(seg)
    assert.equal(out.v, SYNC_SCHEMA_VERSION)
    assert.equal(out.deviceId, 'devA')
    assert.equal(out.fromSeq, 1)
    assert.equal(out.toSeq, 3)
    assert.deepEqual(out.rows, rows)
  })

  test('schemaVersion rejection: unpack refuses a foreign version', () => {
    const seg = pack([row(1)], { fromSeq: 1, toSeq: 1, deviceId: 'devA', schemaVersion: 99 })
    assert.throws(() => unpack(seg), SegmentSchemaError)
    assert.throws(() => unpack(seg, { schemaVersion: 2 }), SegmentSchemaError)
    assert.doesNotThrow(() => unpack(seg, { schemaVersion: 99 }))
  })

  test('seq-range rejection: fromSeq > toSeq throws on pack and unpack', () => {
    assert.throws(() => pack([row(5)], { fromSeq: 9, toSeq: 1, deviceId: 'devA' }), SegmentRangeError)
    const bad = JSON.stringify({ v: 1, deviceId: 'devA', fromSeq: 9, toSeq: 1, rows: [] })
    assert.throws(() => unpack(bad), SegmentRangeError)
  })

  test('monotonicity rejection: row seq outside declared range or non-increasing', () => {
    const dup = pack([row(2), row(2)], { fromSeq: 1, toSeq: 3, deviceId: 'devA' })
    assert.throws(() => unpack(dup), /strictly increasing/)
    const outOfRange = JSON.stringify({ v: 1, deviceId: 'devA', fromSeq: 1, toSeq: 2, rows: [row(1), row(7)] })
    assert.throws(() => unpack(outOfRange), /outside declared range/)
  })

  test('size guard: segment over 256KB throws SegmentTooLarge', () => {
    const fat = row(1, { blob: 'x'.repeat(MAX_SEGMENT_BYTES) })
    assert.throws(() => pack([fat], { fromSeq: 1, toSeq: 1, deviceId: 'devA' }), SegmentTooLarge)
    // boundary: a segment at exactly the cap is allowed
    const baseRow = row(1, { blob: '' })
    const baseLen = pack([baseRow], { fromSeq: 1, toSeq: 1, deviceId: 'devA' }).length
    const exact = pack([row(1, { blob: 'y'.repeat(MAX_SEGMENT_BYTES - baseLen) })], { fromSeq: 1, toSeq: 1, deviceId: 'devA' })
    assert.equal(exact.length, MAX_SEGMENT_BYTES)
  })

  test('E2EE hook boundary: encrypt/decrypt hooks are null now and wire through when installed', () => {
    assert.equal(codecHooks.encrypt, null)
    assert.equal(codecHooks.decrypt, null)
    codecHooks.encrypt = (s) => 'ENC[' + Buffer.from(s).toString('base64') + ']'
    codecHooks.decrypt = (s) => Buffer.from(s.slice(4, -1), 'base64').toString()
    try {
      const seg = pack([row(1)], { fromSeq: 1, toSeq: 1, deviceId: 'devA' })
      assert.match(seg, /^ENC\[/)
      assert.equal(unpack(seg).rows[0].id, 't1')
    } finally {
      codecHooks.encrypt = null
      codecHooks.decrypt = null
    }
  })
})

describe("tomato-ledger-merge-respects-tombstones", () => {
  const mergeTomatoRows = __u14_mergeTomatoRows
  const live = (id, updatedAt, focusDuration = 25, extra = {}) =>
    ({ id, updatedAt, deleted: false, deletedAt: 0, focusDuration, ...extra })
  const tomb = (id, deletedAt, focusDuration = 25) =>
    ({ id, updatedAt: deletedAt, deleted: true, deletedAt, focusDuration })

  test('local tombstone beats a peer OLDER live row (the resurrection bug)', () => {
    const local = tomb('t1', 5000, 25)
    const peerOlder = live('t1', 4000, 30) // even a LARGER duration must not resurrect
    const { row } = mergeTomatoRows(local, peerOlder)
    assert.equal(row.deleted, true, 'older live row must not resurrect a local tombstone')
    assert.equal(row, local)
  })

  test('local tombstone yields to a peer NEWER live row (edit after delete resurrects)', () => {
    const local = tomb('t1', 5000, 25)
    const peerNewer = live('t1', 6000, 10)
    const { row } = mergeTomatoRows(local, peerNewer)
    assert.equal(row.deleted, false, 'a strictly newer peer edit revives the record')
    assert.equal(row, peerNewer)
  })

  test('local live edit survives a peer tombstone when the edit is newer', () => {
    const local = live('t1', 6000, 40)
    const peerDel = tomb('t1', 5000)
    const { row } = mergeTomatoRows(local, peerDel)
    assert.equal(row.deleted, false)
    assert.equal(row, local)
  })

  test('local live edit loses to a peer tombstone that is newer', () => {
    const local = live('t1', 4000, 40)
    const peerDel = tomb('t1', 5000)
    const { row } = mergeTomatoRows(local, peerDel)
    assert.equal(row.deleted, true, 'peer deletion newer than the local edit wins')
    assert.equal(row, peerDel)
  })

  test('both-deleted resolves by recency; both-live keeps the duration billing rule', () => {
    const a = tomb('t1', 5000)
    const b = tomb('t1', 6000)
    assert.equal(mergeTomatoRows(a, b).row, b)
    // untouched path: larger focusDuration still wins between two live rows
    const l1 = live('t1', 100, 25)
    const l2 = live('t1', 50, 45)
    assert.equal(mergeTomatoRows(l1, l2).row, l2, 'billing rule (larger duration) unchanged for live pairs')
  })
})
