/**
 * run-all composed-TAP skip counting: a PASSING test whose NAME quotes a skip directive must
 * not be counted as a skipped test point.
 *
 * 2026-12-06 owner session: node:test escapes a literal '#' in a test name as `\#`. The composed
 * path (taken whenever a file needs the flake retry) counted skip directives with a pattern that
 * matched the escaped form too, so `f4\#7 … emits a pool-total `\# skip N` …` — green — pushed the
 * skip ratchet to "# skipped = 1 > baseline 0" and blocked the push. Only runs that happened to
 * retry a file took that path, which is why it looked random.
 *
 * Run: node --test tests/unit/meta/run-all-skip-directive.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const src = readFileSync(path.join(ROOT, 'tests/run-all.mjs'), 'utf8')

/** The runner declares the pattern as a regex literal; evaluate that exact literal. */
function directivePattern () {
  const m = /const SKIP_DIRECTIVE = (\/.*\/)\r?\n/.exec(src)
  assert.ok(m, 'run-all.mjs must keep the SKIP_DIRECTIVE regex literal (this test evaluates it)')
  return eval(m[1])
}

test('a real skip directive on a test point line is counted', () => {
  const re = directivePattern()
  assert.ok(re.test('    ok 4 - live PowerShell probe (win32 only) # SKIP'))
  assert.ok(re.test('    ok 4 - live probe # skip no PS on this box'))
  assert.ok(re.test('    not ok 7 - flaky thing # SKIP'))
})

test('a passing test whose NAME quotes the directive (escaped as \\#) is NOT a skip', () => {
  const re = directivePattern()
  assert.ok(!re.test('    ok 573 - f4\\#7 shared pool emits a pool-total `\\# skip N` and closes its log fds'))
  assert.ok(!re.test('    ok 391 - \\#2 SKIP note: clearTodoDate keeps the App-exact shape'))
})

test('diagnostic lines are never test points', () => {
  const re = directivePattern()
  assert.ok(!re.test('# Subtest: something # SKIP'))
  assert.ok(!re.test('  # peer watermarks persist SKIPPED — live value seeded from a failed read'))
  assert.ok(!re.test('  ok 12 - plain pass'))
})
