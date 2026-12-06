import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyInboundRow, applyInboundBatch, VERDICTS, ENTITIES } from '../../../shared/cross-platform/dto-service.mjs'
import { taskFromDto } from '../../../shared/cross-platform/dto.mjs'

/** Minimal in-memory repo shaped exactly like the db abstraction door (entity, op, row). */
function memRepo (seed = {}) {
  const tables = { todos: new Map(), categories: new Map(), work_episodes: new Map(), source_refs: new Map(), task_source_links: new Map(), habits: new Map(), ...seed }
  return {
    tables,
    get (entity, id) { return tables[entity].get(String(id)) || null },
    put (entity, row) { tables[entity].set(String(row.id), row) }
  }
}

test('entity allowlist is exactly the authoritative desktop tables (no second model)', () => {
  assert.deepEqual([...ENTITIES].sort(), ['categories', 'habits', 'source_refs', 'task_source_links', 'todos', 'work_episodes'])
})

test('apply a task DTO row end-to-end: DTO in, canonical row persisted', () => {
  const repo = memRepo()
  const row = taskFromDto({ taskId: 't-1', title: 'Ship it', updatedAt: 500, deleted: 0, deletedAt: 0 })
  const r = applyInboundRow(repo, 'todos', row)
  assert.equal(r.verdict, VERDICTS.APPLIED)
  const stored = repo.get('todos', 't-1')
  assert.equal(stored.content, 'Ship it')
  assert.equal(stored.updatedAt, 500, 'inbound stamp is preserved, not fabricated')
})

test('duplicate message: applying the exact same row twice is an idempotent skip', () => {
  const repo = memRepo()
  const row = { id: 't-2', content: 'X', deleted: 0, deletedAt: 0, updatedAt: 100 }
  assert.equal(applyInboundRow(repo, 'todos', row).verdict, VERDICTS.APPLIED)
  assert.equal(applyInboundRow(repo, 'todos', row).verdict, VERDICTS.IDEMPOTENT_SKIP)
  assert.equal(repo.get('todos', 't-2').content, 'X', 'row not mutated by the replay')
})

test('stale inbound never regresses a newer local row', () => {
  const repo = memRepo()
  repo.put('todos', { id: 't-3', content: 'newer local', deleted: 0, deletedAt: 0, updatedAt: 900 })
  const r = applyInboundRow(repo, 'todos', { id: 't-3', content: 'older remote', deleted: 0, deletedAt: 0, updatedAt: 100 })
  assert.equal(r.verdict, VERDICTS.STALE_SKIP)
  assert.equal(repo.get('todos', 't-3').content, 'newer local')
})

test('tombstone-vs-edit: newer inbound delete wins AND the conflict is surfaced, never silent', () => {
  const repo = memRepo()
  repo.put('todos', { id: 't-4', content: 'edited locally', deleted: 0, deletedAt: 0, updatedAt: 100 })
  const r = applyInboundRow(repo, 'todos', { id: 't-4', deleted: 1, deletedAt: 200, updatedAt: 200 })
  assert.equal(r.verdict, VERDICTS.CONFLICT_TOMBSTONE_WINS)
  assert.equal(r.conflict.winner, 'delete')
  assert.equal(r.conflict.entity, 'todos')
  const stored = repo.get('todos', 't-4')
  assert.equal(stored.deleted, 1, 'newer tombstone is applied')
  assert.equal(stored.deletedAt, 200)
})

test('edit-vs-tombstone: newer inbound edit revives over an older local tombstone, conflict surfaced', () => {
  const repo = memRepo()
  repo.put('todos', { id: 't-5', content: 'old', deleted: 1, deletedAt: 100, updatedAt: 100 })
  const r = applyInboundRow(repo, 'todos', { id: 't-5', content: 'edited remotely', deleted: 0, deletedAt: 0, updatedAt: 300 })
  assert.equal(r.verdict, VERDICTS.CONFLICT_EDIT_WINS)
  assert.equal(r.conflict.winner, 'edit')
  const stored = repo.get('todos', 't-5')
  assert.equal(stored.deleted, 0)
  assert.equal(stored.content, 'edited remotely')
})

