/** W94 F4 regression: the commit-stage pool budget (--max-files) must ride ONLY genuinely
 *  scoped runs. On a 'full' scope verdict (unmapped surface / unreadable change set) the
 *  run IS the ~983-file core tier; forwarding the 60-file budget there made run-all print
 *  DEFERRED and exit 0 — the push gate went GREEN with ZERO tests run (the W93-F4 outcome
 *  recurring on the wide fallback path).
 *  Behavioral: exercises the pure budget gate (forwardsCommitBudget in
 *  cli/check-test-scope.cjs) that check-test-summary consults before assembling run-all's
 *  args — verdict-labeled, no source regex, no tier spawn.
 * Run: node --test tests/unit/cli/wide-scope-budget-not-forwarded.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)

const { forwardsCommitBudget } = require('../../../cli/check-test-scope.cjs')

test('a FULL scope verdict never forwards the commit budget (wide tier must actually run)', () => {
  assert.equal(forwardsCommitBudget({ maxFiles: '60', withCoverage: false, verdict: 'full' }), false)
})

test('a SCOPED verdict forwards the budget (the commit-speed contract is preserved)', () => {
  assert.equal(forwardsCommitBudget({ maxFiles: '60', withCoverage: false, verdict: 'scoped' }), true)
})

test('no budget requested, or a coverage run: never forwarded regardless of verdict', () => {
  assert.equal(forwardsCommitBudget({ maxFiles: undefined, withCoverage: false, verdict: 'scoped' }), false)
  assert.equal(forwardsCommitBudget({ maxFiles: '60', withCoverage: true, verdict: 'scoped' }), false)
  assert.equal(forwardsCommitBudget({ maxFiles: '60', withCoverage: true, verdict: 'full' }), false)
})
