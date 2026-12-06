/**
 * Regression (W95 maintenance wave) — run-all DEEP_FILES bare-name collision guard.
 * DEEP_FILES routes suites between the core/deep tiers by BARE FILENAME. Each entry now
 * carries its REGISTERED repo-relative path (mirroring EXCLUDE's W81-F4 shape): a NEW test
 * file reusing a reserved deep-pool basename in any other suite directory used to be
 * silently re-routed — it vanished from the --tier=core pool (run still green) AND from its
 * own tier slot. run-all now hard-reds naming the collision, unless the file sits at its
 * registered path.
 * Run: node --test tests/unit/cli/run-all-deep-files-collision-guard.test.mjs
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

/** Build a sandbox appRoot with tests/ fixtures and run the REAL run-all inside it. */
function runAllInSandbox (name, fixtures, extraArgs = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `run-all-deep-collision-${name}-`))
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

test('deep-pool collision guard hard-reds when a new file reuses a reserved deep-pool basename', () => {
  const r = runAllInSandbox('red', {
    // a normally-discoverable suite plus an impostor reusing adapter-live.test.mjs
    // (registered only at tests/unit/main/win-bind/adapter-live.test.mjs)
    'tests/unit/cli/ok.test.mjs': PASS,
    'tests/unit/cli/adapter-live.test.mjs': PASS,
  })
  assert.equal(r.status, 1, `collision must be a hard red, stdout=${r.stdout} stderr=${r.stderr}`)
  assert.match(r.stderr, /DEEP_FILES bare-name collision/)
  assert.match(r.stderr, /tests\/unit\/cli\/adapter-live\.test\.mjs/, 'the red must name the colliding path')
  assert.match(r.stderr, /registered only at tests\/unit\/main\/win-bind\/adapter-live\.test\.mjs/)
  // the colliding file must NOT have been silently run green
  assert.doesNotMatch(r.stdout, /# pass \d+/)
})

test('deep-pool collision guard stays silent when every deep name sits at its registered path', () => {
  const r = runAllInSandbox('green', { 'tests/unit/cli/ok.test.mjs': PASS })
  assert.equal(r.status, 0, `no collision => sandbox run must complete green, stderr=${r.stderr}`)
  assert.doesNotMatch(r.stderr, /DEEP_FILES bare-name collision/)
  assert.match(r.stdout, /# pass 1/)
})
