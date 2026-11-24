/**
 * W81 F2 — the CLI focus-bind probe must read the MIGRATED durable session key.
 *
 * W55 F2 (src/main/tomato-session.js) moved the running-session meta row from the bare
 * 'tomatoRunningSession' key to 'sync.tomatoRunningSession' (SESSION_KEY) and DELETES the
 * legacy row after the one-time migration. cli/lib-chips.cjs focusBoundTo() still read only
 * the legacy key, so on every migrated machine the probe was permanently empty and deleting
 * a focus-bound task never wrote the attach-null detach command — the completion record then
 * booked to a recycle-bin taskId.
 *
 * Pinned behavior (observable, via the public lib.deleteTodo path):
 *   1. session row under the NEW 'sync.tomatoRunningSession' key (legacy absent) → detach written
 *   2. session row under the LEGACY key only (pre-migration DB, one-version compat) → detach written
 *   3. running session bound to a DIFFERENT task → no detach (binding correctness intact)
 *
 * Run: node --test tests/unit/cli/tomato-session-key-migration-fallback.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import { isolatedTmpDir } from '../../lib/tmp-dir.mjs'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-cli-tomato-key-')
const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
const lib = require_('../../../cli/lib.js')
const core = require_('../../../src/main/core/todo-core.js')

db.init(process.env.TODO_DB_DIR)

let _seq = 0
function seed (over = {}) {
  const now = Date.now() + (_seq++)
  const t = {
    complete: false, createTime: now, delete: false,
    reminderTime: 0, reminderOffsets: [], reminderExtra: [], estimate: 0, difficulty: 0,
    repeatId: null, subtasks: null, image: null, files: null,
    categoryId: 0, updateTime: now, syncTime: 0,
    taskContent: 'tomato-key probe task', taskDescribe: '',
    taskSort: 0, todoTime: 0, userId: 1, status: 'add', version: 0, ...over
  }
  if (!t.taskId) t.taskId = core.genTaskId(1, now)
  db.call('upsert', t)
  return db.call('getById', t.taskId)
}

function seedRunningSession (metaKey, taskId) {
  lib.commit('meta', 'put', [metaKey, JSON.stringify({
    status: 'startTomatoTime', startedAt: Date.now(), attachTaskId: taskId,
    tomatoTime: 25, restTime: 5, at: Date.now()
  })])
}

test('deleting a focus-bound task detaches when the session row lives under the migrated sync.tomatoRunningSession key', () => {
  const t = seed({ taskContent: 'tomato-key migrated bound' })
  seedRunningSession('sync.tomatoRunningSession', t.taskId)
  try {
    lib.deleteTodo(t.taskId)
    const slot = JSON.parse(db.call('getMeta', 'cliTomatoCmd') || 'null')
    assert.ok(slot, 'red before the fix: the migrated key was invisible to the probe, no detach was written and the completion booked to the recycle-bin task')
    assert.equal(slot.action, 'attach')
    assert.equal(slot.taskId, null, 'attach null = the App-side tomato/attach(null) detach (renderer parity)')
    assert.equal(db.call('getById', t.taskId).delete, true, 'the delete itself still went through')
  } finally {
    lib.commit('meta', 'delete', 'cliTomatoCmd')
    lib.commit('meta', 'delete', 'sync.tomatoRunningSession')
  }
})

test('the legacy tomatoRunningSession key still binds the focus for one version (pre-migration DBs)', () => {
  const t = seed({ taskContent: 'tomato-key legacy bound' })
  seedRunningSession('tomatoRunningSession', t.taskId)
  try {
    lib.deleteTodo(t.taskId)
    const slot = JSON.parse(db.call('getMeta', 'cliTomatoCmd') || 'null')
    assert.ok(slot, 'legacy-key machines (not yet migrated) must keep detaching during the compat window')
    assert.equal(slot.action, 'attach')
    assert.equal(slot.taskId, null)
  } finally {
    lib.commit('meta', 'delete', 'cliTomatoCmd')
    lib.commit('meta', 'delete', 'tomatoRunningSession')
  }
})

test('a running session bound to another task still triggers no detach (binding stays task-scoped)', () => {
  const bound = seed({ taskContent: 'tomato-key other bound' })
  const victim = seed({ taskContent: 'tomato-key unbound victim' })
  seedRunningSession('sync.tomatoRunningSession', bound.taskId)
  try {
    lib.deleteTodo(victim.taskId)
    assert.equal(db.call('getMeta', 'cliTomatoCmd'), null, 'no phantom detach for a task the focus is not attached to')
  } finally {
    lib.commit('meta', 'delete', 'cliTomatoCmd')
    lib.commit('meta', 'delete', 'sync.tomatoRunningSession')
  }
})
