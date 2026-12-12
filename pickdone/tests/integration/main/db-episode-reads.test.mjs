/**
 * [db/episodes] The read-side view models and tombstone feeds of db/episodes.cjs (episode,
 * source, task-source, finding, decision), plus the pair-collapse backstop — all through the
 * REAL db.call delegates on a real better-sqlite3 handle (temp dir, never a default location).
 *
 * The integration episode/source sync test covers the sync-apply side; these functions (the
 * EditPanel "continue work" reads, the handoff source read, the category rollup, the five
 * tombstone enumerations, sourceRemoveByIds/taskSourceRemove and taskSourceFindPair) were
 * never executed. Each is driven through its public db.call op and asserted on its real outcome:
 *   - view models map storage columns honestly (NULL role/level/confidence read at the view layer);
 *   - tombstoned episodes/sources/links disappear from reads but appear in the tombstone feeds;
 *   - the pair backstop answers the LIVE link row and null for an unknown pair.
 * Run: node node_modules/vitest/vitest.mjs run tests/integration/main/db-episode-reads.test.mjs
 */
import { test, onTestFinished } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')

function freshDevice () {
  db.init(fs.mkdtempSync(path.join(os.tmpdir(), 'pd-epreads-')))
  onTestFinished(() => { try { if (db.isOpen()) db.close() } catch { /* already closed */ } })
}

test('episode reads: chronological view model, honest role fallback, linked source titles', () => {
  freshDevice()
  const late = db.call('episodePut', { taskId: 't1', startedAt: 2000, endedAt: 3000, note: 'second', role: 'agent' })
  const early = db.call('episodePut', { taskId: 't1', startedAt: 1000, endedAt: 1500, note: 'first' }) // role omitted → NULL
  const other = db.call('episodePut', { taskId: 't2', startedAt: 500, note: 'other task' })
  const srcId = db.call('sourcePut', { providerId: 'github', externalId: 'spec-1', title: 'Spec doc' })
  db.call('taskSourcePut', { taskId: 't1', sourceRefId: srcId })

  const eps = db.call('queryEpisodesByTask', 't1')
  assert.deepEqual(eps.map(e => e.episodeId), [early, late], 'oldest startedAt first, other tasks excluded')
  assert.deepEqual(eps[0], {
    episodeId: early, startedAt: 1000, endedAt: 1500, summary: 'first', role: 'human', resources: ['Spec doc'],
  }, 'NULL role reads as the human view-layer default; the task\'s live source titles ride along')
  assert.equal(eps[1].role, 'agent', 'a stored role passes through verbatim')
  assert.equal(eps[1].summary, 'second')
  assert.deepEqual(db.call('queryEpisodesByTask', ''), [], 'an empty task id reads nothing')
  assert.deepEqual(db.call('queryEpisodesByTask', other), [], 'a task with no sources has an empty resources list')

  // sources read: canonicalUri composed, level/freshness view values, L0 baseline for a NULL level
  const srcs = db.call('querySourcesByTask', 't1')
  assert.equal(srcs.length, 1)
  assert.equal(srcs[0].sourceRefId, srcId)
  assert.equal(srcs[0].canonicalUri, 'github://spec-1', 'provider://externalId is the canonical URI')
  assert.equal(srcs[0].level, 'L0', 'a NULL legacy level displays as the L0 baseline')
  assert.equal(srcs[0].title, 'Spec doc')
  assert.equal(srcs[0].freshness, 'unknown', 'never verified → unknown freshness')
  assert.ok(srcs[0].linkId, 'the link row id is exposed for the panel')
  assert.deepEqual(db.call('querySourcesByTask', 't2'), [], 'another task sees none of t1\'s sources')
})

test('category rollup: per-live-task episode counts and latest note fields, deleted tasks excluded', () => {
  freshDevice()
  db.call('upsert', { id: 'a', content: 'Task A', categoryId: 7, dayStart: 0 })
  db.call('upsert', { id: 'b', content: 'Task B', categoryId: 7, dayStart: 0 })
  db.call('upsert', { id: 'c', content: 'Elsewhere', categoryId: 8, dayStart: 0 })
  db.call('episodePut', { taskId: 'a', startedAt: 100, endedAt: 200, note: 'goal:first attempt\noutcome:partial' })
  db.call('episodePut', { taskId: 'a', startedAt: 300, endedAt: 400, note: 'goal:retry\noutcome:done\nnextAction:ship it' })
  const rollup = db.call('queryEpisodesByCategory', 7)
  const byTask = Object.fromEntries(rollup.tasks.map(r => [r.taskId, r]))
  assert.deepEqual(Object.keys(byTask).sort(), ['a', 'b'], 'every LIVE task of the category is included; other categories are not')
  assert.deepEqual(byTask.a, {
    taskId: 'a', taskContent: 'Task A', episodeCount: 2, lastEpisodeAt: 300,
    lastGoal: 'retry', lastOutcome: 'done', lastNextAction: 'ship it',
  }, 'the latest episode\'s parsed note fields are the rollup fields')
  assert.equal(byTask.b.episodeCount, 0, 'a task without episodes still appears (renderer decides to hide it)')
  assert.equal(byTask.b.lastGoal, '')
  assert.equal(rollup.recent.length, 2, 'the project-level recent list carries both live episodes, newest first')
  assert.deepEqual(rollup.recent.map(r => r.goal), ['retry', 'first attempt'])
  assert.equal(rollup.timeline.length, 2)
  assert.deepEqual(db.call('queryEpisodesByCategory', 'not-a-number'), { tasks: [], recent: [], timeline: [] },
    'an unparseable category id reads an empty rollup, not a throw')
})

