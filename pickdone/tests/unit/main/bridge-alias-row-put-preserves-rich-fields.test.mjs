/** Regression: the cross-platform bridge put path feeds canonical rows (t.id set, t.taskId
 *  absent) through todoToRow's canonical-aliasing branch. That branch used to map only a subset
 *  of columns, so a whole-row put from a mobile peer silently dropped subtasks, the packed
 *  reminders column, priority, sort, focus minutes, recurrence group, status, images and
 *  attachments — the upsert then wrote defaults into those columns and fanned the wipe out via
 *  the oplog. The alias branch must carry the full persisted column set through, mirroring the
 *  W80-F3 handoff precedent.
 *
 *  Run: node --test tests/unit/main/bridge-alias-row-put-preserves-rich-fields.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const { todoToRow } = require_('../../../src/main/db-rows.js')

// A canonical STORAGE-shape row as it arrives from taskFromDto (dto.mjs) over the bridge:
// id/content keys, plus the rich persisted columns the mobile client pushed.
function canonicalRow (extra = {}) {
  return {
    id: 'task-bridge-1',
    userId: null,
    content: 'bridge task',
    description: 'desc',
    complete: 0,
    completedAt: 0,
    scheduledAt: 1700000000000,
    scheduledDay: 1700000000000,
    remindAt: 1700000000000 - 600000,
    deadlineTs: 1790000000000,
    createdAt: 1699000000000,
    updatedAt: 1700000000000,
    syncTime: 1700000000000,
    deleted: 0,
    deletedAt: 0,
    categoryId: 3,
    version: 7,
    syncAuthor: 'device-a',
    priority: 2,
    sort: 42,
    status: 'update',
    focusMinutes: 25,
    difficulty: 1,
    important: 1,
    urgent: 0,
    recurGroupId: 'recur-9',
    subtasks: JSON.stringify([{ id: 's1', text: 'sub' }]),
    predecessors: JSON.stringify(['task-0']),
    imageUrls: JSON.stringify(['img.png']),
    fileAttach: JSON.stringify(['a.pdf']),
    reminders: JSON.stringify({ o: [-30], x: [1700000000000 - 900000] }),
    tz: 'Asia/Shanghai',
    ...extra
  }
}

test('bridge alias put: rich persisted columns survive todoToRow (no silent defaulting)', () => {
  const row = todoToRow(canonicalRow())
  assert.equal(row.subtasks, JSON.stringify([{ id: 's1', text: 'sub' }]), 'subtasks kept')
  assert.equal(row.predecessors, JSON.stringify(['task-0']), 'predecessors kept')
  assert.equal(row.reminders, JSON.stringify({ o: [-30], x: [1700000000000 - 900000] }), 'packed reminders kept verbatim')
  assert.equal(row.priority, 2, 'priority kept')
  assert.equal(row.sort, 42, 'sort kept')
  assert.equal(row.status, 'update', 'status kept')
  assert.equal(row.focusMinutes, 25, 'focus minutes (estimate) kept')
  assert.equal(row.difficulty, 1, 'difficulty kept')
  assert.equal(row.important, 1, 'important kept')
  assert.equal(row.urgent, 0, 'urgent kept')
  assert.equal(row.recurGroupId, 'recur-9', 'recurrence group kept')
  assert.equal(row.imageUrls, JSON.stringify(['img.png']), 'image urls kept')
  assert.equal(row.fileAttach, JSON.stringify(['a.pdf']), 'file attachments kept')
  assert.equal(row.tz, 'Asia/Shanghai', 'origin timezone kept')
  assert.equal(row.syncTime, 1700000000000, 'syncTime kept')
})

test('bridge alias put: canonical scalar columns still map (no regression to the pre-alias shape)', () => {
  const row = todoToRow(canonicalRow())
  assert.equal(row.id, 'task-bridge-1')
  assert.equal(row.content, 'bridge task')
  assert.equal(row.description, 'desc')
  assert.equal(row.scheduledAt, 1700000000000)
  assert.equal(row.remindAt, 1700000000000 - 600000)
  assert.equal(row.categoryId, 3)
  assert.equal(row.version, 7)
  assert.equal(row.syncAuthor, 'device-a')
  assert.equal(row.deadlineTs, 1790000000000)
})

test('bridge alias put: tombstone + handoff passthrough stays intact alongside the rich columns', () => {
  const row = todoToRow(canonicalRow({ deleted: 1, deletedAt: 1700000099999, handoffTo: 'dev-b', handoffAckedAt: 555 }))
  assert.equal(row.deleted, 1)
  assert.equal(row.deletedAt, 1700000099999)
  assert.equal(row.updatedAt, 1700000000000, 'canonical updatedAt (the winner stamp) is preserved on a tombstone row')
  assert.equal(row.handoffTo, 'dev-b')
  assert.equal(row.handoffAckedAt, 555)
})
