/**
 * `get <id>` reads the estimate back from the live per-task meta key (the todos.estimate column is
 * always 0): after `edit --estimate N` the read-back shows N, 0 when no key exists, and an
 * out-of-range edit stores 20. Spawns the real CLI against an isolated temp better-sqlite3 DB.
 * Run: node --test tests/live/cli/qc2-get-estimate-readback.test.mjs
 */
import { test } from 'vitest'
import path from 'node:path'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'module'
import { fileURLToPath } from 'node:url'
import { isolatedTmpDir } from '../../support/tmp-dir.mjs'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-qc2-get-est-')
const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')

db.init(process.env.TODO_DB_DIR)

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const runCliRaw = args => execFileSync(process.execPath, [path.join(ROOT, 'cli', 'pickdone.js'), ...args], { timeout: 180000, encoding: 'utf8' })
const runCliJson = args => JSON.parse(runCliRaw([...args, '--json']))

test('get surfaces the live meta estimate, not the dead column, after edit --estimate', () => {
  const added = runCliJson(['add', 'qc2 estimate readback task'])
  const taskId = added.data ? added.data.taskId : added.taskId
  assert.ok(taskId, 'add --json returns the taskId')

  const setRes = runCliJson(['edit', taskId, '--estimate', '7'])
  assert.equal((setRes.data || setRes).tomatoEstimate, 7, 'edit reports the clamped estimate')

  const got = runCliJson(['get', taskId])
  const row = got.data || got
  assert.equal(row.tomatoEstimate, 7, 'get surfaces the live meta estimate under tomatoEstimate (2026-09-22 rename)')
  assert.equal(row.estimate, 0, 'the DB estimate column is NOT overwritten (it carries accumulated focus minutes)')
})

test('get reports 0 for a task with no estimate key', () => {
  const added = runCliJson(['add', 'qc2 no estimate task'])
  const taskId = added.data ? added.data.taskId : added.taskId
  const got = runCliJson(['get', taskId])
  const row = got.data || got
  assert.equal(row.tomatoEstimate, 0, 'no meta key = no estimate')
})

test('clamping roundtrip — out-of-range edit stores 20 and get reflects it', () => {
  const added = runCliJson(['add', 'qc2 clamp task'])
  const taskId = added.data ? added.data.taskId : added.taskId
  runCliJson(['edit', taskId, '--estimate', '99'])
  const got = runCliJson(['get', taskId])
  assert.equal((got.data || got).tomatoEstimate, 20, 'clamp to 20 is visible on read-back')
})
