/**
 * Regression (W95 maintenance wave) — cli/lib-projects.cjs milestone index parsing. The old
 * parseInt accepted '2.9' as 2: the range check passed and the WRONG milestone was deleted
 * or linked with a success message. removeMilestone/linkMilestone now demand a strict
 * positive integer (/^\d+$/, same convention as lib-focus.cjs) — fractional or garbage input
 * is a USAGE error and mutates nothing.
 * Run: node --test tests/unit/cli/milestone-index-strict-integer.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import { isolatedTmpDir } from '../../lib/tmp-dir.mjs'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-cli-milestone-index-')
const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
const lib = require_('../../../cli/lib.js')

db.init(process.env.TODO_DB_DIR)

function seedProject (name) {
  lib.addCategory(name)
  lib.addMilestone(name, 'M1', '2026-12-01')
  lib.addMilestone(name, 'M2', '2026-12-02')
  lib.addMilestone(name, 'M3', '2026-12-03')
  return name
}

test('removeMilestone with a fractional index ("2.9") is a USAGE error and removes NOTHING', () => {
  const p = seedProject('idxFracRm')
  assert.throws(
    () => lib.removeMilestone(p, '2.9'),
    e => e.code === 'USAGE' && /positive integer/.test(e.message),
  )
  const titles = lib.getMilestones(p).milestones.map(m => m.title)
  assert.deepEqual(titles, ['M1', 'M2', 'M3'], 'no milestone may disappear on a fractional index')
})

test('linkMilestone with a fractional index ("1.5") is a USAGE error and links NOTHING', () => {
  const p = seedProject('idxFracLink')
  assert.throws(
    () => lib.linkMilestone(p, '1.5', 'whatever-task'),
    e => e.code === 'USAGE' && /positive integer/.test(e.message),
  )
  for (const m of lib.getMilestones(p).milestones) {
    assert.deepEqual(m.taskIds || [], [], 'no task may be linked on a fractional index')
  }
})

test('garbage index text is a USAGE error too (not the old silent parseInt floor)', () => {
  const p = seedProject('idxGarbage')
  assert.throws(() => lib.removeMilestone(p, 'abc'), e => e.code === 'USAGE')
  assert.throws(() => lib.linkMilestone(p, '1x', 'whatever-task'), e => e.code === 'USAGE')
})

test('a strict integer index still works end to end (guard adds no false failures)', () => {
  const p = seedProject('idxOk')
  const t = lib.addTodo({ content: 'milestone index guard control task' })
  const linked = lib.linkMilestone(p, '2', t.taskId)
  assert.equal(linked.milestone.title, 'M2', 'integer index 2 still resolves to M2')
  const removed = lib.removeMilestone(p, '1')
  assert.equal(removed.removed.title, 'M1', 'integer index 1 still removes M1')
  assert.deepEqual(lib.getMilestones(p).milestones.map(m => m.title), ['M2', 'M3'])
})
