/**
 * [W87 F1] habits/replaceAll must persist the TOMBSTONE-FILTERED arrays to LS, not the raw
 * restore blob's arrays. Before the fix the memory copy was filtered but `clean.habits` /
 * `clean.moments` carried the blob's raw arrays — and load() seeds from LS WITHOUT tombstone
 * filtering, so a habit deleted between the backup and the restore resurrected on next boot.
 *
 * Run: node --test tests/unit/renderer/habits-replaceall-persists-filtered-arrays.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

if (!globalThis.window.location) globalThis.window.location = { hash: '' }
if (!globalThis.window.todoAPI) {
  globalThis.window.todoAPI = {
    dbCall: async () => 'ok'
  }
}

const habits = (await import('../../../renderer/js/store/habits.js')).default

test('replaceAll persists the tombstone-filtered habits/moments to LS (deleted stays deleted)', () => {
  const lsWrites = []
  const origSet = globalThis.localStorage.setItem
  globalThis.localStorage.setItem = (k, v) => { lsWrites.push([k, v]) }
  try {
    const s = {
      habits: [{ id: 'keep', name: 'Keep', records: {} }],
      moments: [{ id: 'm-keep', records: {} }],
      deleted: [{ id: 'gone', deletedAt: 12345 }],
      deletedMoments: [{ id: 'm-gone', deletedAt: 12345 }],
      savedAt: 100
    }
    // restore blob predates the deletes: still carries the later-deleted habit/moment, no tombstones
    const blob = {
      schemaV: 1,
      savedAt: 200,
      habits: [{ id: 'keep', name: 'Keep', records: {} }, { id: 'gone', name: 'Gone', records: {} }],
      moments: [{ id: 'm-keep', records: {} }, { id: 'm-gone', records: {} }]
    }
    habits.mutations.replaceAll(s, blob)

    assert.deepEqual(s.habits.map(h => h.id), ['keep'], 'memory filters the tombstoned habit')
    assert.deepEqual(s.moments.map(m => m.id), ['m-keep'], 'memory filters the tombstoned moment')
    assert.equal(s.deleted.length, 1, 'tombstone survives in state')

    const written = lsWrites.filter(([k]) => k === 'habitsState')
    assert.ok(written.length === 1, 'LS blob rewritten exactly once')
    const clean = JSON.parse(written[0][1])
    assert.deepEqual(clean.habits.map(h => h.id), ['keep'], 'LS carries the FILTERED habits (no resurrection on next boot)')
    assert.deepEqual(clean.moments.map(m => m.id), ['m-keep'], 'LS carries the FILTERED moments')
    assert.deepEqual(clean.deleted.map(d => d.id), ['gone'], 'tombstones survive the LS rewrite')
    assert.equal(clean.force, undefined, 'internal force flag stripped')
  } finally {
    globalThis.localStorage.setItem = origSet
  }
})
