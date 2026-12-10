import { test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

// Regression (found live 2026-12-03): a Web/Mobile peer pushed a brand-new task and the desktop
// answered 500 handler_error for every retry. The bridge decodes the DTO to the canonical storage
// shape {id, ...} and hands it to db `upsert`, whose ghost-row guard only looked at `taskId` —
// although todoToRow itself accepts the canonical alias. Pull worked; push never did. This test
// drives the REAL database through the REAL desktop repo, the way http-bridge does.

process.env.TODO_DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-db-bridge-push-'))
const require = createRequire(import.meta.url)
const db = require('../../../src/main/db')
db.init(process.env.TODO_DB_DIR)

const { createDesktopRepo } = await import('../../../src/main/cross-platform/desktop-repo.js')
const { applyInboundBatch } = await import('../../../shared/cross-platform/dto-service.mjs')
const { taskFromDto, habitFromDto, habitToDto } = await import('../../../shared/cross-platform/dto.mjs')

const repo = createDesktopRepo((op, p) => db.call(op, p))

// Exactly the DTO the Web app's sync-engine produces for a task added on 2026-12-03.
const webDto = () => ({
  description: '', categoryId: 0, complete: 0, completedAt: 0, scheduledAt: 0,
  scheduledDay: Date.UTC(2026, 11, 2, 16, 0, 0), // 20261203 in UTC+8
  remindAt: null, deadlineTs: 0, createdAt: 1796304530737, updatedAt: 1796304530737,
  deleted: 0, deletedAt: 0, syncAuthor: null, version: 0, sort: 1796304530737, estimate: 0,
  taskId: 'cc44dab4-ea67-4e28-8b90-a1f5fa50e53b', title: 'WEB-PUSH-TEST', dtoVersion: 1
})

test('bridge push of a NEW task lands in the real desktop DB (canonical {id} row through upsert)', () => {
  const outcomes = applyInboundBatch(repo, 'todos', [taskFromDto(webDto())])
  assert.equal(outcomes[0].verdict, 'applied')
  const stored = db.call('getById', 'cc44dab4-ea67-4e28-8b90-a1f5fa50e53b')
  assert.equal(stored.taskContent, 'WEB-PUSH-TEST')
  assert.equal(stored.dayStart, Date.UTC(2026, 11, 2, 16, 0, 0), 'scheduled day preserved')
  assert.equal(repo.get('todos', 'cc44dab4-ea67-4e28-8b90-a1f5fa50e53b').content, 'WEB-PUSH-TEST')
})

test('re-pushing the same row is an idempotent skip; a newer edit from the peer applies', () => {
  applyInboundBatch(repo, 'todos', [taskFromDto(webDto())])
  assert.equal(applyInboundBatch(repo, 'todos', [taskFromDto(webDto())])[0].verdict, 'idempotent_skip')
  const edited = { ...webDto(), title: 'WEB-PUSH-TEST (edited)', updatedAt: 1796304530737 + 5000 }
  assert.equal(applyInboundBatch(repo, 'todos', [taskFromDto(edited)])[0].verdict, 'applied')
  assert.equal(db.call('getById', edited.taskId).taskContent, 'WEB-PUSH-TEST (edited)')
})

test('a peer tombstone deletes the task on the desktop', () => {
  const gone = { ...webDto(), deleted: 1, deletedAt: 1796304600000, updatedAt: 1796304600000 }
  assert.equal(applyInboundBatch(repo, 'todos', [taskFromDto(gone)])[0].verdict, 'conflict_tombstone_wins')
  assert.equal(repo.get('todos', gone.taskId).deleted, 1)
})

test('the ghost-row guard still refuses rows with neither taskId nor id', () => {
  assert.throws(() => db.call('upsert', { taskContent: 'no id at all' }), /taskId is required/)
  assert.throws(() => db.call('upsert', { taskId: '', taskContent: 'empty id' }), /taskId is required/)
})

// ---- Real-DB habits bridge tests (backed by meta 'db.habitsState' blob) ----

test('bridge push of a NEW habit persists into db.habitsState meta blob preserving existing moments', () => {
  // Seed an existing desktop blob with a moment to verify moments are never lost
  const seedBlob = {
    schemaV: 1,
    habits: [],
    moments: [{ id: 'm-1', name: 'Launch Day', date: '2026-12-31', kind: 'countdown' }],
    savedAt: 1000,
    deleted: [],
    deletedMoments: []
  }
  db.call('setMeta', ['db.habitsState', JSON.stringify(seedBlob)])

  const dto = {
    id: 'hab-real-1',
    name: 'Drink Water',
    color: '#0f9d8f',
    createdAt: 1796304530000,
    frequency: { type: 'daily' },
    records: { '2026-12-04': true },
    recordsAt: { '2026-12-04': 1796304531000 },
    uncheckedAt: {},
    deleted: 0,
    deletedAt: 0,
    updatedAt: 1796304531000,
    dtoVersion: 1
  }
  const outcomes = applyInboundBatch(repo, 'habits', [habitFromDto(dto)])
  assert.equal(outcomes[0].verdict, 'applied')

  const rawBlob = JSON.parse(db.call('getMeta', 'db.habitsState'))
  assert.equal(rawBlob.schemaV, 1)
  assert.equal(rawBlob.moments.length, 1)
  assert.equal(rawBlob.moments[0].id, 'm-1', 'existing moments in blob preserved verbatim')
  assert.ok(rawBlob.savedAt > seedBlob.savedAt, 'blob savedAt advanced monotonically')
  const stored = rawBlob.habits.find(h => h.id === 'hab-real-1')
  assert.ok(stored)
  assert.equal(stored.name, 'Drink Water')
  assert.deepEqual(stored.records, { '2026-12-04': true })
  assert.equal(stored.deleted, undefined, 'live habit in blob stays in legacy desktop shape (no deleted key)')

  // Pull side returns canonical DTO
  const pulled = repo.allRows('habits').map(habitToDto).find(h => h.id === 'hab-real-1')
  assert.equal(pulled.name, 'Drink Water')
  assert.deepEqual(pulled.records, { '2026-12-04': true })
  assert.equal(pulled.deleted, 0)
})

test('habits push: exact replay is idempotent_skip; concurrent check-ins from two devices union-merge without loss', () => {
  const baseDto = {
    id: 'hab-real-2',
    name: 'Exercise',
    color: '#7ac74f',
    createdAt: 1796304500000,
    frequency: { type: 'daily' },
    records: { '2026-12-03': true },
    recordsAt: { '2026-12-03': 1796304510000 },
    uncheckedAt: {},
    deleted: 0,
    deletedAt: 0,
    updatedAt: 1796304510000,
    dtoVersion: 1
  }
  assert.equal(applyInboundBatch(repo, 'habits', [habitFromDto(baseDto)])[0].verdict, 'applied')
  // Exact replay
  assert.equal(applyInboundBatch(repo, 'habits', [habitFromDto(baseDto)])[0].verdict, 'idempotent_skip')

  // Device B checks in 2026-12-04 WITHOUT having seen 2026-12-03 yet
  const deviceB = {
    ...baseDto,
    records: { '2026-12-04': true },
    recordsAt: { '2026-12-04': 1796304520000 },
    updatedAt: 1796304520000
  }
  assert.equal(applyInboundBatch(repo, 'habits', [habitFromDto(deviceB)])[0].verdict, 'applied')

  const merged = repo.get('habits', 'hab-real-2')
  assert.deepEqual(merged.records, { '2026-12-03': true, '2026-12-04': true }, 'both devices check-ins preserved by union merge')

  // Device C with an OLDER updatedAt checks in 2026-12-02 — still folds into records without overwriting newer name
  const deviceC = {
    ...baseDto,
    name: 'Stale Name',
    records: { '2026-12-02': true },
    recordsAt: { '2026-12-02': 1796304505000 },
    updatedAt: 1796304505000
  }
  assert.equal(applyInboundBatch(repo, 'habits', [habitFromDto(deviceC)])[0].verdict, 'applied')
  const afterC = repo.get('habits', 'hab-real-2')
  assert.equal(afterC.name, 'Exercise', 'newer desktop name kept')
  assert.deepEqual(afterC.records, { '2026-12-02': true, '2026-12-03': true, '2026-12-04': true })
})

test('habits push: peer tombstone deletes habit from blob.habits and records blob.deleted entry', () => {
  const delDto = {
    id: 'hab-real-2',
    deleted: 1,
    deletedAt: 1796304600000,
    updatedAt: 1796304600000,
    dtoVersion: 1
  }
  const outcomes = applyInboundBatch(repo, 'habits', [habitFromDto(delDto)])
  assert.equal(outcomes[0].verdict, 'conflict_tombstone_wins')

  const rawBlob = JSON.parse(db.call('getMeta', 'db.habitsState'))
  assert.equal(rawBlob.habits.some(h => h.id === 'hab-real-2'), false, 'deleted habit removed from blob.habits')
  const tomb = rawBlob.deleted.find(t => t.id === 'hab-real-2')
  assert.ok(tomb, 'tombstone entry added to blob.deleted')
  assert.equal(tomb.deletedAt, 1796304600000)

  // Pull side still emits the tombstone so other peers delete it too
  const pulledTomb = repo.allRows('habits').find(h => h.id === 'hab-real-2')
  assert.equal(pulledTomb.deleted, 1)
  assert.equal(pulledTomb.deletedAt, 1796304600000)
})

test('desktop renderer habits store applyExternalPatch consumes the pushed db.habitsState blob without restart', async () => {
  const { default: habitsStore } = await import('../../../renderer/js/store/habits.js')
  const rawBlob = JSON.parse(db.call('getMeta', 'db.habitsState'))
  const state = {
    habits: [{ id: 'hab-real-2', name: 'Exercise', records: { '2026-12-03': true }, recordsAt: {}, uncheckedAt: {} }],
    moments: [],
    savedAt: 100,
    deleted: [],
    deletedMoments: []
  }
  habitsStore.mutations.applyExternalPatch(state, {
    fields: {
      habits: rawBlob.habits,
      moments: rawBlob.moments,
      deleted: rawBlob.deleted,
      deletedMoments: rawBlob.deletedMoments
    },
    savedAt: rawBlob.savedAt
  })
  assert.equal(state.habits.some(h => h.id === 'hab-real-1'), true, 'pushed habit appears live in desktop store')
  assert.equal(state.habits.some(h => h.id === 'hab-real-2'), false, 'tombstoned habit removed live in desktop store')
  assert.equal(state.moments.length, 1, 'existing moments kept intact')
  assert.equal(state.savedAt, rawBlob.savedAt)
})
