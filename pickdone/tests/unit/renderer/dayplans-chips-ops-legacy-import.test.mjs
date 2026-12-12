/**
 * dayPlans chip ops — the SQLite-row-storage wrapper the archive tests don't drive:
 *   - allPlans: full planAll rows → the DayRail { day: { taskId: [{ mm, id }] } } shape
 *   - addChips / updateChip / removeChips: one atomic plan command per op through the command
 *     bus, each re-emitting the same-window 'day-plans-changed' event (the post-write broadcast
 *     excludes the initiator, so the window event is what refreshes this window's timeline)
 *   - importLegacyOnce: the pre-row-storage LS snapshot fallback — imports only on an EMPTY
 *     library, filters junk day keys / bad mm values, deletes the LS key only after a genuinely
 *     successful import (never when the DB already has chips — manual review instead)
 * Storage is an in-memory rows array behind the same window.commands / window.todoAPI seams the
 * production command bus uses — no disk, no IPC.
 * Run: node --test tests/unit/renderer/dayplans-chips-ops-legacy-import.test.mjs
 */
import '../../support/shims.mjs'
import { test, beforeEach } from 'vitest'
import assert from 'node:assert/strict'
import * as dayPlans from '../../../renderer/js/utils/dayPlans.js'

// pingLocal uses the DOM CustomEvent global; plain Node only has it from v19 on
if (typeof globalThis.CustomEvent !== 'function') {
  globalThis.CustomEvent = class CustomEvent { constructor (type) { this.type = type } }
}

const rows = [] // the chip library: { id, day, taskId, mm }
const events = [] // window events re-emitted by pingLocal
let nextId = 1

beforeEach(() => {
  rows.length = 0
  events.length = 0
  nextId = 1
  globalThis.window.dispatchEvent = e => events.push(e.type)
  globalThis.window.commands = {
    commit: async (kind, verb, payload) => {
      assert.equal(kind, 'plan', 'every chip op goes through the plan command channel')
      if (verb === 'putMany') {
        const ids = payload.map(chip => {
          const row = { id: 'chip-' + nextId++, ...chip }
          rows.push(row)
          return row.id
        })
        return ids
      }
      if (verb === 'put') {
        const row = rows.find(r => r.id === payload.id)
        assert.ok(row, 'updateChip targets an existing chip row')
        row.day = payload.day
        row.mm = payload.mm
        return true
      }
      if (verb === 'removeIds') {
        const doomed = new Set(payload)
        for (let i = rows.length - 1; i >= 0; i--) if (doomed.has(rows[i].id)) rows.splice(i, 1)
        return true
      }
      throw Error('UNEXPECTED_VERB:' + verb)
    }
  }
  globalThis.window.todoAPI = {
    dbCall: async op => {
      assert.equal(op, 'planAll', 'reads go through the single planAll read op')
      return rows.map(r => ({ ...r }))
    }
  }
  globalThis.localStorage.removeItem('dayPlanState')
})

/* ---------- allPlans ---------- */

test('allPlans groups planAll rows into the day → task → [{mm,id}] DayRail shape', async () => {
  rows.push(
    { id: 'c1', day: '2026-12-12', taskId: 't1', mm: '09:00' },
    { id: 'c2', day: '2026-12-12', taskId: 't1', mm: '14:30' },
    { id: 'c3', day: '2026-12-12', taskId: 't2', mm: '21:00' },
    { id: 'c4', day: '2026-12-13', taskId: 't3', mm: '07:15' }
  )
  const plans = await dayPlans.allPlans()
  assert.deepEqual(plans, {
    '2026-12-12': { t1: [{ mm: '09:00', id: 'c1' }, { mm: '14:30', id: 'c2' }], t2: [{ mm: '21:00', id: 'c3' }] },
    '2026-12-13': { t3: [{ mm: '07:15', id: 'c4' }] }
  }, 'multiple chips per task stay in row order inside their day bucket')
  rows.length = 0
  assert.deepEqual(await dayPlans.allPlans(), {}, 'an empty library reads as no plans at all')
})

/* ---------- addChips / updateChip / removeChips ---------- */

test('addChips persists chips atomically and re-emits the same-window refresh event', async () => {
  const chips = [
    { taskId: 't1', day: '2026-12-12', mm: '09:00' },
    { taskId: 't2', day: '2026-12-12', mm: '10:30' }
  ]
  const ids = await dayPlans.addChips(chips)
  assert.deepEqual(ids, ['chip-1', 'chip-2'], 'the minted row ids come back to the caller')
  assert.deepEqual(rows.map(r => [r.taskId, r.day, r.mm]), [
    ['t1', '2026-12-12', '09:00'], ['t2', '2026-12-12', '10:30']
  ], 'each chip landed as its own plan row')
  assert.deepEqual(events, ['day-plans-changed'], 'the local timeline refresh fired exactly once')
})

