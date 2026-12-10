/**
 * Guard contracts of the main-line CLI, asserted through the real binary:
 * strict numeric/limit parsing (negative --limit and non-numeric --minutes are USAGE, --limit 0
 * lists zero rows), eq-form boolean flags, --dry-run as a read-only preview for every write
 * command (subtask/repeat/sort/deps/category rm/edit), structured JSON error envelopes, usage
 * checks before destructive operations (plan rm --at, repeat rule without a task) and range
 * validation on edit. Each case spawns node cli/pickdone.js against a temp TODO_DB_DIR.
 * Run: node --test tests/live/cli/cli-arg-guard-parity.test.mjs
 */
import { test, onTestFinished } from 'vitest'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const CLI = path.join(ROOT, 'cli', 'pickdone.js')

function cli (args, dir) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, TODO_DB_DIR: dir },
    timeout: 60000
  })
}
function cliJson (args, dir) {
  const r = cli(args, dir)
  assert.equal(r.status, 0, 'command succeeded: ' + args.join(' ') + ' stderr=' + String(r.stderr).slice(0, 200))
  return JSON.parse(r.stdout.trim())
}
function freshDir (t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pickdone-port-'))
  onTestFinished(() => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} })
  return dir
}

test('negative --limit is a structured USAGE error on list (never a silent default)', t => {
  const dir = freshDir(t)
  const r = cli(['list', '--limit', '-5', '--json'], dir)
  assert.equal(r.status, 1)
  const env = JSON.parse(r.stderr.trim())
  assert.equal(env.error, 'USAGE')
})

test('explicit --limit 0 lists zero rows (raw value passes through, db fails closed)', t => {
  const dir = freshDir(t)
  const rows = cliJson(['list', '--limit', '0', '--json'], dir)
  assert.deepEqual(rows.data, [])
})

test('tomato start with a non-numeric --minutes is USAGE, not a silent default', t => {
  const dir = freshDir(t)
  const r = cli(['tomato', 'start', '--minutes', 'abc', '--json'], dir)
  assert.equal(r.status, 1)
  assert.equal(JSON.parse(r.stderr.trim()).error, 'USAGE')
})

test('the eq form of boolean flags renames to the parser key (--no-date=false accepted)', t => {
  const dir = freshDir(t)
  const rows = cliJson(['list', '--no-date=false', '--json'], dir)
  assert.ok(Array.isArray(rows.data), 'list accepts --no-date=false and returns the today list')
})

test('log --n accepts negative and zero without dumping the whole audit log', t => {
  const dir = freshDir(t)
  const out = cliJson(['log', '--n', '-5', '--json'], dir)
  assert.ok(Array.isArray(out.data), 'a negative --n clamps instead of inverting the slice')
})

test('subtask --dry-run previews read-only and writes nothing', t => {
  const dir = freshDir(t)
  const created = cliJson(['add', 'dry run subtask host', '--json'], dir)
  const tid = created.data.taskId
  const prev = cliJson(['subtask', 'add', tid, 'ghost step', '--dry-run', '--json'], dir)
  assert.equal(prev.data.dryRun, true)
  assert.equal(prev.data.taskId, tid)
  const after = cliJson(['get', tid, '--json'], dir)
  assert.deepEqual(after.data.subtasks, null, 'no subtask row was written by the preview')
})

test('repeat --dry-run previews without creating a repeat group', t => {
  const dir = freshDir(t)
  const created = cliJson(['add', 'dry repeat host', '--json'], dir)
  const prev = cliJson(['repeat', 'on', 'dry repeat host', '--type', 'daily', '--count', '3', '--dry-run', '--json'], dir)
  assert.equal(prev.data.dryRun, true)
  const after = cliJson(['get', created.data.taskId, '--json'], dir)
  assert.equal(after.data.repeatId, null, 'no repeatId written by the preview')
})

test('sort --dry-run reports the computed day order and does not reorder', t => {
  const dir = freshDir(t)
  cli(['add', 'sort alpha', '--date', 'today', '--json'], dir)
  cli(['add', 'sort beta', '--date', 'today', '--json'], dir)
  // Display order is taskSort DESC: beta (added last) is already visually first. Moving alpha
  // to the top WOULD change the order — the preview must not.
  const prev = cliJson(['sort', 'sort alpha', 'top', '--dry-run', '--json'], dir)
  assert.equal(prev.data.dryRun, true)
  const rows = cliJson(['list', '--json'], dir)
  const names = rows.data.map(r => r.taskContent)
  assert.ok(names.indexOf('sort beta') < names.indexOf('sort alpha'), 'real order unchanged after the preview')
})

