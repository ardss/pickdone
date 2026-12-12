/*
 * Unit tests for renderer/js/store/helpers/categoryProjectMeta.js - the project-category meta
 * backup/restore domain: the read -> backup-write -> clear roundtrip on soft delete (a failed
 * backup write keeps the live keys), the durable cross-window pending marker, the milestone merge
 * (live entries win per id, backup-only entries are re-added, date-sorted) and the recover path
 * with the docs surface. window.todoAPI.dbCall is a stub over an in-memory meta map.
 * Run: node --test tests/unit/store/category-project-meta.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'

const MOD = '../../../renderer/js/store/helpers/categoryProjectMeta.js'
let instanceSeq = 0
const fresh = () => import(MOD + '?cpm-case-' + (++instanceSeq))
const tick = (ms = 25) => new Promise(r => setTimeout(r, ms))

/** A meta-map-backed todoAPI.dbCall stub (getMeta / setMeta / deleteMeta). */
function makeDb (initial = {}) {
  const meta = new Map(Object.entries(initial))
  const ops = []
  const warn = []
  const origWarn = console.warn
  const origError = console.error
  console.warn = (...a) => warn.push(a.join(' '))
  console.error = (...a) => warn.push('ERR ' + a.join(' '))
  globalThis.window.todoAPI = {
    dbCall: async (op, params) => {
      ops.push([op, params])
      if (op === 'getMeta') return meta.has(params) ? meta.get(params) : null
      if (op === 'setMeta') { meta.set(params[0], params[1]); return {} }
      if (op === 'deleteMeta') { meta.delete(params); return {} }
      throw new Error('unexpected op ' + op)
    }
  }
  const restore = () => { console.warn = origWarn; console.error = origError; delete globalThis.window.todoAPI }
  return { meta, ops, warn, restore }
}

const ID = 9101
const keys = ['projectCategoryFlag:' + ID, 'projectStatus:' + ID, 'projectDeadline:' + ID, 'projectMilestones:' + ID, 'projectDocs:' + ID]

async function withDb (initial, fn) {
  const db = makeDb(initial)
  const m = await fresh()
  try { await fn(m, db) } finally { db.restore() }
}

test('backupThenClearProjectMeta copies all five surfaces into one backup blob, then clears the live keys', async () => {
  await withDb({
    'projectCategoryFlag:9101': '1',
    'projectStatus:9101': 'paused',
    'projectDeadline:9101': '1730000000000',
    'projectMilestones:9101': JSON.stringify([{ id: 'm1', date: 100 }]),
    'projectDocs:9101': '# docs'
  }, async (m, db) => {
    m.markPendingMetaBak(ID) // softDelete writes the marker BEFORE the roundtrip
    assert.equal(db.meta.get('catProjectMetaBak.pending.9101'), '1')
    await m.backupThenClearProjectMeta(ID)
    const bak = JSON.parse(db.meta.get('catProjectMetaBak.9101'))
    assert.deepEqual(bak, { flag: true, status: 'paused', deadline: '1730000000000', milestones: JSON.stringify([{ id: 'm1', date: 100 }]), docs: '# docs' })
    for (const k of keys) assert.equal(db.meta.has(k), false, 'live key cleared: ' + k)
    assert.equal(db.meta.has('catProjectMetaBak.pending.9101'), false, 'the marker clears only after the live keys are gone')
    assert.equal(db.meta.has('catProjectMetaBak.9101'), true, 'the backup itself survives')
  })
})

test('a failed backup write keeps the live keys and releases the waiting recover (degradation, not destruction)', async () => {
  await withDb({ 'projectCategoryFlag:9101': '1' }, async (m, db) => {
    const api = globalThis.window.todoAPI
    const realDbCall = api.dbCall
    api.dbCall = async (op, p) => {
      if (op === 'setMeta' && p[0] === 'catProjectMetaBak.9101') throw new Error('meta write failed')
      return realDbCall(op, p)
    }
    await m.backupThenClearProjectMeta(ID)
    assert.equal(db.meta.get('projectCategoryFlag:9101'), '1', 'the live keys stay authoritative')
    assert.equal(db.meta.has('catProjectMetaBak.9101'), false)
    assert.equal(db.meta.has('catProjectMetaBak.pending.9101'), false, 'a waiting recover must not wait on a failed roundtrip')
    assert.ok(db.warn.some(w => w.includes('backup write failed')))
  })
})

test('a project category with no meta at all still clears (and never writes an empty backup blob)', async () => {
  await withDb({}, async (m, db) => {
    await m.backupThenClearProjectMeta(ID)
    assert.equal(db.meta.has('catProjectMetaBak.9101'), false)
    assert.equal(db.meta.has('catProjectMetaBak.pending.9101'), false)
  })
})

