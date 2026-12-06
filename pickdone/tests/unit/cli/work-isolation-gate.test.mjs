/* W80 F1: the gated-write isolation check for `work` compared opts._[0] (the TASK reference,
   per the worktaskId convention in cli/lib-work.cjs runWork) against the gated sub-op list —
   it never matched, so `work <taskId> add-episode/add-source/add-finding/add-decision` wrote
   the REAL user DB with no TODO_DB_DIR/--yes-i-know gate (W61 sibling-bypass class, second
   instance). Covers: every work write sub-op exits with ISOLATION_REQUIRED and creates no DB
   in the default dir; the same sub-ops pass the gate with an isolated TODO_DB_DIR; work reads
   (context/episodes/handoff) stay unlocked.
   Run: node --test tests/unit/cli/work-isolation-gate.test.mjs */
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

const WRITE_SUBOPS = ['add-episode', 'add-source', 'add-finding', 'add-decision']
const SUBOP_ARGS = {
  'add-episode': ['--goal', 'g', '--outcome', 'o'],
  'add-source': ['--provider', 'p', '--uri', 'u'],
  'add-finding': ['--statement', 's'],
  'add-decision': ['--choice', 'c']
}

test('work write sub-ops without isolation env: gated — no default-dir DB is created (W80 F1 adversarial round)', async () => {
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-work-gate-'))
  const env = bareEnv(); env.APPDATA = fake
  for (const sub of WRITE_SUBOPS) {
    const r = await runCli(['work', 'some-task-ref', sub, ...SUBOP_ARGS[sub]], env)
    assert.equal(r.code, 1, `work some-task-ref ${sub}`)
    assert.match(r.stderr, /ISOLATION_REQUIRED/, `work some-task-ref ${sub}`)
    assert.match(r.stderr, /--yes-i-know/, `work some-task-ref ${sub}`)
  }
  assert.ok(!fs.existsSync(path.join(fake, 'pickdone', 'todos.db')), 'no DB created in the default dir')
})

test('work write sub-ops with an isolated TODO_DB_DIR: past the gate (TASK_NOT_FOUND, not ISOLATION_REQUIRED)', async () => {
  const iso = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-work-gate-ok-'))
  const env = bareEnv(); env.TODO_DB_DIR = iso
  for (const sub of WRITE_SUBOPS) {
    const r = await runCli(['work', 'no-such-task', sub, ...SUBOP_ARGS[sub]], env)
    assert.ok(!/ISOLATION_REQUIRED/.test(r.stderr), `work no-such-task ${sub} must not be gate-blocked`)
  }
  // An isolated-dir run really initialized the DB there — the write path was reached.
  assert.ok(fs.existsSync(path.join(iso, 'todos.db')), 'isolated todos.db created (gate passed)')
})

test('work read sub-commands stay unlocked (context/episodes/handoff are reads, not writes)', async () => {
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-work-gate-read-'))
  const env = bareEnv(); env.APPDATA = fake
  for (const sub of ['context', 'episodes', 'handoff']) {
    const r = await runCli(['work', 'some-task-ref', sub], env)
    assert.ok(!/ISOLATION_REQUIRED/.test(r.stderr), `work some-task-ref ${sub} must not be gated`)
  }
})