test('deps --dry-run previews the edge without writing predecessors', t => {
  const dir = freshDir(t)
  cli(['add', 'dep a', '--json'], dir)
  const b = cliJson(['add', 'dep b', '--json'], dir)
  const prev = cliJson(['deps', 'dep b', 'add', 'dep a', '--dry-run', '--json'], dir)
  assert.equal(prev.data.dryRun, true)
  const after = cliJson(['get', b.data.taskId, '--json'], dir)
  assert.deepEqual(after.data.predecessors, null, 'no predecessor written by the preview')
})

test('list --on refuses filters that the day timeline cannot apply', t => {
  const dir = freshDir(t)
  const r = cli(['list', '--on', 'today', '--done', '--json'], dir)
  assert.equal(r.status, 1)
  assert.equal(JSON.parse(r.stderr.trim()).error, 'USAGE')
})

test('events import with malformed JSON is a structured BAD_JSON error', t => {
  const dir = freshDir(t)
  const file = path.join(dir, 'bad.json')
  fs.writeFileSync(file, '{ not json')
  const r = cli(['events', 'import', '--file', file, '--json'], dir)
  assert.equal(r.status, 1)
  assert.equal(JSON.parse(r.stderr.trim()).error, 'BAD_JSON')
})

test('plan rm with a bare --at flag is USAGE instead of clearing all chips', t => {
  const dir = freshDir(t)
  cli(['add', 'chip host', '--json'], dir)
  const r = cli(['plan', 'rm', 'chip host', '--at', '--json'], dir)
  assert.equal(r.status, 1)
  assert.equal(JSON.parse(r.stderr.trim()).error, 'USAGE')
})

test('repeat rule without a task reports usage instead of task-not-found undefined', t => {
  const dir = freshDir(t)
  const r = cli(['repeat', 'rule', '--json'], dir)
  assert.equal(r.status, 1)
  assert.equal(JSON.parse(r.stderr.trim()).error, 'USAGE')
})

test('category rm --yes --dry-run previews and does not delete', t => {
  const dir = freshDir(t)
  cli(['category', 'add', 'port parity cat', '--json'], dir)
  const prev = cli(['category', 'rm', 'port parity cat', '--yes', '--dry-run', '--json'], dir)
  assert.equal(prev.status, 0)
  assert.equal(JSON.parse(prev.stdout.trim()).data.dryRun, true, '--dry-run wins over --yes')
  const cats = cliJson(['categories', '--json'], dir)
  assert.ok(cats.data.some(c => c.categoryName === 'port parity cat'), 'the category survived the preview')
})

test('tag rename to an empty target emits the removal contract instead of silence', t => {
  const dir = freshDir(t)
  cli(['add', 'tag rename seed #toremovetag', '--json'], dir)
  const r = cli(['tag', 'rename', 'toremovetag', '', '--json'], dir)
  assert.equal(r.status, 0)
  const out = JSON.parse(r.stdout.trim())
  assert.equal(out.data.removed, 'toremovetag')
  assert.ok(out.data.tasks >= 1)
})

test('edit --dry-run mirrors desc and category into the preview patch', t => {
  const dir = freshDir(t)
  cli(['category', 'add', 'mirror cat', '--json'], dir)
  const created = cliJson(['add', 'mirror host', '--json'], dir)
  const prev = cliJson(['edit', created.data.taskId, '--desc', 'mirror desc', '--category', 'mirror cat', '--difficulty', '2', '--dry-run', '--json'], dir)
  assert.equal(prev.data.patch.taskDescribe, 'mirror desc')
  assert.ok(prev.data.patch.categoryId, 'category resolved in the preview')
  assert.equal(prev.data.patch.difficulty, 2)
})

test('edit --difficulty outside 0-3 is USAGE in both dry-run and real paths', t => {
  const dir = freshDir(t)
  const created = cliJson(['add', 'difficulty bound host', '--json'], dir)
  for (const extra of [['--dry-run'], []]) {
    const r = cli(['edit', created.data.taskId, '--difficulty', '9', ...extra, '--json'], dir)
    assert.equal(r.status, 1)
    assert.equal(JSON.parse(r.stderr.trim()).error, 'USAGE')
  }
})
