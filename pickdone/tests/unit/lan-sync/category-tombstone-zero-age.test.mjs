/* A legacy category tombstone whose row is still present with deletedAt=0 never egresses or
 * adjudicates ingress with an effective LWW age of 0 (merge.mjs's `??` does not skip 0, so a
 * zero age would lose to ANY inbound live row).
 *
 * Egress (sync-apply-hydrate.hydrateRow, category branch): such a tombstone hydrates with the
 * ptr.ts age, like the tomato and plan/filter branches. Ingress (sync-apply.js category
 * localRow): the same zero-age shape is normalized with the row's own updatedAt (the honest
 * local stamp when the row is present), so an older live peer row cannot resurrect it.
 *
 * Run: node --test tests/unit/lan-sync/category-tombstone-zero-age.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { createRequire } from 'node:module'
const require_ = createRequire(import.meta.url)
const { hydrateRow, applyRowSafe } = require_('../../../src/main/sync-apply.js')

test('egress: a legacy category tombstone (deletedAt=0) hydrates with the ptr.ts age, not 0', () => {
  const state = {}
  const cache = {
    category: id => ({ id, deleted: 1, deletedAt: 0, updatedAt: 5000, categoryName: 'Legacy' }),
  }
  const ptr = { seq: 7, entity: 'category', entityId: 'cat-1', ts: 9000 }
  const row = hydrateRow(state, ptr, cache)
  assert.ok(row, 'the tombstone hydrates')
  assert.equal(row.deleted, true)
  assert.equal(row.deletedAt, 9000, 'pre-fix this was 0 — an age-0 tombstone loses LWW to any inbound live row')
  assert.equal(row.updatedAt, 5000)
})

test('egress: a live category row still hydrates live with deletedAt 0', () => {
  const state = {}
  const cache = { category: id => ({ id, deleted: 0, deletedAt: 0, updatedAt: 5000 }) }
  const row = hydrateRow(state, { seq: 7, entity: 'category', entityId: 'cat-1', ts: 9000 }, cache)
  assert.equal(row.deleted, false)
  assert.equal(row.deletedAt, 0)
})

test('ingress: an older live peer row must not resurrect a legacy (deletedAt=0) local category tombstone', () => {
  const localTomb = { id: 'cat-1', deleted: 1, deletedAt: 0, updatedAt: 5000 }
  const state = {
    deviceId: 'devW91',
    applyCache: { category: id => (id === 'cat-1' ? localTomb : undefined) },
    db: { call: (op) => { if (op === 'upsertCategoryMany') applied = true; return true } },
    applied: { kinds: new Set(), conflicts: [], settingsPatch: {} },
  }
  let applied = false
  const incoming = {
    seq: 3, entity: 'category', id: 'cat-1', ts: 3000,
    updatedAt: 3000, deleted: false, deletedAt: 0,
    data: { id: 'cat-1', deleted: 0, deletedAt: 0, updatedAt: 3000, categoryName: 'Peer edit' },
  }

  const ok = applyRowSafe(state, incoming)
  assert.equal(ok, false, 'the local tombstone (effective age = its updatedAt 5000) stands')
  assert.equal(applied, false, 'pre-fix the age-0 tombstone lost LWW and the stale live row was applied')
})
