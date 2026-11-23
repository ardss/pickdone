/**
 * W79-F3 regression pin: the wave-test-name gate (cli/check-test-scope.cjs WAVE_TEST_NAME_RE)
 * covers the full observed wave vocabulary. The original alternation (w\d+|d\d+|round\d+|batch|
 * fix|maint|qc) missed the later shapes in the tree (f5-/f6-, pd20-, dw2-, j-audit-*, qa-*),
 * so newly ADDED files with those names were waved through.
 *
 * Also pins the non-retroactive contract: only ADDED ('A') entries are flagged — modified ('M')
 * or renamed ('R') existing wave files must never trip the gate.
 * Run: node --test tests/unit/gates/wave-name-vocabulary.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const scope = require(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../cli/check-test-scope.cjs'))

test('wave-name gate flags the full observed wave vocabulary as NEW test files', () => {
  const added = [
    'A\ttests/unit/w5-render.test.mjs',
    'A\ttests/unit/f5-chips.test.mjs',
    'A\ttests/unit/f6-anchor.test.mjs',
    'A\ttests/unit/pd20-scope.test.mjs',
    'A\ttests/unit/dw2-ledger.test.mjs',
    'A\ttests/unit/j-audit-helpers.test.mjs',
    'A\ttests/unit/qa-smoke.test.mjs',
    'A\ttests/unit/w29-x.test.mjs',
    'A\ttests/unit/d17-y.test.mjs',
    'A\ttests/unit/round6-z.test.mjs',
    'A\ttests/unit/batch-clean.test.mjs',
    'A\ttests/unit/fix-typo.test.mjs',
    'A\ttests/unit/maint-deps.test.mjs',
    'A\ttests/unit/qc-pins.test.mjs',
  ]
  const got = scope.waveNameViolations(added)
  assert.equal(got.length, added.length, 'every wave-shaped NEW test file must be flagged: ' + got.join(', '))
})

test('wave-name gate does not flag descriptive names', () => {
  const ok = [
    'A\ttests/unit/cli/schema-manifest-anchor.test.mjs',
    'A\ttests/unit/gates/wave-name-vocabulary.test.mjs',
    'A\ttests/unit/store/todo-store.test.mjs',
    'A\trenderer/js/utils/format-date.js',
    'A\tfixating-on-nothing.test.mjs', // 'fix' requires the -/_ separator
    'A\tjson-utils.test.mjs', // bare 'j' requires the -/_ separator
    'A\tqat-tooling.test.mjs',
  ]
  assert.deepEqual(scope.waveNameViolations(ok), [])
})

test('wave-name gate is non-retroactive: only ADDED files are flagged, never M/R/D', () => {
  const modified = [
    'M\ttests/unit/w29-x.test.mjs',
    'R100\told/w5-a.test.mjs\ttests/unit/w5-a.test.mjs',
    'D\ttests/unit/f5-chips.test.mjs',
  ]
  assert.deepEqual(scope.waveNameViolations(modified), [],
    'existing wave files being modified/renamed are not this gate\'s job (Lane 5 cleanup)')
})
