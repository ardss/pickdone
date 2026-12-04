/* W93 F4 regression — `restore --dry-run` used to resolve its preview against the LIVE pool
 * only, while the real restoreTodo (cli/lib.js:377) resolves against the RECYCLE pool and
 * enforces the repeat-twin guard (REPEAT_TWIN_EXISTS). The dry preview therefore previewed
 * the WRONG task on keyword collisions, "succeeded" for tasks not even in the bin, and hid
 * real refusals. Behavioral: drive the real CLI against a sandbox TODO_DB_DIR.
 * Run: node --test tests/unit/cli/restore-dry-run-resolves-recycle-pool.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { isolatedTmpDir } from '../../lib/tmp-dir.mjs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PICKDONE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const CLI = path.join(PICKDONE_ROOT, 'cli', 'pickdone.js')

process.env.TODO_DB_DIR = isolatedTmpDir('todo-restore-dry-pool-')
const require_ = createRequire(import.meta.url)
const db = require_(path.join(PICKDONE_ROOT, 'src', 'main', 'db.js'))
const lib = require_(path.join(PICKDONE_ROOT, 'cli', 'lib.js'))
const core = require_(path.join(PICKDONE_ROOT, 'src', 'main', 'core', 'todo-core.js'))
const dayjs = require_('dayjs')

db.init(process.env.TODO_DB_DIR)

let _seq = 0
function seed (over = {}) {
  const now = Date.now() + (_seq++)
  const t = {
    complete: false, createTime: now, delete: false,
    reminderTime: 0, reminderOffsets: [], reminderExtra: [], estimate: 0, difficulty: 0,
    repeatId: null, subtasks: null, image: null, files: null,
    categoryId: 0, updateTime: now, syncTime: 0,
    taskContent: 'restore-dry task', taskDescribe: '',
    taskSort: 0, todoTime: 0, userId: 1, status: 'add', version: 0, ...over
  }
  if (!t.taskId) t.taskId = core.genTaskId(1, now)
  db.call('upsert', t)
  return db.call('getById', t.taskId)
}

function cliDry (keyword) {
  // keyword BEFORE the flag: the generic parser consumes the token after a bare flag as its
  // value, so `--dry-run <keyword>` would swallow the positional (pre-existing CLI grammar).
  const r = spawnSync(process.execPath, [CLI, 'restore', keyword, '--dry-run', '--json'], {
    cwd: PICKDONE_ROOT, encoding: 'utf8', env: process.env, timeout: 60000,
  })
  // --json stdout/stderr each carry exactly one pretty-printed JSON envelope; pretty-printing
  // spans multiple lines, so parse from the first '{' to the end of the stream.
  const firstBrace = s => { const i = String(s || '').indexOf('{'); return i === -1 ? '' : String(s).slice(i) }
  const outEnv = firstBrace(r.stdout)
  const errEnv = firstBrace(r.stderr)
  return { status: r.status, envelope: outEnv ? JSON.parse(outEnv) : null, errEnvelope: errEnv ? JSON.parse(errEnv) : null, stderr: r.stderr || '' }
}

test('restore --dry-run resolves the keyword against the RECYCLE pool, not the live pool', () => {
  const binned = seed({ taskContent: 'double-key-w93', delete: true, deletedAt: Date.now(), status: 'delete', version: 0 })
  const live = seed({ taskContent: 'double-key-w93' }) // same content, still LIVE
  const r = cliDry('double-key-w93')
  assert.equal(r.status, 0, 'dry-run exits 0: ' + r.stderr)
  assert.equal(r.envelope.ok, true)
  assert.equal(r.envelope.data.dryRun, true)
  assert.equal(r.envelope.data.taskId, binned.taskId,
    'the preview names the DELETED (recycled) task — the live same-keyword task is not the restore target')
  assert.ok(live.taskId, 'live twin exists for contrast')
})

test('restore --dry-run for a keyword with NO recycled task FAILS (no false green preview)', () => {
  seed({ taskContent: 'only-live-w93' }) // live only
  const r = cliDry('only-live-w93')
  assert.notEqual(r.status, 0, 'a live-only keyword cannot be previewed as restorable')
  assert.ok(r.errEnvelope && r.errEnvelope.ok === false, 'error envelope emitted')
})

test('restore --dry-run mirrors the REPEAT_TWIN_EXISTS refusal (repeat twin live on the same day)', () => {
  const D = +dayjs().add(4, 'day').startOf('day')
  const binned = seed({ taskContent: 'twin-bin-w93', repeatId: 'r_w93', todoTime: D, delete: true, deletedAt: Date.now(), status: 'delete', version: 0 })
  seed({ taskContent: 'twin-live-w93', repeatId: 'r_w93', todoTime: D }) // renewed while binned
  const r = cliDry('twin-bin-w93')
  assert.notEqual(r.status, 0, 'the dry preview refuses exactly what the real restore would refuse')
  assert.ok(r.errEnvelope && r.errEnvelope.ok === false, 'error envelope emitted')
  assert.equal(r.errEnvelope.error, 'REPEAT_TWIN_EXISTS')
})

test('restore --dry-run stays green for a plain recycled task (no false refusals added)', () => {
  const binned = seed({ taskContent: 'plain-bin-w93', delete: true, deletedAt: Date.now(), status: 'delete', version: 0 })
  const r = cliDry('plain-bin-w93')
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.envelope.data.taskId, binned.taskId)
})