test('updateChip rewrites the moved chip row in place', async () => {
  const [id] = await dayPlans.addChips([{ taskId: 't1', day: '2026-12-12', mm: '09:00' }])
  events.length = 0
  const r = await dayPlans.updateChip(id, '2026-12-13', '15:45')
  assert.equal(r, true, 'the single-row write resolves truthy')
  assert.deepEqual(rows, [{ id, day: '2026-12-13', taskId: 't1', mm: '15:45' }],
    'day and mm changed, taskId and id untouched')
  assert.deepEqual(events, ['day-plans-changed'])
})

test('removeChips normalizes a bare id to a list and deletes the rows', async () => {
  const [a, b] = await dayPlans.addChips([
    { taskId: 't1', day: '2026-12-12', mm: '09:00' },
    { taskId: 't1', day: '2026-12-12', mm: '10:00' }
  ])
  events.length = 0
  await dayPlans.removeChips(a) // a single id, not wrapped by the caller
  assert.deepEqual(rows.map(r => r.id), [b], 'the bare id removed exactly its row')
  await dayPlans.removeChips([b, 'chip-ghost'])
  assert.deepEqual(rows, [], 'a list removes every matching row, unknown ids are no-ops')
  assert.deepEqual(events, ['day-plans-changed', 'day-plans-changed'], 'each removal refreshed the timeline')
})

/* ---------- importLegacyOnce ---------- */

const seedLS = doc => globalThis.localStorage.setItem('dayPlanState', JSON.stringify(doc))

test('importLegacyOnce is a no-op without an LS snapshot (returns 0, commits nothing)', async () => {
  assert.equal(await dayPlans.importLegacyOnce(), 0, 'no snapshot → no import')
  assert.deepEqual(rows, [], 'the library was not touched')
  assert.deepEqual(events, [], 'no refresh event for a no-op')
})

test('importLegacyOnce imports a valid snapshot into an EMPTY library and consumes the LS key', async () => {
  seedLS({
    _meta: { migratedAt: 1 },                    // underscore keys are bookkeeping, skipped
    notaday: { t9: [{ mm: '08:00' }] },          // non-date keys are skipped
    '2026-12-12': {
      t1: [{ mm: '09:00' }, { mm: '9:5' }, null, 'junk'],  // only /^\d{2}:\d{2}$/ chips survive
      t2: 'not-an-array'                          // non-array task entries are skipped
    },
    '12/12/2026': { t3: [{ mm: '08:00' }] }       // non-ISO-shaped keys fail the day regex
  })
  const n = await dayPlans.importLegacyOnce()
  assert.equal(n, 1, 'exactly the one well-formed chip was imported')
  assert.deepEqual(rows, [{ id: 'chip-1', taskId: 't1', day: '2026-12-12', mm: '09:00' }],
    'the chip went through plan.putMany with its day/task/time intact')
  assert.equal(globalThis.localStorage.getItem('dayPlanState'), null,
    'the LS key is deleted ONLY after a genuinely successful import')
  assert.deepEqual(events, [], 'the import path relies on the startup order, no local re-emit (unlike addChips)')
})

test('importLegacyOnce refuses to import when the library already has chips (manual review)', async () => {
  await dayPlans.addChips([{ taskId: 't1', day: '2026-12-12', mm: '09:00' }])
  seedLS({ '2026-12-12': { t2: [{ mm: '10:00' }] } })
  const warns = []
  const origWarn = console.warn
  console.warn = (...a) => warns.push(a.join(' '))
  try {
    assert.equal(await dayPlans.importLegacyOnce(), 0, 'a non-empty library imports nothing')
    assert.equal(rows.length, 1, 'the existing chips are untouched')
    assert.equal(globalThis.localStorage.getItem('dayPlanState') != null, true,
      'the leftover LS snapshot is KEPT for manual verification, never silently lost')
    assert.ok(warns.some(w => w.includes('[dayPlans]')), 'the situation is warned about, not silent')
  } finally {
    console.warn = origWarn
  }
})

test('importLegacyOnce: a snapshot with no legal chips imports nothing and keeps the LS key', async () => {
  seedLS({ '2026-12-12': { t1: [{ mm: 'bad' }], t2: 'nope' }, _private: {} })
  assert.equal(await dayPlans.importLegacyOnce(), 0, 'zero surviving chips → zero imports')
  assert.deepEqual(rows, [])
  assert.equal(globalThis.localStorage.getItem('dayPlanState') != null, true,
    'the key is only removed after a real import — junk stays for inspection')
  assert.deepEqual(events, [], 'no refresh when nothing changed')
})

test('importLegacyOnce swallows a corrupt snapshot (treated as no schedule)', async () => {
  globalThis.localStorage.setItem('dayPlanState', '{not json at all')
  assert.equal(await dayPlans.importLegacyOnce(), 0, 'a JSON parse failure degrades to 0')
  assert.deepEqual(rows, [], 'nothing was committed from the corrupt document')
})