test('UNKNOWN fields on the row ride into the persisted row untouched', () => {
  const repo = memRepo()
  const r = applyInboundRow(repo, 'todos', { id: 't-6', content: 'k', deleted: 0, deletedAt: 0, updatedAt: 1, clientPrivate: { a: 1 } })
  assert.equal(r.verdict, VERDICTS.APPLIED)
  assert.deepEqual(repo.get('todos', 't-6').clientPrivate, { a: 1 })
})

test('unknown entity and identity-less rows are rejected (fail closed)', () => {
  const repo = memRepo()
  assert.equal(applyInboundRow(repo, 'projects', { id: 1 }).verdict, VERDICTS.REJECTED)
  assert.equal(applyInboundRow(repo, 'todos', { content: 'no id' }).verdict, VERDICTS.REJECTED)
  assert.throws(() => applyInboundRow(null, 'todos', { id: 1 }), TypeError)
})

test('batch apply is per-row independent: a poison row does not block good rows', () => {
  const repo = memRepo()
  const outcomes = applyInboundBatch(repo, 'todos', [
    { id: 'b-1', content: 'ok1', deleted: 0, deletedAt: 0, updatedAt: 1 },
    null,
    { id: 'b-2', content: 'ok2', deleted: 0, deletedAt: 0, updatedAt: 2 }
  ])
  assert.deepEqual(outcomes.map(o => o.verdict), [VERDICTS.APPLIED, VERDICTS.REJECTED, VERDICTS.APPLIED])
  assert.equal(repo.get('todos', 'b-1').content, 'ok1')
  assert.equal(repo.get('todos', 'b-2').content, 'ok2')
})

test('tombstone dedupe: an already-tombstoned row replayed identically is idempotent, not a conflict', () => {
  const repo = memRepo()
  const tomb = { id: 't-7', deleted: 1, deletedAt: 50, updatedAt: 50 }
  assert.equal(applyInboundRow(repo, 'todos', tomb).verdict, VERDICTS.APPLIED)
  assert.equal(applyInboundRow(repo, 'todos', { ...tomb }).verdict, VERDICTS.IDEMPOTENT_SKIP)
})

test('project (category) rows apply through the same single door', () => {
  const repo = memRepo()
  const r = applyInboundRow(repo, 'categories', { id: 7, name: 'Work', deleted: 0, deletedAt: 0, updatedAt: 9 })
  assert.equal(r.verdict, VERDICTS.APPLIED)
  assert.equal(repo.get('categories', 7).name, 'Work')
})

test('habits: concurrent check-ins union-merge across devices even when inbound updatedAt is older', () => {
  const repo = memRepo()
  repo.put('habits', {
    id: 'h-1',
    name: 'Morning Run',
    records: { '2026-12-03': true },
    recordsAt: { '2026-12-03': 5000 },
    uncheckedAt: {},
    deleted: 0,
    deletedAt: 0,
    updatedAt: 5000
  })
  // Peer has older updatedAt (4000) and a different day check-in (2026-12-04) plus older name
  const r1 = applyInboundRow(repo, 'habits', {
    id: 'h-1',
    name: 'Old Name',
    records: { '2026-12-04': true },
    recordsAt: { '2026-12-04': 4000 },
    uncheckedAt: {},
    deleted: 0,
    deletedAt: 0,
    updatedAt: 4000
  })
  assert.equal(r1.verdict, VERDICTS.APPLIED)
  const stored = repo.get('habits', 'h-1')
  assert.equal(stored.name, 'Morning Run', 'newer local config wins')
  assert.deepEqual(stored.records, { '2026-12-03': true, '2026-12-04': true }, 'both check-ins preserved')

  // Exact replay with older stamp now has no new check-in facts -> stale_skip
  const r2 = applyInboundRow(repo, 'habits', {
    id: 'h-1',
    name: 'Old Name',
    records: { '2026-12-04': true },
    recordsAt: { '2026-12-04': 4000 },
    uncheckedAt: {},
    deleted: 0,
    deletedAt: 0,
    updatedAt: 4000
  })
  assert.equal(r2.verdict, VERDICTS.STALE_SKIP)
})

