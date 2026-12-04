/** W94 F4 regression: the retry-settle condition against a CORRUPT flake ledger. The old
 *  inline check answered [] (truthy) for a corrupt/non-array ledger, so every gate run
 *  with a damaged tests/.artifacts/flake-files.json paid the 30s settle before the retry —
 *  the healthy path (real ledger history) and the missing-file path correctly skip it.
 *  Behavioral: exercises tests/lib/flake-ledger.mjs (extracted from run-all) against real
 *  temp ledger files — no source regex.
 * Run: node --test tests/unit/cli/flake-ledger-corrupt-no-settle.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { hasFlakeLedgerHistory } from '../../lib/flake-ledger.mjs'

const dir = mkdtempSync(path.join(tmpdir(), 'pickdone-tests-flake-ledger-'))
const ledger = name => path.join(dir, name)
const write = (name, content) => writeFileSync(ledger(name), content)

const FAILED = [path.join('x', 'some-suite.test.mjs')]
const HEALTHY = JSON.stringify([{ at: '2026-12-05T00:00:00Z', absorbed: true, files: ['tests/unit/cli/some-suite.test.mjs'] }])

test('healthy ledger with a matching failed-file basename: TRUE (settle paid)', () => {
  write('healthy.json', HEALTHY)
  assert.equal(hasFlakeLedgerHistory(ledger('healthy.json'), FAILED), true)
})

test('healthy ledger without a basename match: FALSE (first-time failure settles nothing)', () => {
  assert.equal(hasFlakeLedgerHistory(ledger('healthy.json'), [path.join('x', 'never-seen.test.mjs')]), false)
})

test('CORRUPT ledger (truncated JSON): FALSE — no settle paid', () => {
  write('corrupt.json', HEALTHY.slice(0, 20))
  assert.equal(hasFlakeLedgerHistory(ledger('corrupt.json'), FAILED), false)
})

test('non-array ledger root (e.g. an object): FALSE — no settle paid', () => {
  write('object.json', JSON.stringify({ entries: HEALTHY }))
  assert.equal(hasFlakeLedgerHistory(ledger('object.json'), FAILED), false)
})

test('missing ledger file: FALSE', () => {
  assert.equal(hasFlakeLedgerHistory(ledger('does-not-exist.json'), FAILED), false)
})

test('malformed entries inside a healthy array are ignored, real hits still found', () => {
  write('mixed.json', JSON.stringify([
    { at: 'x' },
    null,
    { files: 'not-an-array' },
    { files: ['tests/unit/cli/some-suite.test.mjs'] },
  ]))
  assert.equal(hasFlakeLedgerHistory(ledger('mixed.json'), FAILED), true)
})

test('teardown', () => { rmSync(dir, { recursive: true, force: true }) })
