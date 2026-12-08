import test from 'node:test'
import assert from 'node:assert/strict'
import { parseTap, splitLocation } from '../../lib/tap.mjs'

const ok = (name, extra = '') => `ok 1 - ${name}\n  ---\n  duration_ms: 1\n  type: 'test'\n${extra}  ...\n`
const notOk = (name, body) => `not ok 2 - ${name}\n  ---\n${body}  ...\n`
const SUMMARY = '# tests 2\n# suites 0\n# pass 1\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 3\n'

test('counts come from the summary lines', () => {
  const r = parseTap(`TAP version 13\n${ok('a')}${SUMMARY}`)
  assert.deepEqual(r.total, { tests: 2, passed: 1, failed: 1, cancelled: 0, skipped: 0, todo: 0 })
  assert.deepEqual(r.failed, [])
})

test('a failing top-level test is reported with its file, line and error text', () => {
  const r = parseTap(`TAP version 13\n${notOk('breaks', [
    "  duration_ms: 1",
    "  type: 'test'",
    "  location: 'tests/unit/a.test.mjs:7:3'",
    "  failureType: 'testCodeFailure'",
    '  error: |-',
    '    expected 2, got 1',
    '    deeper line',
    '  code: \'ERR_ASSERTION\'',
    '  name: \'AssertionError\''
  ].join('\n'))}  ...`)
  assert.deepEqual(r.failed, [{ name: 'breaks', file: 'tests/unit/a.test.mjs', line: 7, column: 3, error: 'expected 2, got 1\ndeeper line' }])
})

test('a failing subtest is not listed on its own: its parent already carries the failure', () => {
  const r = parseTap(`TAP version 13\nnot ok 1 - file\n    not ok 1 - inner\n  ---\n  location: 'a.test.mjs:1:1'\n  ...\n`)
  assert.deepEqual(r.failed.map(f => f.name), ['file'])
})

test('a result without a location names the file itself', () => {
  const r = parseTap(`TAP version 13\nnot ok 1 - tests/unit/b.test.mjs\n  ---\n  duration_ms: 1\n  type: 'test'\n  ...\n`)
  assert.deepEqual(r.failed.map(f => f.file), ['tests/unit/b.test.mjs'])
})

test('a location keeps Windows drives and separators', () => {
  assert.deepEqual(splitLocation("'C:\\app\\tests\\a.test.mjs:12:5'"), { file: 'C:\\app\\tests\\a.test.mjs', line: 12, column: 5 })
  assert.deepEqual(splitLocation(''), { file: '', line: 0, column: 0 })
})