test('tombstone feeds: removed episodes/sources/links disappear from reads but appear in their tombstone lists', () => {
  freshDevice()
  const epId = db.call('episodePut', { taskId: 't1', startedAt: 100, note: 'doomed' })
  const srcId = db.call('sourcePut', { providerId: 'github', externalId: 'gone', title: 'Gone' })
  const linkId = db.call('taskSourcePut', { taskId: 't1', sourceRefId: srcId })
  assert.equal(db.call('queryEpisodesByTask', 't1').length, 1)
  assert.equal(db.call('querySourcesByTask', 't1').length, 1)

  db.call('episodeRemoveIds', [epId])
  db.call('sourceRemoveByIds', [srcId])
  db.call('taskSourceRemove', [linkId])
  assert.deepEqual(db.call('queryEpisodesByTask', 't1'), [], 'a tombstoned episode is invisible to the read')
  assert.deepEqual(db.call('querySourcesByTask', 't1'), [], 'a tombstoned source+link are invisible to the read')

  const epTombs = db.call('episodeTombstones')
  assert.deepEqual(epTombs.map(t => t.id), [epId], 'the episode tombstone feed enumerates the dead row')
  assert.ok(epTombs[0].deletedAt > 0, 'the tombstone carries its delete stamp')
  assert.deepEqual(db.call('sourceTombstones').map(t => t.id), [srcId], 'source tombstone enumerated')
  assert.deepEqual(db.call('taskSourceTombstones').map(t => t.id), [linkId], 'task-source tombstone enumerated')
  assert.deepEqual(db.call('findingTombstones'), [], 'no findings were removed → empty feed')
  assert.deepEqual(db.call('decisionTombstones'), [], 'no decisions were removed → empty feed')
})

test('findings/decisions: view models with honest family fallbacks; tombstone feeds; pair backstop', () => {
  freshDevice()
  const f1 = db.call('findingPut', { taskId: 't1', statement: 'a guess', confidence: 'high', verificationLevel: 'speculation', status: 'confirmed', createdBy: 'agent-a', ts: 100 })
  const f2 = db.call('findingPut', { taskId: 't1', statement: 'a fact', ts: 50 }) // families omitted → NULL
  const d1 = db.call('decisionPut', { taskId: 't1', choice: 'keep it', alternatives: ['rewrite'], ts: 100 })
  const d0 = db.call('decisionPut', { taskId: 't1', choice: 'old choice', ts: 10, supersedes: null })
  const d2 = db.call('decisionPut', { taskId: 't1', choice: 'newer choice', ts: 200, supersedes: d0 })

  const findings = db.call('queryFindingsByTask', 't1')
  assert.deepEqual(findings.map(f => f.findingId), [f2, f1], 'oldest ts first')
  assert.equal(findings[1].verificationLevel, 'speculation', 'the speculation level is stored verbatim (a guess exports AS a guess)')
  assert.equal(findings[1].status, 'open', 'THE STORAGE RULE: a speculation never persists as confirmed (downgraded to open)')
  assert.equal(findings[1].confidence, 'high')
  assert.equal(findings[0].confidence, 'unknown', 'a NULL confidence reads unknown at the view layer')
  assert.equal(findings[0].verificationLevel, 'unknown')
  assert.equal(findings[0].status, 'open', 'a NULL status reads the open default')
  assert.deepEqual(findings[0].sourceRefs, [], 'no source refs reads an empty array')

  const decisions = db.call('queryDecisionsByTask', 't1')
  assert.deepEqual(decisions.map(d => d.decisionId), [d0, d1, d2], 'oldest ts first')
  const newer = decisions.find(d => d.decisionId === d2)
  assert.equal(newer.supersedes, d0)
  assert.deepEqual(newer.alternatives, [], 'a decision without alternatives reads an empty array')
  assert.deepEqual(decisions.find(d => d.decisionId === d1).alternatives, ['rewrite'])
  assert.deepEqual(decisions.find(d => d.decisionId === d0).supersededBy, [d2],
    'the reverse supersede relation is computed from the live rows of the same task')
  db.call('findingRemoveIds', [f2])
  db.call('decisionRemoveIds', [d0])
  assert.deepEqual(db.call('queryFindingsByTask', 't1').map(f => f.findingId), [f1], 'a removed finding leaves the read')
  assert.deepEqual(db.call('findingTombstones').map(t => t.id), [f2], 'and lands in the finding tombstone feed')
  assert.deepEqual(db.call('decisionTombstones').map(t => t.id), [d0], 'the removed decision lands in its tombstone feed')
  assert.deepEqual(db.call('queryDecisionsByTask', 't1').find(d => d.decisionId === d2).supersededBy, null,
    'a tombstoned successor no longer counts as superseding (revocation history stays honest)')

  // pair backstop: answers the LIVE link row, null for an unknown pair
  const srcId = db.call('sourcePut', { providerId: 'github', externalId: 'x1', title: 'X' })
  const linkId = db.call('taskSourcePut', { taskId: 't1', sourceRefId: srcId })
  const pair = db.call('taskSourceFindPair', { taskId: 't1', sourceRefId: srcId })
  assert.equal(pair.id, linkId, 'the existing pair is found (the UNIQUE-pair backstop input)')
  assert.equal(pair.deleted, 0)
  assert.equal(db.call('taskSourceFindPair', { taskId: 't1', sourceRefId: 'no-such-source' }), null)
})