test('restoreProjectMetaBackup restores the surfaces, deletes the backup, and merges milestones with newer live rows', async () => {
  const liveMilestones = JSON.stringify([{ id: 'm1', date: 300, title: 'newer CLI add' }])
  await withDb({
    'catProjectMetaBak.9101': JSON.stringify({ flag: true, status: 'done', deadline: '42', milestones: JSON.stringify([{ id: 'm1', date: 100 }, { id: 'm2', date: 200 }]), docs: 'docs text' }),
    'projectMilestones:9101': liveMilestones
  }, async (m, db) => {
    const res = await m.restoreProjectMetaBackup(ID)
    assert.equal(res, true, 'a backup existed and was restored')
    assert.equal(db.meta.get('projectCategoryFlag:9101'), '1')
    assert.equal(db.meta.get('projectStatus:9101'), 'done')
    assert.equal(db.meta.get('projectDeadline:9101'), '42')
    const merged = JSON.parse(db.meta.get('projectMilestones:9101'))
    assert.deepEqual(merged.map(x => x.id), ['m2', 'm1'], 'date-sorted: backup-only m2 (200) first, live m1 (300) wins over the backup copy')
    assert.equal(merged[1].title, 'newer CLI add', 'the live entry content wins per id')
    assert.equal(db.meta.get('projectDocs:9101'), 'docs text', 'documents restore verbatim')
    assert.equal(db.meta.has('catProjectMetaBak.9101'), false, 'the backup is deleted after restore')
  })
})

test('restoreProjectMetaBackup: no backup or corrupt backup -> false; a flagless backup restores but resolves false', async () => {
  await withDb({}, async (m, db) => {
    assert.equal(await m.restoreProjectMetaBackup(ID), false)
    db.meta.set('catProjectMetaBak.9101', '{corrupt')
    assert.equal(await m.restoreProjectMetaBackup(ID), false)
    db.meta.set('catProjectMetaBak.9101', JSON.stringify({ status: 'paused' }))
    const res = await m.restoreProjectMetaBackup(ID)
    assert.equal(res, false, 'resolve value mirrors the flag field')
    assert.equal(db.meta.get('projectStatus:9101'), 'paused', 'the status still restored')
    assert.equal(db.meta.has('catProjectMetaBak.9101'), false)
  })
})

test('mergeMilestoneBlobs: malformed sides fall back to the healthy raw, non-arrays to the non-empty raw', async () => {
  const m = await fresh()
  const bak = JSON.stringify([{ id: 'b1', date: 5 }])
  const live = JSON.stringify([{ id: 'l1', date: 9 }])
  assert.equal(m.mergeMilestoneBlobs(live, bak), JSON.stringify([{ id: 'b1', date: 5 }, { id: 'l1', date: 9 }].sort((a, b) => a.date - b.date)))
  assert.equal(m.mergeMilestoneBlobs('[]', bak), bak, 'an empty live list restores the backup wholesale')
  assert.equal(m.mergeMilestoneBlobs('', bak), bak)
  assert.equal(m.mergeMilestoneBlobs('not json', bak), bak, 'corrupt live -> backup raw verbatim')
  assert.equal(m.mergeMilestoneBlobs(live, 'not json'), live, 'corrupt backup -> live raw verbatim')
  assert.equal(m.mergeMilestoneBlobs(JSON.stringify({ x: 1 }), bak), bak, 'a non-array live value carries no entries -> the backup raw wins')
  assert.equal(m.mergeMilestoneBlobs('null', bak), bak)
})

test('waitOutPendingMetaBak returns immediately when no marker exists and waits it out when another window is mid-roundtrip', async () => {
  await withDb({}, async (m, db) => {
    const t0 = Date.now()
    await m.waitOutPendingMetaBak(ID)
    assert.ok(Date.now() - t0 < 200, 'no marker -> no wait')
    db.meta.set('catProjectMetaBak.pending.9101', '1')
    const t1 = Date.now()
    setTimeout(() => db.meta.delete('catProjectMetaBak.pending.9101'), 150) // window B finishes the roundtrip
    await m.waitOutPendingMetaBak(ID)
    const waited = Date.now() - t1
    assert.ok(waited >= 140, 'the marker held recover until it was cleared')
    assert.ok(waited < 2000, 'the wait ended when the marker cleared (bounded, not the full 3s)')
  })
})

test('markPendingMetaBak / clearPendingMetaBak write and clear the durable marker; failures surface loudly', async () => {
  await withDb({}, async (m, db) => {
    m.markPendingMetaBak(ID)
    await tick()
    assert.equal(db.meta.get('catProjectMetaBak.pending.' + ID), '1')
    m.clearPendingMetaBak(ID)
    await tick()
    assert.equal(db.meta.has('catProjectMetaBak.pending.' + ID), false)
    // A failing marker write surfaces an error instead of vanishing.
    const api = globalThis.window.todoAPI
    api.dbCall = async () => { throw new Error('ipc down') }
    m.markPendingMetaBak(ID)
    await tick()
    assert.ok(db.warn.some(w => w.includes('MARKER write failed')), 'the cross-window race risk is surfaced')
  })
})
