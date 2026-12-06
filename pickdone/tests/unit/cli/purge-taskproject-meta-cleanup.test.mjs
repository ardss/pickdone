/**
 * W80-F4 — CLI purge cleans the purged tasks' project-v2 membership meta keys
 * (`pd.taskProject.v2:<taskId>`), renderer parity (helpers/todoPurge.js drops the same keys).
 * Behavior test: real CLI against an isolated temp better-sqlite3 DB (qc-followup paradigm).
 *
 * Run: node --test tests/unit/cli/purge-taskproject-meta-cleanup.test.mjs
 */
import { test } from 'node:test'
import path from 'node:path'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'module'
import { fileURLToPath } from 'node:url'
import { isolatedTmpDir } from '../../lib/tmp-dir.mjs'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-w80f4-purge-')
const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
db.init(process.env.TODO_DB_DIR)

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const runCliJson = args => JSON.parse(execFileSync(process.execPath, [path.join(ROOT, 'cli', 'pickdone.js'), ...args, '--json'], { timeout: 180000, encoding: 'utf8' }))
const taskIdOf = r => (r.data || r).taskId

test('W80-F4: cli purge removes the purged task pd.taskProject.v2 membership meta keys', () => {
  const added = runCliJson(['add', 'w80f4 purge membership task'])
  const id = taskIdOf(added)
  const key = 'pd.taskProject.v2:' + id
  db.call('setMeta', [key, 'prj_orphaned_project'])
  assert.equal(db.call('getMeta', key), 'prj_orphaned_project', 'precondition: membership key exists')
  runCliJson(['delete', id]) // soft-delete → recycle bin
  runCliJson(['purge', '--yes']) // hard purge
  assert.equal(db.call('getMeta', key), null, 'membership key died with the rows (no orphan key enumerated into future backups)')
})
