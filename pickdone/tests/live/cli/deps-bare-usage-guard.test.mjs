/**
 * Bare `deps` is a USAGE error, never TASK_NOT_FOUND 'undefined': usage guards precede task
 * resolution. Spawns node cli/pickdone.js against a temp TODO_DB_DIR.
 * Run: node --test tests/unit/cli/deps-bare-usage-guard.test.mjs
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

test('bare `deps` fails USAGE, not TASK_NOT_FOUND undefined', async () => {
  const iso = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-deps-guard-'))
  const env = { ...process.env, TODO_DB_DIR: iso }
  const r = await runCli(['deps'], env)
  assert.equal(r.code, 1)
  assert.match(r.stderr, /USAGE/)
  assert.ok(!/TASK_NOT_FOUND/.test(r.stderr), 'must not die on getTask(undefined)')
  assert.ok(!/undefined/.test(r.stderr), 'must not reference an undefined task ref')
})
