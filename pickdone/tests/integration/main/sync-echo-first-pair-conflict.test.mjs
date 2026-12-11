/**
 * Pins how a first-pair echo is treated on the originating device (src/main/sync-apply.js).
 * After pairing, a fresh peer pulls the ops, applies them (each applied write is re-captured into its
 * oplog) and pushes the origin's own rows back. On the origin the echo ties with the identical local
 * row on updatedAt and the tiebreak goes to seq, so the echo always wins the tie. Whether that is
 * harmless depends entirely on the echo being byte-identical to the local row:
 * - an identical echo is the designed no-op (no conflict, no write);
 * - any round-trip instability (todoToRow recomputing scheduledDay from todoTime in the writing
 *   device's timezone instead of honoring the payload's carried dayStart) content-differs forever and
 *   bins the origin's OWN task into the recycle bin as a conflict copy.
 * So todoToRow honors the carried dayStart and never re-derives it in the writer timezone.
 * Isolation: real DB in fresh temp dirs (TODO_DB_DIR / TODO_USER_DATA_DIR); never the real %APPDATA%.
 * Run: node --test test/sync-echo-first-pair-conflict.test.js
 */
import { test } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const assert = require('node:assert/strict')
const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs')

process.env.TODO_DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-pair-'))
process.env.TODO_USER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-pair-ud-'))

const db = require('../../../src/main/db.js')
const apply = require('../../../src/main/sync-apply.js')
db.init(fs.mkdtempSync(path.join(os.tmpdir(), 'echo-pair-db-')))

const T0 = 1767000000000 // fixed stamp: nobody is "newer", everything below ties on time

function freshState () {
  return {
    db,
    deviceId: 'device-a-uuid',
    applied: null,
    pendingWrites: { todos: [], settings: [], tomatoes: [], categories: [], plans: [], filters: [] }
  }
}

/** Seed machine A's own task exactly like the app does (todoToRow derives scheduledDay locally). */
function seedLocalTodo (taskId) {
  db.call('upsert', {
    taskId, userId: 840001, taskContent: 'A real task', createTime: T0, updateTime: T0,
    todoTime: T0 + 2 * 3600 * 1000 // scheduled 02:00 local — a UTC writer recomputes the previous day
  })
  return db.call('getAll', { deleted: null }).find(t => t.taskId === taskId)
}

/** Build the inbound row exactly as the transport boundary hands it to applyRowSafe:
 *  hydrated on B from B's stored copy (hydrateRow shape) + the sender deviceId stamp. */
function echoRow (localAppRow, dataOverrides) {
  return {
    seq: 4242, // B's oplog seq for its re-captured write — the ONLY tiebreak the echo needs
    entity: 'todo',
    id: localAppRow.taskId,
    ts: T0,
    updatedAt: localAppRow.updateTime,
    deleted: false,
    deletedAt: 0,
    deviceId: 'device-b-uuid',
    data: { ...localAppRow, userId: 840001, ...(dataOverrides || {}) }
  }
}

const conflictCopies = () => (db.call('getAll', { deleted: null }) || [])
  .filter(t => String(t.taskId || '').includes('-conflict-'))

test('echo with byte-identical content is the designed no-op (no conflict, no write)', () => {
  const t = seedLocalTodo('tid_echo_clean')
  const before = conflictCopies().length
  const r = apply.applyRowSafe(freshState(), echoRow(t))
  assert.equal(r, false, 'identical echo is refused as a no-op')
  assert.equal(conflictCopies().length, before, 'no recycle-bin copy minted')
})

test('echo whose scheduledDay was recomputed in the peer timezone bins A\'s own task', () => {
  const t = seedLocalTodo('tid_echo_tz')
  // B applied A's row via todoToRow, which IGNORED the carried dayStart and recomputed
  // scheduledDay from todoTime in B's local timezone (e.g. UTC vs UTC+8 -> previous day).
  const peerDay = t.dayStart - 24 * 3600 * 1000
  const before = conflictCopies().length
  const r = apply.applyRowSafe(freshState(), echoRow(t, { dayStart: peerDay }))
  // What the incident shows: true + a recycle-bin copy of A's OWN row.
  assert.equal(r, false, 'THE BUG: a same-stamp echo must never replace the local row (failed pre-fix: returned true)')
  assert.equal(conflictCopies().length, before, 'THE BUG: no conflict copy for a row that is not provably newer')
  const live = db.call('getAll', { deleted: null }).find(x => x.taskId === 'tid_echo_tz')
  assert.equal(live.delete, false, 'A\'s live row survives')
  assert.equal(live.dayStart, t.dayStart, 'A\'s own dayStart survives')
})

test('todoToRow honors the carried dayStart instead of re-deriving it in the writer tz', () => {
  const { todoToRow, rowToTodo } = require('../../../src/main/db-rows.js')
  const todoTime = T0 + 2 * 3600 * 1000
  // The origin computed a scheduled day that THIS device's tz would never derive (peer tz wrote it).
  const originDay = +new Date(T0).setUTCHours(0, 0, 0, 0) + 86400000
  const appShape = rowToTodo(todoToRow({ taskId: 'x', taskContent: 'x', createTime: T0, updateTime: T0, todoTime, dayStart: originDay }))
  assert.equal(todoToRow(appShape).scheduledDay, originDay, 'B\'s write of A\'s row preserves A\'s scheduledDay (echo stays content-identical)')
  // Callers that omit dayStart still get the derived value (renderer/CLI back-compat).
  const noDay = { taskId: 'y', taskContent: 'y', createTime: T0, updateTime: T0, todoTime }
  assert.ok(todoToRow(noDay).scheduledDay > 0, 'derived fallback intact')
})