test('habits: uncheck tombstone suppresses older check-in, newer re-check revives it, delete surfaces conflict', () => {
  const repo = memRepo()
  repo.put('habits', {
    id: 'h-2',
    name: 'Read',
    records: { '2026-12-04': true },
    recordsAt: { '2026-12-04': 3000 },
    uncheckedAt: {},
    deleted: 0,
    deletedAt: 0,
    updatedAt: 3000
  })
  // Newer un-check on peer removes 2026-12-04
  const uncheck = applyInboundRow(repo, 'habits', {
    id: 'h-2',
    name: 'Read',
    records: {},
    recordsAt: { '2026-12-04': 3000 },
    uncheckedAt: { '2026-12-04': 4000 },
    deleted: 0,
    deletedAt: 0,
    updatedAt: 4000
  })
  assert.equal(uncheck.verdict, VERDICTS.APPLIED)
  assert.equal(repo.get('habits', 'h-2').records['2026-12-04'], undefined)
  // Idempotent replay
  assert.equal(applyInboundRow(repo, 'habits', {
    id: 'h-2',
    name: 'Read',
    records: {},
    recordsAt: { '2026-12-04': 3000 },
    uncheckedAt: { '2026-12-04': 4000 },
    deleted: 0,
    deletedAt: 0,
    updatedAt: 4000
  }).verdict, VERDICTS.IDEMPOTENT_SKIP)
  // Newer re-check revives it
  const recheck = applyInboundRow(repo, 'habits', {
    id: 'h-2',
    name: 'Read',
    records: { '2026-12-04': true },
    recordsAt: { '2026-12-04': 5000 },
    uncheckedAt: {},
    deleted: 0,
    deletedAt: 0,
    updatedAt: 5000
  })
  assert.equal(recheck.verdict, VERDICTS.APPLIED)
  assert.equal(repo.get('habits', 'h-2').records['2026-12-04'], true)
  // Newer delete tombstone surfaces conflict
  const del = applyInboundRow(repo, 'habits', {
    id: 'h-2',
    deleted: 1,
    deletedAt: 6000,
    updatedAt: 6000
  })
  assert.equal(del.verdict, VERDICTS.CONFLICT_TOMBSTONE_WINS)
  assert.equal(del.conflict.entity, 'habits')
  assert.equal(repo.get('habits', 'h-2').deleted, 1)
})

test('toggleHabitCheckIn returns plain data even when handed a reactive (Proxy) row', async () => {
  const { toggleHabitCheckIn } = await import('../../../shared/habits/records-merge.mjs')
  // Vue's `reactive()` returns an ES Proxy; a template passes that row straight to the handler and
  // IndexedDB refuses to store it ("could not be cloned") — found live on the mobile web build.
  const raw = { id: 'h1', name: 'Read', frequency: { type: 'daily' }, records: {}, recordsAt: {}, uncheckedAt: {}, updatedAt: 5 }
  const proxy = new Proxy(raw, { get: (t, k) => (typeof t[k] === 'object' && t[k] !== null ? new Proxy(t[k], {}) : t[k]) })
  const out = toggleHabitCheckIn(proxy, '2026-12-04', 1000)
  assert.equal(out.records['2026-12-04'], true)
  assert.equal(out.updatedAt, 1000)
  assert.doesNotThrow(() => structuredClone(out), 'result must be cloneable (no Proxy left inside)')
  assert.equal(out.frequency.type, 'daily')
})
