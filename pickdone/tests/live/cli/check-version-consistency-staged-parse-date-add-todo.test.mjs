/* Behaviour pinned here:
 *   1. check-version-consistency --staged pairs the staged manifest against the HEAD blob
 *      (never the worktree file) when the other manifest is not staged; full mode reads the
 *      worktree pair. Exercised with real git blob plumbing in a temp fixture repo that runs a
 *      copy of the script.
 *   2. parseDate: bare 13-digit ms timestamps parse; sign-prefixed digit soup is a USAGE-class
 *      error; the relative-offset family (+1d) is unaffected.
 *   3. addTodo: a repeat twin sitting in the recycle bin throws DUPLICATE_IN_RECYCLE_BIN; a live
 *      twin returns the existing row.
 * Run: node --test tests/unit/cli/check-version-consistency-staged-parse-date-add-todo.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const require_ = createRequire(import.meta.url)

/* ---------- 1. check-version-consistency --staged HEAD-blob fallback ---------- */

const GIT = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8' })

function makeVersionFixture () {
  const fx = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-version-check-'))
  const app = path.join(fx, 'pickdone')
  fs.mkdirSync(path.join(app, 'cli'), { recursive: true })
  // Copy of the real script: it anchors REPO_ROOT at its own __dirname/.., so running the copy
  // inside the fixture repo points the blob plumbing at the fixture.
  fs.copyFileSync(path.join(ROOT, 'cli', 'check-version-consistency.cjs'), path.join(app, 'cli', 'check-version-consistency.cjs'))
  const manifest = v => JSON.stringify({ version: v, packages: { '': { version: v } } })
  fs.writeFileSync(path.join(app, 'package.json'), manifest('1.0.0'))
  fs.writeFileSync(path.join(app, 'package-lock.json'), manifest('1.0.0'))
  GIT(['init', '--quiet'], fx)
  const ident = ['-c', 'user.email=fixture@test.invalid', '-c', 'user.name=fixture']
  GIT([...ident, 'add', '.'], fx)
  GIT([...ident, 'commit', '--quiet', '-m', 'init'], fx)
  return { fx, app, manifest }
}

const runGate = (app, args) => {
  const r = spawnSync(process.execPath, [path.join(app, 'cli', 'check-version-consistency.cjs'), ...args], { encoding: 'utf8' })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}

test('staged pkg + unstaged worktree lock: --staged must pair against the HEAD lock, not the worktree lock', () => {
  const { fx, app, manifest } = makeVersionFixture()
  try {
    // Stage a version bump of package.json; leave the lock OUT of the index, but edit the
    // worktree lock to the NEW version ("already fixed in worktree" false-green setup).
    fs.writeFileSync(path.join(app, 'package.json'), manifest('2.0.0'))
    fs.writeFileSync(path.join(app, 'package-lock.json'), manifest('2.0.0'))
    GIT(['add', 'pickdone/package.json'], fx)
    const r = runGate(app, ['--staged'])
    assert.equal(r.status, 1, '--staged must detect staged 2.0.0 vs HEAD lock 1.0.0 (stderr: ' + r.stderr + ')')
    assert.match(r.stderr, /1\.0\.0/, 'the mismatch names the HEAD lock version')
  } finally { fs.rmSync(fx, { recursive: true, force: true }) }
})

test('full (worktree) mode still reads the worktree files — consistent worktree passes even against a drifted HEAD', () => {
  const { fx, app, manifest } = makeVersionFixture()
  try {
    fs.writeFileSync(path.join(app, 'package.json'), manifest('2.0.0'))
    fs.writeFileSync(path.join(app, 'package-lock.json'), manifest('2.0.0'))
    const r = runGate(app, [])
    assert.equal(r.status, 0, 'full mode reads the worktree pair (stderr: ' + r.stderr + ')')
  } finally { fs.rmSync(fx, { recursive: true, force: true }) }
})

test('--staged passes when the staged pair is consistent (lock staged alongside pkg)', () => {
  const { fx, app, manifest } = makeVersionFixture()
  try {
    fs.writeFileSync(path.join(app, 'package.json'), manifest('2.0.0'))
    fs.writeFileSync(path.join(app, 'package-lock.json'), manifest('2.0.0'))
    GIT(['add', 'pickdone/package.json', 'pickdone/package-lock.json'], fx)
    const r = runGate(app, ['--staged'])
    assert.equal(r.status, 0, 'staged 2.0.0 vs staged 2.0.0 is consistent (stderr: ' + r.stderr + ')')
  } finally { fs.rmSync(fx, { recursive: true, force: true }) }
})

/* ---------- 2. parseDate sign-prefixed timestamps ---------- */

const libDate = require_('../../../cli/lib-date.cjs')
class FixtureCliError extends Error {
  constructor (message, code) { super(message); this.code = code }
}
const parseDate = libDate({
  CliError: FixtureCliError,
  dayjs: require_('dayjs'),
  nlDate: { parseNaturalDate: () => null }
}).parseDate

test('parseDate: bare 13-digit ms timestamps keep working', () => {
  assert.equal(parseDate('1735689600000'), 1735689600000)
})

test('parseDate: sign-prefixed digit soup is a USAGE error — no pre-1970 parse, no +3d collision', () => {
  for (const bad of ['+1735689600000', '-1735689600000']) {
    assert.throws(() => parseDate(bad), e => e instanceof FixtureCliError && /cannot parse date/.test(e.message),
      bad + ' must be rejected, got no throw')
  }
})

test('parseDate: relative-offset family unaffected by the timestamp tightening', () => {
  const base = parseDate('2026-01-10', '2026-01-10')
  assert.equal(parseDate('+1d', '2026-01-10') - base, 86400000)
})

/* ---------- 3. addTodo recycle-bin twin ---------- */

const { isolatedTmpDir } = require_('../../../tests/lib/tmp-dir.mjs')
process.env.TODO_DB_DIR = isolatedTmpDir('todo-cli-recycle-twin-')
const db = require_('../../../src/main/db.js')
const lib = require_('../../../cli/lib.js')
db.init(process.env.TODO_DB_DIR)

test('addTodo: a repeat twin in the recycle bin throws DUPLICATE_IN_RECYCLE_BIN instead of returning null', () => {
  const t = lib.addTodo({ content: 'binned twin', repeatId: 'binned-twin-rid-1', date: '2030-03-05' })
  assert.ok(t && t.taskId, 'first add creates a real row')
  lib.deleteTodo(t.taskId)
  assert.throws(
    () => lib.addTodo({ content: 'binned twin', repeatId: 'binned-twin-rid-1', date: '2030-03-05' }),
    e => e instanceof Error && e.code === 'DUPLICATE_IN_RECYCLE_BIN' && /recycle bin/.test(e.message),
    'the binned twin must block with a loud, coded error — never a silent null')
})

test('addTodo: the LIVE-twin renewal dedupe still returns the existing row (no false block)', () => {
  const first = lib.addTodo({ content: 'live twin', repeatId: 'live-twin-rid-2', date: '2030-04-05' })
  const second = lib.addTodo({ content: 'live twin', repeatId: 'live-twin-rid-2', date: '2030-04-05' })
  assert.equal(second.taskId, first.taskId, 'the existing instance is returned idempotently')
})
