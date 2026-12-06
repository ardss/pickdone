/**
 * Executed coverage for pure modules that landed with the workspace/UX waves after the last
 * green coverage baseline (2026-11-03..2026-12-06) but were never EXECUTED by the unit pool —
 * they were either source-pinned only or imported solely by harness-stripped SFCs:
 *
 *   - shared/habits/records-merge.mjs       cross-platform habit merge adjudication (mergeHabitRow)
 *   - components/day-rail/plans.js          day-rail plan-chip helpers (uid/migrate/bucket/drop/prune)
 *   - components/dep-view/deps.js           dependency-edge helpers (missingDeps/cycle/project header)
 *   - components/settings/settingsMisc.js   settings tab restore + white-noise labels
 *   - components/settings/buildInfo.js      build fingerprint resolver
 *   - components/editpanel/taskCopy.js      copy-task handoff choreography (mocked doors)
 *
 * Run: node --test tests/unit/components/dec-rework-pure-modules.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeHabitRecords, isStaleExternalRound, unionMaxRecords, unionUncheckedAt,
  filterUncheckedDays, mergeHabitRecords, unionMoments, mergeHabitTombstones,
  applyHabitTombstones, pruneSupersededTombstones, habitRecordMapsEqual, mergeHabitRow,
  toggleHabitCheckIn, mergeMomentTombstones, applyMomentTombstones
} from '../../../shared/habits/records-merge.mjs'
import {
  planUid, uniquePlanUid, validPlanMm, migratePlansShape, collectUsedPlanIds,
  bucketPlansByHour, applyDropToPlans, collectPruneKeepKeys, prunePlansInPlace
} from '../../../renderer/js/components/day-rail/plans.js'
import { missingDeps, missingCount, createsCycle, projectHeaderInfo } from '../../../renderer/js/components/dep-view/deps.js'
import { restoreSettingsTab, customAudioLabel } from '../../../renderer/js/components/settings/settingsMisc.js'
import { resolveBuildFingerprint } from '../../../renderer/js/components/settings/buildInfo.js'
import { copyTaskFull } from '../../../renderer/js/components/editpanel/taskCopy.js'

// ==================== shared/habits/records-merge.mjs ====================

test('normalizeHabitRecords coerces legacy habits to safe record maps without touching good rows', () => {
  const habits = [
    { id: 'a' }, // no records at all
    { id: 'b', records: 'garbage' }, // non-object
    { id: 'c', records: ['nope'] }, // array
    { id: 'd', records: { '2026-01-02': true }, uncheckedAt: null, recordsAt: 5 }, // bad LEDGER maps only
    { id: 'e', records: { '2026-01-03': true }, uncheckedAt: { '2026-01-01': 9 }, recordsAt: { '2026-01-01': 9 } }
  ]
  normalizeHabitRecords(habits)
  assert.deepEqual(habits[0].records, {})
  assert.deepEqual(habits[1].records, {})
  assert.deepEqual(habits[2].records, {})
  assert.deepEqual(habits[3].records, { '2026-01-02': true }, 'a valid records map is kept; only the ledger maps coerce')
  assert.deepEqual(habits[3].uncheckedAt, {})
  assert.deepEqual(habits[3].recordsAt, {})
  assert.equal(habits[4].uncheckedAt['2026-01-01'], 9, 'a good row keeps its ledger maps')
  assert.deepEqual(normalizeHabitRecords('not-a-list'), 'not-a-list', 'non-array passthrough')
})

test('isStaleExternalRound ties REJECT (prior writer wins) and NaN stamps read as 0', () => {
  assert.equal(isStaleExternalRound(100, 100), true)
  assert.equal(isStaleExternalRound(99, 100), true)
  assert.equal(isStaleExternalRound(101, 100), false)
  assert.equal(isStaleExternalRound(undefined, 0), true)
})

test('unionMaxRecords keeps the larger per-day value (boolean true counts as 1)', () => {
  const out = unionMaxRecords({ '2026-01-01': true, '2026-01-02': 3 }, { '2026-01-02': 5, '2026-01-03': true })
  assert.equal(out['2026-01-01'], true)
  assert.equal(out['2026-01-02'], 5)
  assert.equal(out['2026-01-03'], true)
  assert.deepEqual(unionMaxRecords(null, { d: 1 }), { d: 1 })
  assert.deepEqual(unionMaxRecords({ d: 1 }, 'garbage'), { d: 1 })
})

test('unionUncheckedAt merges tombstone maps union-max', () => {
  const out = unionUncheckedAt({ a: 5 }, { a: 7, b: 1 })
  assert.equal(out.a, 7)
  assert.equal(out.b, 1)
  assert.deepEqual(unionUncheckedAt(undefined, 'x'), {})
})

test('filterUncheckedDays drops check-ins whose tombstone is newer-or-equal, keeps strictly-later ones', () => {
  const h = {
    records: { '2026-01-01': true, '2026-01-02': true, '2026-01-03': true },
    uncheckedAt: { '2026-01-01': 10, '2026-01-02': 10 },
    recordsAt: { '2026-01-01': 5, '2026-01-02': 20 }
  }
  filterUncheckedDays(h)
  assert.equal(h.records['2026-01-01'], undefined, 'tombstone(10) >= check stamp(5): check-in dropped')
  assert.equal(h.records['2026-01-02'], true, 'check-in(20) strictly after tombstone(10) survives')
  assert.equal(h.records['2026-01-03'], true, 'days without tombstones survive')
  // no tombstone map: passthrough, never throws
  const bare = { records: { d: 1 } }
  assert.equal(filterUncheckedDays(bare), bare)
  assert.equal(filterUncheckedDays(null), null)
})

test('mergeHabitRecords folds local-only check-ins into the incoming rows by id and arbitrates tombstones', () => {
  const incoming = [{ id: 'h1', records: { '2026-01-01': true } }]
  const local = [{ id: 'h1', records: { '2026-01-02': true }, uncheckedAt: {}, recordsAt: {} }]
  const out = mergeHabitRecords(incoming, local)
  assert.deepEqual(Object.keys(out[0].records).sort(), ['2026-01-01', '2026-01-02'])
  // a local row the incoming blob never saw contributes nothing to unknown ids
  const out2 = mergeHabitRecords([{ id: 'x', records: {} }], [{ id: 'h1', records: { d: 1 } }])
  assert.deepEqual(out2[0].records, {})
})

test('unionMoments unions by id and fills only missing keys on collisions', () => {
  const out = unionMoments(
    [{ id: 1, name: 'a', day: '2026-01-01' }],
    [{ id: 1, name: 'OVERWRITE-ME', note: 'kept' }, { id: 2, name: 'b' }, null, { name: 'no-id' }]
  )
  assert.equal(out.length, 2)
  assert.equal(out[0].name, 'a', 'incoming wins existing keys')
  assert.equal(out[0].note, 'kept', 'local fills only missing keys')
  assert.equal(out[1].name, 'b')
  assert.deepEqual(unionMoments(null, []), [])
})

test('habit tombstones: union-max merge, apply drops dead ids, prune drops superseded ones', () => {
  const merged = mergeHabitTombstones([{ id: 1, deletedAt: 5 }], [{ id: 2, deletedAt: 9 }, { id: 1, deletedAt: 3 }, null, { deletedAt: 4 }])
  assert.deepEqual(merged, [{ id: 1, deletedAt: 5 }, { id: 2, deletedAt: 9 }])
  assert.equal(mergeMomentTombstones, mergeHabitTombstones, 'moments share the tombstone merge')
  const alive = [{ id: 1 }, { id: 2 }, { id: 3 }]
  assert.deepEqual(applyHabitTombstones(alive, [{ id: 2 }]), [{ id: 1 }, { id: 3 }])
  assert.equal(applyMomentTombstones(alive, []), alive, 'no tombstones: no filtering')
  const tombs = [{ id: 1, deletedAt: 5 }, { id: 2, deletedAt: 50 }]
  assert.deepEqual(pruneSupersededTombstones(tombs, new Set([1]), 10), [{ id: 2, deletedAt: 50 }])
  assert.equal(pruneSupersededTombstones(tombs, new Set([1]), 3), tombs, 'older inbound round prunes nothing')
  assert.equal(pruneSupersededTombstones(tombs, null, 10), tombs)
  assert.equal(pruneSupersededTombstones('x', new Set(), 10), 'x')
})

test('habitRecordMapsEqual compares the three ledger maps (missing maps read as empty)', () => {
  const mk = (r, ra, u) => ({ records: r, recordsAt: ra, uncheckedAt: u })
  assert.equal(habitRecordMapsEqual(mk({ d: 1 }, {}, {}), mk({ d: 1 }, {}, {})), true)
  assert.equal(habitRecordMapsEqual(mk({ d: 1 }, {}, {}), mk({ d: 2 }, {}, {})), false)
  assert.equal(habitRecordMapsEqual(mk({ d: 1 }, {}, {}), mk({}, {}, {})), false)
  assert.equal(habitRecordMapsEqual(null, mk({}, {}, {})), true, 'both sides read as empty maps')
})

test('mergeHabitRow adjudicates every delete/live collision verdict', () => {
  const now = 1700000000000
  // invalid inbound row
  assert.deepEqual(mergeHabitRow(null, null, { now }), { apply: false, verdict: 'rejected' })
  assert.deepEqual(mergeHabitRow({}, { id: '' }, { now }), { apply: false, verdict: 'rejected' })
  // brand-new habit from a peer
  const fresh = mergeHabitRow(null, { id: 'h1', name: 'Run', updatedAt: 100 }, { now })
  assert.equal(fresh.apply, true)
  assert.equal(fresh.verdict, 'applied')
  assert.equal(fresh.row.id, 'h1')
  assert.equal(fresh.row.deleted, 0)
  assert.equal(fresh.row.updatedAt, 100)
  // both deleted: equal stamps skip idempotently, older local skips stale, newer inbound applies
  const del = s => ({ id: 'h', deleted: 1, deletedAt: s, updatedAt: s })
  assert.deepEqual(mergeHabitRow(del(5), { ...del(5), name: 'x' }, { now }), { apply: false, verdict: 'idempotent_skip' })
  assert.deepEqual(mergeHabitRow(del(9), { ...del(5), name: 'x' }, { now }), { apply: false, verdict: 'stale_skip' })
  const delWin = mergeHabitRow(del(5), { ...del(9), name: 'x' }, { now })
  assert.equal(delWin.verdict, 'applied')
  assert.equal(delWin.row.deleted, 1)
  assert.equal(delWin.row.deletedAt, 9)
  // deleted-vs-live
  assert.deepEqual(mergeHabitRow(del(9), { id: 'h', deleted: 0, updatedAt: 5 }, { now }), { apply: false, verdict: 'stale_skip' })
  const tombstoneWins = mergeHabitRow({ id: 'h', deleted: 0, updatedAt: 5 }, { id: 'h', deleted: 1, deletedAt: 9, updatedAt: 9 }, { now })
  assert.equal(tombstoneWins.verdict, 'conflict_tombstone_wins')
  assert.equal(tombstoneWins.row.deleted, 1)
  const editWins = mergeHabitRow(del(5), { id: 'h', deleted: 0, updatedAt: 9, records: { d: true } }, { now })
  assert.equal(editWins.verdict, 'conflict_edit_wins')
  assert.equal(editWins.row.deleted, 0)
  assert.equal(editWins.row.records.d, true, 'revive normalizes the check-in maps')
})

test('mergeHabitRow both-live: equal stamps dedupe or bump, older local folds facts in, newer inbound wins config', () => {
  const now = 1700000000000
  const live = (updatedAt, records) => ({ id: 'h', name: 'n', deleted: 0, updatedAt, records, recordsAt: {}, uncheckedAt: {} })
  // equal stamps + identical maps: idempotent skip
  assert.deepEqual(mergeHabitRow(live(5, { d: true }), live(5, { d: true }), { now }), { apply: false, verdict: 'idempotent_skip' })
  // equal stamps and local already knows every incoming fact: the union equals local → skip
  assert.equal(mergeHabitRow(live(5, { d: true, e: true }), live(5, { d: true }), { now }).verdict, 'idempotent_skip')
  // equal stamps + incoming carries an extra check-in fact: applied
  const eq = mergeHabitRow(live(5, { d: true }), live(5, { d: true, e: true }), { now })
  assert.equal(eq.verdict, 'applied')
  assert.equal(eq.row.records.e, true)
  assert.equal(eq.row.records.d, true)
  // local stamp newer, incoming brings only known facts: stale skip
  assert.deepEqual(mergeHabitRow(live(9, { d: true }), live(5, { d: true }), { now }), { apply: false, verdict: 'stale_skip' })
  // local stamp newer, incoming carries a NEW check-in: local config wins, facts fold in
  const fold = mergeHabitRow(live(9, { d: true }), live(5, { d: true, e: true }), { now })
  assert.equal(fold.verdict, 'applied')
  assert.equal(fold.row.updatedAt, 9, 'local config stays authoritative')
  assert.equal(fold.row.records.e, true)
  // inbound stamp newer: incoming config wins
  const inWin = mergeHabitRow(live(5, {}), { ...live(9, { f: true }), name: 'renamed' }, { now })
  assert.equal(inWin.verdict, 'applied')
  assert.equal(inWin.row.name, 'renamed')
  assert.equal(inWin.row.records.f, true)
})

test('toggleHabitCheckIn toggles a day with ledger stamps and JSON-clones the result', () => {
  const day = '2026-01-05'
  const checked = toggleHabitCheckIn({ id: 'h', records: {}, recordsAt: {}, uncheckedAt: {}, updatedAt: 100 }, day, 200)
  assert.equal(checked.records[day], true)
  assert.equal(checked.recordsAt[day], 200)
  assert.equal(checked.updatedAt, 200)
  const unchecked = toggleHabitCheckIn(checked, day, 300)
  assert.equal(unchecked.records[day], undefined)
  assert.equal(unchecked.uncheckedAt[day], 300)
  const rechecked = toggleHabitCheckIn(unchecked, day, 400)
  assert.equal(rechecked.records[day], true)
  assert.equal(rechecked.uncheckedAt[day], undefined, 're-check clears the tombstone')
  assert.throws(() => toggleHabitCheckIn(null, day), TypeError)
  assert.throws(() => toggleHabitCheckIn({ records: {} }, ''), TypeError)
})

// ==================== day-rail/plans.js ====================

test('plan chips: uid format, uniquePlanUid avoids loaded ids, validPlanMm gates the mm grammar', () => {
  assert.match(planUid(), /^pl_[0-9a-z]+$/)
  const used = new Set()
  const uid = uniquePlanUid(used)
  assert.ok(!used.has(uid))
  // every roll landing on a used id falls through to the extended-random branch
  const foe = { has: () => true }
  assert.match(uniquePlanUid(foe), /^pl_[0-9a-z]{6,}/)
  assert.equal(validPlanMm('09:30'), true)
  assert.equal(validPlanMm('23:59'), true)
  assert.equal(validPlanMm('24:00'), false)
  assert.equal(validPlanMm('9:30'), false)
  assert.equal(validPlanMm(930), false)
  assert.equal(validPlanMm(null), false)
})

test('migratePlansShape upgrades all three plan-map generations and drops invalid entries', () => {
  const migrated = migratePlansShape({
    d1: { t1: '09:30' }, // gen1: one task one slot string
    d2: { t1: ['09:30', '10:00'] }, // gen2: string arrays
    d3: { t1: [{ mm: '11:00', id: 'keep' }, { mm: 'nope', id: 'x' }] }, // gen3 objects
    d4: { t1: { bad: 1 } } // neither string nor array: key deleted
  })
  assert.deepEqual(migrated.d1.t1, [{ mm: '09:30', id: migrated.d1.t1[0].id }])
  assert.equal(migrated.d2.t1.length, 2)
  assert.deepEqual(migrated.d3.t1, [{ mm: '11:00', id: 'keep' }])
  assert.equal(migrated.d4.t1, undefined)
  assert.deepEqual(migratePlansShape('x'), {})
  assert.deepEqual(migratePlansShape({ d: null }).d, null, 'a null day is skipped as-is')
})

test('collectUsedPlanIds + bucketPlansByHour shape the rail view model', () => {
  const plans = { d1: { t1: [{ mm: '09:30', id: 'p1' }], t2: [{ mm: '09:45', id: 'p2' }] } }
  assert.deepEqual([...collectUsedPlanIds(plans)].sort(), ['p1', 'p2'])
  const todoList = [
    { taskId: 't1', taskContent: 'Write tests', complete: false },
    { taskId: 't2', taskContent: 'Gone', complete: true }
  ]
  const t = k => k
  const buckets = bucketPlansByHour(plans.d1, todoList, t)
  assert.equal(buckets[9].length, 2)
  assert.equal(buckets[9][0].name, 'Write tests')
  assert.equal(buckets[9][0].count, 1)
  assert.equal(buckets[9][1].name, 'Gone')
  assert.equal(buckets[9][1].done, true)
  // a malformed mm is dropped outright (no ghost rows)
  const bad = bucketPlansByHour({ t9: [{ mm: 'xx:00', id: 'p3' }] }, [], t)
  assert.deepEqual(bad, {})
  assert.deepEqual(bucketPlansByHour(null, todoList, t), {})
})

test('applyDropToPlans: first drop creates, later drops append, in-rail moves splice by planId', () => {
  const usedIds = new Set()
  const plans = {}
  // first drop creates the day+task bucket
  let ops = applyDropToPlans(plans, '2026-01-01', 't1', '09:00', null, usedIds)
  assert.deepEqual(ops, [{ op: 'addChips', chips: [{ taskId: 't1', day: '2026-01-01', mm: '09:00', id: ops[0].chips[0].id }] }])
  assert.deepEqual(plans['2026-01-01'].t1.map(c => c.mm), ['09:00'])
  // second drop appends another instance of the same task
  ops = applyDropToPlans(plans, '2026-01-01', 't1', '10:00', null, usedIds)
  assert.equal(ops[0].op, 'addChips')
  assert.deepEqual(plans['2026-01-01'].t1.map(c => c.mm), ['09:00', '10:00'])
  // in-rail move: the chip with that planId moves slots, id preserved (W54 F1)
  const planId = plans['2026-01-01'].t1[1].id
  ops = applyDropToPlans(plans, '2026-01-01', 't1', '11:30', { taskId: 't1', planId }, usedIds)
  assert.deepEqual(ops, [{ op: 'updateChip', planId, day: '2026-01-01', mm: '11:30' }])
  assert.deepEqual(plans['2026-01-01'].t1.map(c => c.mm), ['09:00', '11:30'])
  assert.equal(plans['2026-01-01'].t1[1].id, planId)
})

test('prune keep-window: [-366d, +7d] keys and in-place pruning report dirtiness', () => {
  const localDayKey = d => new Date(+d).toISOString().slice(0, 10)
  const dayShift = (d, n) => new Date(+d + n * 86400000)
  const now = new Date('2026-06-15T12:00:00Z')
  const keep = collectPruneKeepKeys(now, localDayKey, dayShift)
  assert.equal(keep.size, 374, '[-7 back .. +366 forward] inclusive')
  assert.equal(keep.has('2026-06-15'), true)
  assert.equal(keep.has(localDayKey(dayShift(now, -7))), true, 'the past week stays')
  assert.equal(keep.has(localDayKey(dayShift(now, -8))), false)
  assert.equal(keep.has(localDayKey(dayShift(now, 366))), true, 'the ~1-year reachable future horizon stays')
  assert.equal(keep.has(localDayKey(dayShift(now, 367))), false)
  const plans = { '2026-06-15': {}, '1999-01-01': {} }
  assert.equal(prunePlansInPlace(plans, keep), true)
  assert.deepEqual(Object.keys(plans), ['2026-06-15'])
  assert.equal(prunePlansInPlace(plans, keep), false, 'nothing left to prune: not dirty')
})

// ==================== dep-view/deps.js ====================

const byId = {
  a: { taskId: 'a', taskContent: 'A', predecessors: '[]', complete: false },
  b: { taskId: 'b', taskContent: 'B', predecessors: '["a"]', complete: false },
  c: { taskId: 'c', taskContent: 'C', predecessors: '["b","gone"]', complete: true }
}

test('missingDeps/missingCount surface only uncompleted prerequisites, first 3', () => {
  assert.deepEqual(missingDeps(byId.b, byId), [{ id: 'a', name: 'A' }])
  assert.equal(missingCount(byId.b, byId), 1)
  // c depends on b (uncompleted → blocks) and 'gone' (unknown id → no row, drops out)
  assert.equal(missingCount(byId.c, byId), 1)
  assert.deepEqual(missingDeps(byId.c, byId), [{ id: 'b', name: 'B' }], 'unknown ids have no p and drop out')
  // slice(0, 3): a task with four blockers reports the first three chips
  const many = { taskId: 'm', predecessors: '["a","b","c","d4"]' }
  const wide = { ...byId, d4: { taskId: 'd4', taskContent: 'D4', predecessors: '[]', complete: false } }
  // a, b, d4 are uncompleted blockers; c (a prereq id that IS completed) does not block
  assert.equal(missingDeps(many, wide).length, 3)
  assert.equal(missingCount(many, wide), 3)
})

test('createsCycle walks the FULL live map (A14 cross-project chains), not just the in-scope subset', () => {
  assert.equal(createsCycle(byId.b, 'b', byId), true, 'self-dependency is a cycle')
  assert.equal(createsCycle(byId.a, 'b', byId), true, 'a <- b is a cycle')
  assert.equal(createsCycle(byId.a, 'c', byId), true, 'c -> b -> a: linking c under a closes a cycle')
  assert.equal(createsCycle(byId.a, 'gone', byId), false, 'an id with no live row cannot close a cycle')
  const deep = {
    x: { taskId: 'x', predecessors: '[]', complete: false },
    y: { taskId: 'y', predecessors: '["z"]', complete: false },
    z: { taskId: 'z', predecessors: '["x"]', complete: false }
  }
  assert.equal(createsCycle(deep.x, 'y', deep), true, 'transitive cross-entry cycle detected')
  assert.equal(createsCycle(deep.x, 'q', deep), false)
})

test('projectHeaderInfo aggregates milestone/deadline/progress for the project header', () => {
  const t = (k, params) => k + ':' + params.done + '/' + params.total
  const today0 = 1700000000000
  const info = projectHeaderInfo({
    cat: { categoryName: 'Demo', categoryColor: '#123456' },
    meta: { deadline: today0 - 1000 },
    list: [{ complete: true }, { complete: false }, { complete: false }, { complete: true }],
    msList: [{ title: 'old', date: today0 - 5000 }, { title: 'next', date: today0 }],
    today0,
    t
  })
  assert.equal(info.name, 'Demo')
  assert.equal(info.color, '#123456')
  assert.equal(info.msTitle, 'next')
  assert.equal(info.msState, 'today')
  assert.equal(info.dlOver, true, 'a past deadline is overdue')
  assert.equal(info.pct, 50)
  assert.match(info.progressLabel, /2\/4/)
  // no next milestone and no category
  const empty = projectHeaderInfo({ cat: null, meta: {}, list: [], msList: [{ title: 'x', date: today0 - 9 }], today0, t })
  assert.equal(empty.name, '')
  assert.equal(empty.color, 'var(--brand)')
  assert.equal(empty.msState, 'none')
  assert.equal(empty.pct, 0)
})

// ==================== settingsMisc.js / buildInfo.js ====================

test('restoreSettingsTab restores the last tab and falls back to general on unknown/absent values', () => {
  globalThis.localStorage.setItem('settingsTab', 'appearance')
  assert.equal(restoreSettingsTab(), 'appearance')
  globalThis.localStorage.setItem('settingsTab', 'hacked-tab')
  assert.equal(restoreSettingsTab(), 'general')
  globalThis.localStorage.removeItem('settingsTab')
  assert.equal(restoreSettingsTab(), 'general')
})

test('customAudioLabel decodes file: names and falls back for local: entries', () => {
  assert.equal(customAudioLabel('file:' + encodeURIComponent('rain heavy.mp3'), 'fb'), 'rain heavy.mp3')
  assert.equal(customAudioLabel('local:picked-noise', 'picked-noise'), 'picked-noise')
  assert.equal(customAudioLabel('https://example.invalid/a.mp3', 'fb'), '')
  assert.equal(customAudioLabel('', 'fb'), '')
})

test('resolveBuildFingerprint degrades to unknown sha/channel outside vite and still composes', () => {
  const fp = resolveBuildFingerprint()
  assert.equal(typeof fp, 'string')
  assert.ok(fp.length > 0)
})

// ==================== editpanel/taskCopy.js ====================

function withClipboard (copied, fn) {
  const nav = globalThis.navigator
  const desc = Object.getOwnPropertyDescriptor(nav, 'clipboard')
  Object.defineProperty(nav, 'clipboard', { value: { writeText: s => { copied.push(s); return Promise.resolve() } }, configurable: true })
  return Promise.resolve(fn()).finally(() => {
    if (desc) Object.defineProperty(nav, 'clipboard', desc)
    else { try { delete nav.clipboard } catch (e) { Object.defineProperty(nav, 'clipboard', { value: undefined, configurable: true }) } }
  })
}

test('copyTaskFull: no taskId is a no-op; a saved task copies the handoff and toasts success', async () => {
  // no-op path
  await copyTaskFull({ e: {} })
  const copied = []
  const toasts = []
  const ctx = {
    e: { taskId: 't1', title: 'Draft title' },
    flushSave: () => Promise.resolve(true),
    saveFailed: false,
    task: { taskId: 't1', taskContent: 'Real title', note: 'hello #tag1' },
    subList: [], imgList: [], fileList: [],
    curCat: { categoryName: 'Work', categoryColor: '#fff' },
    $store: { getters: { 'projectV2/byId': () => null, 'projectV2/forTask': () => null } },
    tomatoEstimateN: 3, tomatoActual: 1, repeatCount: 0,
    $t: k => k,
    $message: { success: m => toasts.push(['ok', m]), error: m => toasts.push(['err', m]) }
  }
  await withClipboard(copied, () => copyTaskFull(ctx))
  assert.equal(copied.length, 1)
  assert.match(copied[0], /Draft title|Real title/)
  assert.deepEqual(toasts, [['ok', 'statsE.TodoItem.copiedMsg']])
})

test('copyTaskFull: a failed save or a vanished task toasts the copy failure instead of copying', async () => {
  const copied = []
  const toasts = []
  const base = () => ({
    e: { taskId: 't1' },
    flushSave: () => Promise.resolve(false),
    saveFailed: true,
    task: { taskId: 't1', taskContent: 'x' },
    subList: [], imgList: [], fileList: [], curCat: null,
    $store: { getters: { 'projectV2/byId': () => null, 'projectV2/forTask': () => null } },
    tomatoEstimateN: 0, tomatoActual: 0, repeatCount: 0,
    $t: k => k,
    $message: { success: m => toasts.push(['ok', m]), error: m => toasts.push(['err', m]) }
  })
  try {
    await withClipboard(copied, () => copyTaskFull(base()))
    assert.deepEqual(toasts, [['err', 'statsE.TodoItem.copyFailMsg']], 'saveFailed=true must not copy a stale snapshot')
    assert.equal(copied.length, 0)
    // task row missing from the store: same failure toast
    const ctx2 = base()
    ctx2.flushSave = () => Promise.resolve(true)
    ctx2.saveFailed = false
    ctx2.task = null
    await withClipboard(copied, () => copyTaskFull(ctx2))
    assert.equal(toasts.length, 2)
    assert.equal(toasts[1][0], 'err')
  } catch (e) {
    assert.fail(e && e.message)
  }
})
