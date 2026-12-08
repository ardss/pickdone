/**
 * `category cleanup-empty` is dry-by-default: the pure-read preview (no --yes) passes the write
 * isolation gate ungated; `--yes` (the executing write) stays gated (TODO_DB_DIR / --yes-i-know).
 * Each case spawns node cli/pickdone.js with the isolation vars stripped from the child env.
 * Run: node --test tests/unit/cli/category-cleanup-empty-preview-ungated.test.mjs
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
const bareEnv = () => {
  const env = { ...process.env }
  delete env.TODO_DB_DIR
  delete env.TODO_USER_DATA_DIR
  return env
}

test('category cleanup-empty preview (no --yes) passes the isolation gate (pure read)', async () => {
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-clean-empty-'))
  const env = bareEnv(); env.APPDATA = fake
  const r = await runCli(['category', 'cleanup-empty', '--json'], env)
  assert.equal(r.code, 0, 'preview must not be gated: ' + r.stderr)
  assert.ok(!/ISOLATION_REQUIRED/.test(r.stderr))
  const parsed = JSON.parse(r.stdout.slice(r.stdout.lastIndexOf('{\n  "ok"')))
  assert.equal(parsed.ok, true)
})

test('category cleanup-empty with --yes (real write) stays gated', async () => {
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-clean-empty-yes-'))
  const env = bareEnv(); env.APPDATA = fake
  const r = await runCli(['category', 'cleanup-empty', '--yes'], env)
  assert.equal(r.code, 1)
  assert.match(r.stderr, /ISOLATION_REQUIRED/)
  assert.match(r.stderr, /--yes-i-know/)
})
