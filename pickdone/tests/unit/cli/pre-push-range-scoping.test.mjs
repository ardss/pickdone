/* W93 F4 regression: push-time tier-2 scoping. At pre-push the index is clean, so the old
 * `git diff --cached` source was always EMPTY — scopeFor([]) failed wide to 'full', run-all
 * hit the 60-file max and emitted "# DEFERRED N files" with exit 0: zero tests ran on every
 * clean push. The hook now passes the pushed commit range (--range=oldrev..newrev).
 * Behavioral: exercise the real CLI against the real repo history.
 * Run: node --test tests/unit/cli/pre-push-range-scoping.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const scopeCli = path.join(ROOT, 'cli', 'check-test-scope.cjs')

function runScopeCli (args) {
  const r = spawnSync(process.execPath, [scopeCli, ...args], { cwd: ROOT, encoding: 'utf8' })
  return { status: r.status, stdout: r.stdout }
}

test('check-test-scope --range=<pushed range> scopes from COMMIT HISTORY, not the empty staged set', () => {
  // HEAD~2..HEAD~1 is a real, wave-clean commit in this repo's history (the tip commit
  // legitimately trips the wave-name hard block — it historically ADDED wave-named tests,
  // which is the gate doing its job, not the scoping defect under test here).
  const r = runScopeCli(['--range=HEAD~2..HEAD~1'])
  assert.equal(r.status, 0, 'CLI exits 0: ' + r.stdout)
  const verdict = JSON.parse(r.stdout)
  assert.ok(['scoped', 'full', 'skip'].includes(verdict.verdict), 'a valid verdict is produced')
  // THE defect: the old pipeline always produced verdict 'full' with the EMPTY-STAGED reason
  // (git diff --cached empty at push) — i.e. scoping never actually looked at any change.
  assert.ok(!/no staged files readable/.test(verdict.reason),
    'the pushed range must produce a reason derived from real changed files, got: ' + verdict.reason)
  // W93 triage: the fail-wide reasons are change-set-derived too ('staged non-unit test:
  // <file> — fail wide' when the range touches a non-unit-test path like tests/run-all.mjs) —
  // accept any reason naming real content instead of the empty-staged fallback.
  assert.ok(/\d+ (staged )?code file|docs-only|unmapped|fail wide/.test(verdict.reason) || verdict.dirs.length > 0,
    'reason names the actual change set: ' + verdict.reason)
})

test('check-test-scope --range with an unresolvable ref FAILS WIDE (safe default preserved)', () => {
  const r = runScopeCli(['--range=no-such-ref-w93..HEAD'])
  assert.equal(r.status, 0)
  const verdict = JSON.parse(r.stdout)
  assert.equal(verdict.verdict, 'full', 'unresolvable range → full tier (fail wide)')
})

test('rangeFiles: invalid input returns null (caller fails wide), never throws or returns []', () => {
  const require_ = createRequire(import.meta.url)
  const { rangeFiles, rangeWaveViolations } = require_(path.join(ROOT, 'cli', 'check-test-scope.cjs'))
  assert.equal(rangeFiles(null), null)
  assert.equal(rangeFiles(''), null)
  assert.equal(rangeFiles('two words with spaces'), null)
  assert.equal(rangeWaveViolations('no-such-ref-w93..HEAD').length, 0, 'unresolvable range → no wave hits, scoping fails wide elsewhere')
})
