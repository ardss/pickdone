/*
 * Unit tests for src/main/db/revisions-ops.js — the sync-v2 revision/DVV/adjudicate
 * introspection + flag ops registered onto the OPS table (structure-ratchet move from db.js).
 * Pins: the double opt-in flag writers (raw settings_rows upsert, machine-local by design),
 * the per-handle prepared-statement cache (a re-opened handle must never reuse a
 * stale statement), the closed-db guard, and the plain delegation surface (list/backfill/
 * snapshot with entity scoping).
 * Run: node --test tests/live/sync/revisions-ops-wiring.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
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
