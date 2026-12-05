/* W93 F4 regression: run-all's TAP block splitting must anchor each block's RESULT line
 * at ANY index, because real `node --test` blocks open with a '# Subtest: <name>'
 * prologue — block[0] is a COMMENT line, not the result. The three composition consumers
 * (keptNotOk, notOkInRetry, renumber) previously tested b[0] and were blinded: no-op
 * renumbering, keptNotOk/notOkInRetry always 0, the fail-closed `keptNotOk === 0` guard
 * bypassed (silent fake green on un-retried failures inside kept blocks).
 * Behavioral: exercises the extracted helpers (tests/lib/tap-blocks.mjs) against a
 * REAL-shaped TAP sample with '# Subtest:' prologues — no source regex.
 * Run: node --test tests/unit/cli/tap-blocks-split-with-subtest-prologues.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { splitTapBlocks, resultLine, isNotOkBlock, renumber } from '../../lib/tap-blocks.mjs'

// REAL-shaped node:test TAP: every top-level block is preceded by a '# Subtest:' prologue
// line that splitTapBlocks PREPENDS into the block; nested test points are indented.
const REAL_SHAPED_TAP = [
  'TAP version 13',
  '# Subtest: tests/unit/cli/alpha.test.mjs',
  'ok 1 - tests/unit/cli/alpha.test.mjs',
  '  ---',
  '  duration_ms: 12.3',
  '  ...',
  '# Subtest: tests/unit/cli/beta.test.mjs',
  'not ok 2 - tests/unit/cli/beta.test.mjs',
  '  ---',
  '  duration_ms: 4.5',
  '  ...',
  '# Subtest: tests/unit/cli/gamma.test.mjs',
  'ok 3 - tests/unit/cli/gamma.test.mjs',
  '  ---',
  '  duration_ms: 1.0',
  '  ...',
  '1..3',
  '# tests 3',
  '# pass 2',
  '# fail 1',
].join('\n')

test('splitTapBlocks: real-shaped blocks carry the # Subtest prologue at index 0 and the result line later', () => {
  const { blocks } = splitTapBlocks(REAL_SHAPED_TAP)
  assert.equal(blocks.length, 3)
  for (const b of blocks) {
    assert.match(b[0], /^# Subtest:/, 'block[0] is the prologue COMMENT line (real node:test shape)')
    assert.match(b[1], /^(?:not )?ok \d+/, 'the result line rides at index 1, after the prologue')
  }
})

test('isNotOkBlock: detects failure blocks whose result line is NOT at index 0 (prologue-shifted)', () => {
  const { blocks } = splitTapBlocks(REAL_SHAPED_TAP)
  assert.equal(blocks.filter(b => isNotOkBlock(b)).length, 1, 'exactly the beta block is not-ok')
  assert.equal(isNotOkBlock(blocks[0]), false)
  assert.equal(isNotOkBlock(blocks[1]), true)
})

test('resultLine: returns the non-indented (not )ok N line wherever it sits', () => {
  const { blocks } = splitTapBlocks(REAL_SHAPED_TAP)
  assert.match(resultLine(blocks[1]), /^not ok 2 /)
  assert.match(resultLine(blocks[2]), /^ok 3 /)
})

test('renumber: rewrites the ACTUAL result line (not the prologue) to 1..N', () => {
  const { blocks } = splitTapBlocks(REAL_SHAPED_TAP)
  const out = renumber(blocks)
  // prologue comment untouched
  assert.match(out[1][0], /^# Subtest:/)
  // result lines renumbered 1..3 in corpus order, keyword preserved
  assert.match(out[0][1], /^ok 1 /)
  assert.match(out[1][1], /^not ok 2 /)
  assert.match(out[2][1], /^ok 3 /)
  assert.doesNotMatch(out[1].join('\n'), /^# Subtest:.*\nok 1\b/m, 'prologue was never mistaken for the result line')
})

test('renumber is NOT a no-op on real-shaped blocks (W93 F4 bug class)', () => {
  const { blocks } = splitTapBlocks(REAL_SHAPED_TAP)
  const out = renumber([blocks[1], blocks[2], blocks[0]]) // reordered corpus
  assert.doesNotMatch(out[0][1], /^not ok 2 /, 'first block must be renumbered to 1')
  assert.match(out[0][1], /^not ok 1 /)
  assert.match(out[2][1], /^ok 3 /)
})

// W94 F4: a SECOND consecutive top-level '# Subtest:' line used to OVERWRITE the prologue
// array, silently dropping the first subtest's name from the block's provenance.
test('two consecutive top-level Subtest prologues BOTH survive into the next block', () => {
  const tap = [
    'TAP version 13',
    '# Subtest: tests/unit/cli/alpha.test.mjs',
    '# Subtest: tests/unit/cli/alpha.test.mjs > nested suite',
    'ok 1 - tests/unit/cli/alpha.test.mjs',
    '  ---',
    '  duration_ms: 1.0',
    '  ...',
    '# Subtest: tests/unit/cli/beta.test.mjs',
    'not ok 2 - tests/unit/cli/beta.test.mjs',
    '  ---',
    '  duration_ms: 2.0',
    '  ...',
    '1..2',
    '# tests 2',
    '# pass 1',
    '# fail 1',
  ].join('\n')
  const { blocks } = splitTapBlocks(tap)
  assert.equal(blocks.length, 2)
  // BOTH prologue lines of the first block are preserved, in order
  assert.equal(blocks[0][0], '# Subtest: tests/unit/cli/alpha.test.mjs')
  assert.equal(blocks[0][1], '# Subtest: tests/unit/cli/alpha.test.mjs > nested suite')
  assert.match(resultLine(blocks[0]), /^ok 1 /)
  // a single-prologue block is untouched by the append behavior
  assert.deepEqual(blocks[1], ['# Subtest: tests/unit/cli/beta.test.mjs', 'not ok 2 - tests/unit/cli/beta.test.mjs', '  ---', '  duration_ms: 2.0', '  ...'])
  assert.equal(isNotOkBlock(blocks[1]), true)
})
