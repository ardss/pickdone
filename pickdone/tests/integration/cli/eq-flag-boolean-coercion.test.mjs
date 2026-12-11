/**
 * parseArgs (cli/cli-entry-helpers.cjs) interprets the eq form `--flag=value` as a boolean within
 * a deliberate boundary: VALUE_KEYS are never interpreted; unknown keys read only exact lowercase
 * true/false; known boolean flags also accept 1/yes/0/no. `--replace=false` / `--folder=false` /
 * `--all=false` are real false values, so plan set appends and category add creates a category.
 * Isolated temp DB via TODO_DB_DIR; never touches real data.
 * Run: node --test tests/integration/cli/eq-flag-boolean-coercion.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import { isolatedTmpDir } from '../../support/tmp-dir.mjs'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-cli-eqflag-')
const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
const lib = require_('../../../cli/lib.js')
const { parseArgs } = require_('../../../cli/cli-entry-helpers.cjs')
const { runPlan } = require_('../../../cli/lib-schedule.cjs')
const { runCategory } = require_('../../../cli/lib-taxonomy.cjs')

db.init(process.env.TODO_DB_DIR)

test('eq form: false-ish values on boolean flags parse as boolean false', () => {
  assert.equal(parseArgs(['plan', 'set', 'x', '10:00', '--replace=false']).replace, false)
  assert.equal(parseArgs(['category', 'add', 'x', '--folder=false']).folder, false)
  assert.equal(parseArgs(['clean', '--all=false']).all, false)
  assert.equal(parseArgs(['x', '--yes-i-know=false']).yesIKnow, false)
})

test('eq form: true-ish values parse as boolean true; non-boolean strings pass through', () => {
  assert.equal(parseArgs(['x', '--replace=true']).replace, true)
  assert.equal(parseArgs(['x', '--folder=yes']).folder, true)
  assert.equal(parseArgs(['x', '--all=0']).all, false)
  // W87-F2 fix 1: the space form now routes ALL BOOLEAN_FLAGS through the same coercion as the
  // eq form — the old W69 string contract ('false' stored verbatim, truthy downstream) WAS the
  // W84-F2 bug class for the widened flag set, so `--replace false` is boolean false now.
  assert.equal(parseArgs(['x', '--replace', 'false']).replace, false)
  assert.equal(parseArgs(['x', '--reason=probably false']).reason, 'probably false')
})

test('eq form: VALUE_KEYS and numeric flags are never interpreted', () => {
  assert.equal(parseArgs(['task', 'add', 'x', '--estimate=0']).estimate, '0')
  assert.equal(parseArgs(['x', '--rest=0']).rest, '0')
  assert.equal(parseArgs(['x', '--status=none']).status, 'none')
  assert.equal(parseArgs(['tomato', 'list', '--limit=0']).limit, '0')
  assert.equal(parseArgs(['tomato', 'list', '--n=0']).n, '0')
})

test('plan set --replace=false appends a chip without clearing the old one', () => {
  const t = lib.addTodo({ content: 'W84eqflag plan' })
  lib.planSet(t.taskId, '09:00', {})
  const noop = () => {}
  runPlan({ opts: parseArgs(['set', String(t.taskId), '10:00', '--replace=false']), lib, emit: noop, okMsg: noop })
  const chips = lib.planList().tasks.find(x => x.taskId === t.taskId).chips
  assert.deepEqual(chips, ['09:00', '10:00'])
})

test('category add --folder=false creates a category, not a folder', () => {
  let captured = null
  const real = lib.addCategory.bind(lib)
  const spyLib = new Proxy(lib, { get: (o, k) => k === 'addCategory' ? (n, opt) => { captured = opt; return real(n, opt) } : o[k] })
  const noop = () => {}
  runCategory({ opts: parseArgs(['add', 'W84eqflagcat', '--folder=false']), lib: spyLib, emit: noop, emitNext: noop })
  assert.equal(captured.folder, false)
})
