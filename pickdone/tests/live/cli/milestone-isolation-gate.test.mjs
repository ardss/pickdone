/**
 * The `milestone` write sub-ops (add/rm/link/unlink) are behind the write isolation gate: argv
 * shape `milestone <project> <op>` is matched on the SUB-OP, not on the project reference.
 * Without isolation env every write sub-op exits with ISOLATION_REQUIRED and creates no DB in the
 * default dir; with an isolated TODO_DB_DIR the same sub-ops pass; `milestone <project> list` (a
 * read) stays unlocked. Each case spawns node cli/pickdone.js with the isolation vars stripped.
 * Run: node --test tests/unit/cli/milestone-isolation-gate.test.mjs
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const CLI = fileURLToPath(new URL('../../../cli/pickdone.js', import.meta.url))
/** Child env with every isolation var stripped — simulates a bare CLI invocation */
const bareEnv = () => {
  const env = { ...process.env }
  delete env.TODO_DB_DIR
  delete env.TODO_USER_DATA_DIR
  return env
}
const runCli = (args, env) => new Promise(resolve => {
  execFile(process.execPath, [CLI, ...args], { env, timeout: 90000 }, (err, stdout, stderr) =>
    resolve({ code: err ? (err.code ?? 1) : 0, stdout, stderr }))
})

const WRITE_SUBOPS = [
  ['add', ['title-one', '2026-12-01']],
  ['rm', ['1']],
  ['link', ['some-task-ref']],
  ['unlink', ['some-task-ref']]
]

test('milestone write sub-ops without isolation env: gated — no default-dir DB is created', async () => {
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-milestone-gate-'))
  const env = bareEnv(); env.APPDATA = fake
  for (const [sub, rest] of WRITE_SUBOPS) {
    const r = await runCli(['milestone', 'some-project', sub, ...rest], env)
    assert.equal(r.code, 1, `milestone some-project ${sub}`)
    assert.match(r.stderr, /ISOLATION_REQUIRED/, `milestone some-project ${sub}`)
    assert.match(r.stderr, /--yes-i-know/, `milestone some-project ${sub}`)
  }
  assert.ok(!fs.existsSync(path.join(fake, 'pickdone', 'todos.db')), 'no DB created in the default dir')
})

test('milestone write sub-ops with an isolated TODO_DB_DIR: past the gate (not ISOLATION_REQUIRED)', async () => {
  const iso = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-milestone-gate-ok-'))
  const env = bareEnv(); env.TODO_DB_DIR = iso
  for (const [sub, rest] of WRITE_SUBOPS) {
    const r = await runCli(['milestone', 'no-such-project', sub, ...rest], env)
    assert.ok(!/ISOLATION_REQUIRED/.test(r.stderr), `milestone no-such-project ${sub} must not be gate-blocked`)
  }
  // An isolated-dir run really initialized the DB there — the write path was reached.
  assert.ok(fs.existsSync(path.join(iso, 'todos.db')), 'isolated todos.db created (gate passed)')
})

test('milestone list (a read) stays unlocked', async () => {
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-milestone-gate-read-'))
  const env = bareEnv(); env.APPDATA = fake
  const r = await runCli(['milestone', 'some-project', 'list'], env)
  assert.ok(!/ISOLATION_REQUIRED/.test(r.stderr), 'milestone list must not be gated')
})
