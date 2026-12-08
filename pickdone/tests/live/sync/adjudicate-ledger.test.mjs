/*
 * Unit tests for src/main/sync/adjudicate.js — the delete-vs-edit adjudication layer and
 * the conflict-surfacing helpers.
 * Harness: a fake sync state ({ db.call } over an in-memory meta map) and a fake write
 * door; no Electron. Behaviours pinned:
 *  1. adjudication is a double opt-in (both flags must be on)
 *  2. adjudicateDeleteEditOutcome persists a user-perceivable record for each outcome and
 *     never fails the apply (a broken write door only counts the failure)
 *  3. the adjudication ledger is capped and pruned by parsed age (base-36 ts-seq keys)
 *  4. conflict backups get unique, age-ordered meta keys
 *  5. the causal receive seam degrades to LWW when the flag, store or read is unavailable
 * Run: node --test tests/live/sync/adjudicate-ledger.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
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
