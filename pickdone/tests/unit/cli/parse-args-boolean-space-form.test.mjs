/**
 * W87-F2 fix 1 regression — cli-entry-helpers.cjs parseArgs: the space-form branch special-cased
 * only the ORIGINAL four boolean flags (--done/--undone/--no-date/--yes-i-know) while
 * BOOLEAN_FLAGS was widened to {done,undone,no-date,yes-i-know,all,yes,force,replace,folder}.
 * `--replace false` / `--folder false` / `--all false` stored the literal STRING 'false'
 * (truthy downstream — the W84-F2 bug class: `plan set --replace false` really cleared the old
 * chips, `category add --folder false` really created a folder) AND leaked a stray positional
 * ("unknown range false"). ALL BOOLEAN_FLAGS keys now coerce identically in the space and eq
 * forms; a bare flag never eats a real positional.
 * Run: node --test tests/unit/cli/parse-args-boolean-space-form.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const { parseArgs } = require_('../../../cli/cli-entry-helpers.cjs')

test('widened boolean flags coerce the space form to a real boolean (no stray positional)', () => {
  for (const [argv, key] of [
    [['--replace', 'false'], 'replace'],
    [['--folder', 'false'], 'folder'],
    [['--all', 'false'], 'all'],
    [['--yes', 'no'], 'yes'],
    [['--force', '0'], 'force'],
  ]) {
    const opts = parseArgs(argv)
    assert.equal(opts[key], false, `${argv.join(' ')} must coerce to boolean false`)
    assert.deepEqual(opts._, [], `${argv.join(' ')} must not leak a stray positional`)
  }
})

test('widened boolean flags coerce truthy vocabulary in the space form', () => {
  assert.equal(parseArgs(['--replace', 'true']).replace, true)
  assert.equal(parseArgs(['--all', 'yes']).all, true)
  assert.equal(parseArgs(['--force', '1']).force, true)
})

test('a bare boolean flag keeps its default and never eats a real positional', () => {
  const opts = parseArgs(['--all', 'somepath'])
  assert.equal(opts.all, true, 'bare --all stays true')
  assert.deepEqual(opts._, ['somepath'], 'a non-vocabulary next token stays a positional')
  const opts2 = parseArgs(['--yes'])
  assert.equal(opts2.yes, true)
})

test('the original four flags keep parity with the eq form (rename map + coercion)', () => {
  assert.equal(parseArgs(['--done', 'false']).done, false)
  assert.equal(parseArgs(['--done=false']).done, false)
  assert.equal(parseArgs(['--undone']).done, false, 'bare --undone means done=false')
  assert.equal(parseArgs(['--done']).done, true)
  assert.equal(parseArgs(['--no-date=false']).noDate, false, 'eq form applies the rename map')
  assert.equal(parseArgs(['--yes-i-know=true']).yesIKnow, true)
})

test('VALUE_KEYS are never interpreted and unknown keys keep the generic eq coercion', () => {
  assert.equal(parseArgs(['--estimate=0']).estimate, '0', '--estimate=0 stays the string "0"')
  assert.equal(parseArgs(['--limit=0']).limit, '0', 'non-manifest numeric keys keep their literal')
  assert.equal(parseArgs(['--novel-flag=false'])['novel-flag'], false, 'generic eq coercion still applies')
})
