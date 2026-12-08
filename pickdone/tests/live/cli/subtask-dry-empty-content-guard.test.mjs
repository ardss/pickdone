/**
 * `subtask <t> add --dry-run` with no text fails with EMPTY_CONTENT, exactly like the real run -
 * the dry mirror carries the same content guard. With text it still previews success.
 * Each CLI case spawns node cli/pickdone.js against a temp TODO_DB_DIR (never real data).
 * Run: node --test tests/unit/cli/subtask-dry-empty-content-guard.test.mjs
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const CLI = fileURLToPath(new URL('../../../cli/pickdone.js', import.meta.url))
const runCli = (args, env) => new Promise(resolve => {
  execFile(process.execPath, [CLI, ...args], { env, timeout: 90000 }, (err, stdout, stderr) =>
    resolve({ code: err ? (err.code ?? 1) : 0, stdout, stderr }))
})
const isoEnv = () => {
  const iso = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-sub-dry-'))
  return { env: { ...process.env, TODO_DB_DIR: iso }, iso }
}

test('subtask add --dry-run with no text: EMPTY_CONTENT, same as the real run', async () => {
  const { env } = isoEnv()
  let r = await runCli(['add', 'subguard', '--json'], env)
  assert.equal(r.code, 0, r.stderr)
  r = await runCli(['subtask', 'add', 'subguard', '--dry-run'], env)
  assert.equal(r.code, 1)
  assert.match(r.stderr, /EMPTY_CONTENT/)
  // real run parity: the non-dry form fails with the same code
  const real = await runCli(['subtask', 'add', 'subguard'], env)
  assert.match(real.stderr, /EMPTY_CONTENT/)
})

test('subtask add --dry-run with text still previews success', async () => {
  const { env } = isoEnv()
  let r = await runCli(['add', 'subguard2', '--json'], env)
  const tid = JSON.parse(r.stdout.slice(r.stdout.lastIndexOf('{\n  "ok"'))).data.taskId
  r = await runCli(['subtask', 'add', tid, 'step one', '--dry-run', '--json'], env)
  assert.equal(r.code, 0, r.stderr)
  const data = JSON.parse(r.stdout.slice(r.stdout.lastIndexOf('{\n  "ok"'))).data
  assert.equal(data.dryRun, true)
  assert.match(String(data.would), /step one/)
})
