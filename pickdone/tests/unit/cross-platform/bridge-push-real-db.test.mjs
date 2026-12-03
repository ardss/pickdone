import test from 'node:test'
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
const { taskFromDto } = await import('../../../shared/cross-platform/dto.mjs')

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
