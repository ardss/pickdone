/**
 * Regression (2026-11-24 W81-F4) — two run-all gate fixes, driven as observable behavior
 * through GATE_META_APP_ROOT sandboxes (the injection point run-all itself documents):
 *   ① EXCLUDE bare-name collision guard: exclusion is by bare FILENAME across the whole
 *     pool, so a NEW test file reusing a reserved excluded name (e2e.test.mjs, j-*.test.mjs,
 *     ...) in any other suite directory used to be silently dropped from the run while every
 *     gate stayed green. run-all now hard-reds naming the collision, unless the file sits at
 *     its registered path.
 *   ② flake-retry extension coverage: the retry's failed-file extractor only accepted
 *     .test.mjs/.test.js, so the W31 .test.cjs suites failed pass1 without ever getting the
 *     targeted one-shot flake-retry pass (an instant unattributable red). Now the extractor
 *     tracks TEST_EXTS, and a failing .test.cjs file observably gets its retry pass.
 * Run: node --test tests/unit/cli/run-all-exclude-collision-guard.test.mjs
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
const FAIL_CJS = 'const t = require("node:test")\nt.test("sandbox boom", () => { throw new Error("boom") })\n'

/** Build a sandbox appRoot with tests/ fixtures and run the REAL run-all inside it. */
function runAllInSandbox (name, fixtures, extraArgs = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `run-all-collision-${name}-`))
  for (const [rel, content] of Object.entries(fixtures)) {
    const p = path.join(dir, rel)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, content)
  }
  // Strip NODE_TEST_CONTEXT: this spec itself runs under node --test; the marker leaking
  // into the runner child makes node:test skip every file (run-all documents this hazard).
  const env = { ...process.env, GATE_META_APP_ROOT: dir, TEST_CONCURRENCY: '1' }
  for (const k of Object.keys(env)) if (k === 'NODE_TEST_CONTEXT') delete env[k]
  const p = spawnSync(process.execPath, [RUN_ALL, ...extraArgs], {
    cwd: dir, encoding: 'utf8', timeout: 180000, env,
  })
  return { ...p, sandbox: dir }
}

test('collision guard hard-reds when a new file reuses a reserved excluded name', () => {
  const r = runAllInSandbox('red', {
    // a normally-discoverable suite plus a COLLIDING name in another suite dir
    'tests/unit/ok.test.mjs': PASS,
    'tests/integration/e2e.test.mjs': PASS, // reserved: registered only at tests/e2e.test.mjs
  })
  assert.equal(r.status, 1, `collision must be a hard red, stdout=${r.stdout}`)
  assert.match(r.stderr, /EXCLUDE bare-name collision/)
  assert.match(r.stderr, /tests\/integration\/e2e\.test\.mjs/, 'the red must name the colliding path')
  assert.match(r.stderr, /registered only at tests\/e2e\.test\.mjs/)
  // the colliding file must NOT have been silently run green
  assert.doesNotMatch(r.stdout, /# pass \d+/)
})

test('collision guard stays silent when every excluded name sits at its registered path', () => {
  const r = runAllInSandbox('green', { 'tests/unit/ok.test.mjs': PASS })
  assert.equal(r.status, 0, `no collision => sandbox run must complete green, stderr=${r.stderr}`)
  assert.doesNotMatch(r.stderr, /EXCLUDE bare-name collision/)
  assert.match(r.stdout, /# pass 1/)
})

test('a failing .test.cjs suite gets the targeted flake-retry pass (TEST_EXTS aligned)', () => {
  const r = runAllInSandbox('retry-cjs', { 'tests/unit/main/boom.test.cjs': FAIL_CJS })
  // The suite itself is genuinely broken, so the final verdict stays RED either way —
  // what this pins is the observable retry attempt: before the fix the .cjs filename was
  // invisible to the extractor and pass1 went red with NO retry pass at all.
  assert.equal(r.status, 1, 'a twice-failing file must stay red')
  assert.match(r.stderr, /flake-retry pass on just those files/)
  assert.match(r.stderr, /boom\.test\.cjs/, 'the retry list must name the .test.cjs file')
})
