/** W94 F4 regression: the push-time wave-name hard block must judge ONLY genuinely ADDED
 *  files. The old range path handed EVERY pushed-range file to waveNameViolations labeled
 *  'A', so a commit that merely EDITED or RENAMED a legacy wave-named test file was
 *  over-blocked at push time — violating the documented contract (check-test-scope.cjs
 *  WAVE block: "Modified/renamed EXISTING wave files are not touched by this rule").
 *  Behavioral: exercises the pure status filter (waveNameViolations) with real
 *  `git diff --name-status` line shapes ('A\t', 'M\t', 'R100\told\tnew') — no source regex,
 *  no git fixture needed for the status contract; the git-backed wrapper
 *  (rangeWaveViolations → rangeAddedNameStatus) feeds the SAME filter, --diff-filter=A.
 * Run: node --test tests/unit/cli/range-wave-block-added-only.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)

const { waveNameViolations, rangeAddedNameStatus, rangeWaveViolations } = require('../../../cli/check-test-scope.cjs')

test('waveNameViolations: MODIFIED existing wave-named test files are NOT flagged', () => {
  const entries = ['M\ttests/unit/cli/w29-maintenance-fixes.test.mjs', 'M\ttests/unit/cli/d11-cli-round-fixes.test.mjs']
  assert.deepEqual(waveNameViolations(entries), [])
})

test('waveNameViolations: RENAMED existing wave-named test files are NOT flagged', () => {
  const entries = ['R100\ttests/unit/cli/w29-old-name.test.mjs\ttests/unit/cli/w29-new-name.test.mjs']
  assert.deepEqual(waveNameViolations(entries), [])
})

test('waveNameViolations: ADDED wave-named test files ARE flagged (the real block target)', () => {
  const entries = ['A\ttests/unit/cli/w30-shiny-new.test.mjs']
  assert.deepEqual(waveNameViolations(entries), ['tests/unit/cli/w30-shiny-new.test.mjs'])
})

test('waveNameViolations: mixed ACMR range output flags ONLY the added wave-named file', () => {
  const entries = [
    'M\ttests/run-all.mjs',
    'A\ttests/unit/cli/legit-domain-behavior.test.mjs',
    'A\ttests/unit/cli/qa-99-snapshot.test.mjs',
    'M\ttests/unit/cli/w29-maintenance-fixes.test.mjs',
    'R88\ttests/unit/cli/f1-round-cli-fixes.test.mjs\ttests/unit/cli/f1-round-cli-fixes-renamed.test.mjs',
  ]
  assert.deepEqual(waveNameViolations(entries), ['tests/unit/cli/qa-99-snapshot.test.mjs'])
})

test('rangeAddedNameStatus: a nonsense range token yields null (fail-open to caller)', () => {
  assert.equal(rangeAddedNameStatus(null), null)
  assert.equal(rangeAddedNameStatus(''), null)
  assert.equal(rangeAddedNameStatus('bad range\nwith spaces'), null)
})

test('rangeWaveViolations on the real repo: an unresolvable range flags nothing', () => {
  assert.deepEqual(rangeWaveViolations('no-such-ref-w94f4..HEAD'), [])
})
