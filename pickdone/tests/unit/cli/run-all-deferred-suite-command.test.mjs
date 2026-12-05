/**
 * W87-F2 fix 3 regression — tests/run-all.mjs: the deferred "equivalent command" printed when
 * --max-files trips dropped the --suite filter, so the "equivalent" command actually ran a
 * DIFFERENT (usually much larger) pool than the one deferred. The printed command now
 * reconstructs --suite=<comma-joined selection>.
 * Run: node --test tests/unit/cli/run-all-deferred-suite-command.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PICKDONE = path.resolve(HERE, '..', '..', '..')
const RUN_ALL = path.join(PICKDONE, 'tests', 'run-all.mjs')
const PASS = 'import test from "node:test"\ntest("sandbox ok", () => {})\n'

function runAllInSandbox (name, fixtures, extraArgs = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `run-all-deferred-${name}-`))
  for (const [rel, content] of Object.entries(fixtures)) {
    const p = path.join(dir, rel)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, content)
  }
  const env = { ...process.env, GATE_META_APP_ROOT: dir, TEST_CONCURRENCY: '1' }
  for (const k of Object.keys(env)) if (k === 'NODE_TEST_CONTEXT') delete env[k]
  const p = spawnSync(process.execPath, [RUN_ALL, ...extraArgs], {
    cwd: dir, encoding: 'utf8', timeout: 180000, env,
  })
  return { ...p, sandbox: dir }
}

test('the deferred equivalent command keeps --suite= so it reproduces the actual selection', () => {
  const r = runAllInSandbox('suite', {
    'tests/unit/a.test.mjs': PASS,
    'tests/unit/b.test.mjs': PASS,
    'tests/integration/c.test.mjs': PASS,
  }, ['--suite=unit', '--max-files=1'])
  assert.equal(r.status, 0, `deferral must exit 0 green: stdout=${r.stdout} stderr=${r.stderr}`)
  assert.match(r.stdout, /# DEFERRED 2 files/, 'the unit pool (2 files) is what got deferred')
  const eqLine = (r.stderr || '').split('\n').find(l => l.includes('等价命令'))
  assert.ok(eqLine, 'an equivalent command line must be printed: ' + r.stderr)
  assert.match(eqLine, /--suite=unit\b/, 'the equivalent command must carry the --suite filter: ' + eqLine)
  assert.match(eqLine, /--tier=core/, 'the equivalent command names its (possibly narrowed) tier')
})

test('without --suite the printed command stays suite-free (no fabricated filter)', () => {
  const r = runAllInSandbox('nosuite', {
    'tests/unit/a.test.mjs': PASS,
    'tests/integration/c.test.mjs': PASS,
  }, ['--max-files=1'])
  assert.equal(r.status, 0)
  const eqLine = (r.stderr || '').split('\n').find(l => l.includes('等价命令'))
  assert.ok(eqLine)
  assert.doesNotMatch(eqLine, /--suite=/, 'no --suite was passed, none may be printed')
})
