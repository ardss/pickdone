/**
 * W94 F3 — queryEpisodesByCategory wire cap + actorType closed family.
 *   [1] the project timeline is bounded at the most recent 1000 entries (the module
 *       comment always claimed a wire-shape bound the code never enforced; `recent`
 *       stays 8 and the newest entries are the ones kept).
 *   [2] episodePut family-checks actorType against the known provenance set — 'agent'
 *       (the only value any current writer mints) stores verbatim, an out-of-family
 *       value stores NULL (same doctrine as role/KNOWN_ROLES), and an omitted actorType
 *       keeps the legacy NULL semantics.
 * Real in-memory SQLite with the v11-v13 migration set (episode-ops wired pattern).
 * Run: node --test tests/unit/main/episode-timeline-cap-and-actor-family.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const Database = require_('../../../vendor/better-sqlite3-multiple-ciphers')
const { SCHEMA } = require_('../../../src/main/db-schema.js')
const migrations = require_('../../../src/main/db-migrations.js')
const ops = require_('../../../src/main/db-episode-ops.cjs')

function freshDb () {
  const db = new Database(':memory:')
  db.exec(SCHEMA)
  migrations(null, null).filter(m => m.v === 11 || m.v === 12 || m.v === 13).forEach(m => m.fn(db))
  return db
}

/* ---------- [1] timeline wire cap ---------- */

test('project timeline caps at the most recent 1000 episodes and keeps the newest first', () => {
  const db = freshDb()
  try {
    db.prepare('INSERT INTO todos (id, content, categoryId, deleted, complete, createdAt) VALUES (?, ?, ?, 0, 0, 1)')
      .run('cap-task', 'Capped stream', 22)
    for (let i = 1; i <= 1005; i++) {
      ops.episodePut(db, { id: 'ep-' + i, taskId: 'cap-task', startedAt: i * 1000, note: 'goal: work ' + i })
    }
    const result = ops.queryEpisodesByCategory(db, 22)
    assert.equal(result.timeline.length, 1000, 'timeline is bounded at the 1000-entry wire cap')
    assert.equal(result.recent.length, 8, 'recent keeps its 8-entry contract')
    assert.equal(result.timeline[0].episodeId, 'ep-1005', 'the cap keeps the NEWEST entries (rows arrive newest-first)')
    assert.equal(result.timeline.at(-1).episodeId, 'ep-6', 'the oldest entries beyond the cap are dropped')
  } finally {
    db.close()
  }
})

test('a project within the cap returns its full timeline (ordinary projects unaffected)', () => {
  const db = freshDb()
  try {
    db.prepare('INSERT INTO todos (id, content, categoryId, deleted, complete, createdAt) VALUES (?, ?, ?, 0, 0, 1)')
      .run('small-task', 'Small stream', 22)
    for (let i = 1; i <= 305; i++) {
      ops.episodePut(db, { id: 'ep-' + i, taskId: 'small-task', startedAt: i * 1000, note: 'goal: work ' + i })
    }
    const result = ops.queryEpisodesByCategory(db, 22)
    assert.equal(result.timeline.length, 305)
    assert.equal(result.timeline[0].episodeId, 'ep-305')
  } finally {
    db.close()
  }
})

/* ---------- [2] actorType closed family ---------- */

test('episodePut stores a known actorType verbatim and NULLs an out-of-family one', () => {
  const db = freshDb()
  try {
    ops.episodePut(db, { id: 'ep-ag', taskId: 't1', startedAt: 1, actorType: 'agent', role: 'agent' })
    const ag = db.prepare('SELECT actorType, role FROM work_episodes WHERE id = ?').get('ep-ag')
    assert.equal(ag.actorType, 'agent', "the known provenance value stores verbatim")
    // an out-of-family actorType is a caller bug, never a role: NULL, matching the role pattern
    ops.episodePut(db, { id: 'ep-bad', taskId: 't1', startedAt: 2, actorType: 'robot' })
    const bad = db.prepare('SELECT actorType FROM work_episodes WHERE id = ?').get('ep-bad')
    assert.equal(bad.actorType, null, 'an out-of-family actorType stores NULL (never fabricated)')
    // omitted keeps the legacy NULL = human-episode semantics
    ops.episodePut(db, { id: 'ep-none', taskId: 't1', startedAt: 3 })
    const none = db.prepare('SELECT actorType FROM work_episodes WHERE id = ?').get('ep-none')
    assert.equal(none.actorType, null, 'an omitted actorType keeps the legacy NULL semantics')
    // same-id put can CORRECT an actorType (upsert), and a bogus value clears a stale one
    ops.episodePut(db, { id: 'ep-ag', taskId: 't1', startedAt: 1, actorType: 'ghost-writer' })
    const corrected = db.prepare('SELECT actorType FROM work_episodes WHERE id = ?').get('ep-ag')
    assert.equal(corrected.actorType, null, 'an out-of-family value on a same-id put CORRECTS the stale value to NULL')
  } finally {
    db.close()
  }
})
