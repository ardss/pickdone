/* W96 F3 regression suite: gate/hook/lib fix wave.
 * Covers:
 *   1. check-version-consistency --staged falls back to the HEAD blob (never the worktree
 *      file) when a manifest is not staged — exercised via real git blob plumbing in a
 *      temp fixture repo running a copy of the gate script.
 *   2. pre-push collect_push_ranges() collects ALL resolvable branch refs (the old loop
 *      broke after the first), skips deletes and non-branch refs — exercised by sourcing
 *      the hook with PRE_PUSH_LIB_ONLY=1 and a stubbed `git` on PATH.
 *   3. tests/run-all.mjs: --max-files=0 is invalid USAGE (exit 1, no silent ignore); the
 *      deferred "equivalent command" reproduces the actual tier resolution (no invented
 *      --tier=core for tier-less runs).
 *   4. parseDate: bare 13-digit timestamps keep working; sign-prefixed digit soup is a
 *      USAGE-class error (no pre-1970 parsing, no collision with the +3d offset family).
 *   5. addTodo: a repeat twin sitting in the recycle bin now throws DUPLICATE_IN_RECYCLE_BIN
 *      instead of returning null (which importEvents dereferenced → TypeError, and its catch
 *      mis-reported as "could NOT be rolled back"); the live-twin dedupe still returns the
 *      existing row.
 * Run: node --test tests/unit/cli/gates-w96.test.mjs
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
  const fx = fs.mkdtempSync(path.join(os.tmpdir(), 'w96-vergate-'))
  const app = path.join(fx, 'pickdone')
  fs.mkdirSync(path.join(app, 'cli'), { recursive: true })
  // Copy of the real gate script: the script anchors REPO_ROOT at its own __dirname/..,
  // so running the copy inside the fixture repo points the blob plumbing at the fixture.
  fs.copyFileSync(path.join(ROOT, 'cli', 'check-version-consistency.cjs'), path.join(app, 'cli', 'check-version-consistency.cjs'))
  const manifest = v => JSON.stringify({ version: v, packages: { '': { version: v } } })
  fs.writeFileSync(path.join(app, 'package.json'), manifest('1.0.0'))
  fs.writeFileSync(path.join(app, 'package-lock.json'), manifest('1.0.0'))
  GIT(['init', '--quiet'], fx)
  GIT(['-c', 'user.email=w96@test', '-c', 'user.name=w96', 'add', '.'], fx)
  GIT(['-c', 'user.email=w96@test', '-c', 'user.name=w96', 'commit', '--quiet', '-m', 'init'], fx)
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
    // worktree lock to the NEW version (the "already fixed in worktree" false-green setup —
    // the old code read exactly this worktree file and passed).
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

/* ---------- 2. pre-push collect_push_ranges ---------- */

const runCollectRanges = stdin => {
  // Stub `git` as a shell FUNCTION (defined before the hook is sourced — function lookup
  // beats PATH and avoids Windows env quirks): `rev-parse --verify --quiet <ref>` resolves
  // refs containing "RESOLV" and rejects everything else; --show-toplevel echoes a
  // placeholder (the seam returns before the cd, kept total in case of reordering).
  const script =
    'git() {\n' +
    '  last=""\n  for a in "$@"; do last="$a"; done\n' +
    '  case "$*" in\n' +
    '    *"--show-toplevel"*) echo "/tmp/w96-stub-root"; return 0 ;;\n' +
    '    *rev-parse*) case "$last" in *RESOLV*) return 0 ;; *) return 1 ;; esac ;;\n' +
    '  esac\n  return 0\n' +
    '}\n' +
    '. "' + path.join(ROOT, '.githooks', 'pre-push').replace(/\\/g, '/') + '"\n' +
    'collect_push_ranges <<\'W96EOF\'\n' + stdin + '\nW96EOF\n'
  const r = spawnSync('sh', ['-c', script], { encoding: 'utf8', env: { ...process.env, PRE_PUSH_LIB_ONLY: '1' } })
  return { status: r.status, out: (r.stdout || '').trim(), stderr: r.stderr }
}

const ZERO = '0000000000000000000000000000000000000000'

test('collect_push_ranges: single resolvable branch ref yields exactly that range (W93 behavior kept)', () => {
  const r = // real pre-push stdin is four fields: <local ref> <local sha> <remote ref> <remote sha>
  runCollectRanges('refs/heads/main NEWAAA refs/heads/main RESOLV-OLD')
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.out, 'RESOLV-OLD..NEWAAA')
})

test('collect_push_ranges: ALL resolvable branch refs are collected — the loop no longer breaks after the first', () => {
  const r = runCollectRanges([
    'refs/heads/main NEW1AAA refs/heads/main RESOLV-OLD1',
    'refs/heads/feature/x NEW2AAA refs/heads/feature/x RESOLV-OLD2'
  ].join('\n'))
  assert.equal(r.status, 0, r.stderr)
  const ranges = r.out.trim().split(' ').filter(Boolean)
  assert.ok(ranges.includes('RESOLV-OLD1..NEW1AAA'), 'first ref range present')
  assert.ok(ranges.includes('RESOLV-OLD2..NEW2AAA'), 'SECOND ref range present (the W96 defect: it used to be dropped)')
  assert.equal(ranges.length, 2, 'exactly the two ranges')
})

test('collect_push_ranges: deletes (zero newrev) are skipped; tags count; unresolvable oldrev falls back to @{u}', () => {
  const r = runCollectRanges([
    'refs/heads/deleted-branch ' + ZERO + ' refs/heads/deleted-branch RESOLV-OLD1',
    'refs/tags/v9.9 NEW2AAA refs/tags/v9.9 RESOLV-OLD2',
    'refs/heads/new-branch NEW3AAA refs/heads/new-branch ' + ZERO,
    'refs/heads/dev NEW4AAA refs/heads/dev RESOLV-OLD4'
  ].join('\n'))
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.out.trim(), 'RESOLV-OLD2..NEW2AAA @{u}..NEW3AAA RESOLV-OLD4..NEW4AAA')
})

/* 2026-12-05 owner report ("改一行也要跑全量"): the loop read three fields, so the "old" end of
   the range was the local ref NAME and every push compared the branch with its own new tip — an
   empty diff, and the scoping stage fell wide to the full core tier every time. With the real
   four-field stdin the old end must be the REMOTE sha. */
test('collect_push_ranges: the range runs from the remote sha to the local sha, never branch..tip', () => {
  const r = runCollectRanges('refs/heads/feat/x LOCALSHA refs/heads/feat/x RESOLV-REMOTE')
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.out.trim(), 'RESOLV-REMOTE..LOCALSHA')
  assert.ok(!/feat\/x\.\./.test(r.out), 'a ref name must never be the start of the range')
})

/* ---------- 3. run-all: --max-files=0 USAGE + faithful deferred command ---------- */

const runRunAll = args => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tests', 'run-all.mjs'), ...args], { cwd: ROOT, encoding: 'utf8' })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}

test('run-all: --max-files=0 is invalid USAGE (exit 1), never a silently ignored cap', () => {
  const r = runRunAll(['--max-files=0'])
  assert.equal(r.status, 1, 'exit code must be 1, got ' + r.status)
  assert.match(r.stderr, /USAGE/, 'stderr must name the USAGE problem')
  assert.match(r.stderr, /--max-files=0/)
  assert.ok(!/DEFERRED/.test(r.stdout), 'a zero cap must not defer (run) — it must be rejected outright')
})

test('run-all: tier-less deferral reproduces the selection WITHOUT inventing --tier=core (deep files selected via --dirs stay in)', () => {
  const r = runRunAll(['--dirs=tests/unit/cli', '--max-files=1'])
  assert.equal(r.status, 0, 'deferral exits 0 (stderr: ' + r.stderr + ')')
  assert.match(r.stdout, /# DEFERRED \d+ files/, 'the machine-readable deferral marker is emitted')
  assert.match(r.stderr, /等价命令：node tests\/run-all\.mjs --dirs=tests\/unit\/cli\s*$/m,
    'equivalent command carries only the selectors actually passed: ' + r.stderr)
  assert.ok(!/等价命令：.*--tier=core/.test(r.stderr), 'a tier-less run must not be re-routed through --tier=core')
})

test('run-all: explicit --tier=core deferral keeps --tier=core in the equivalent command', () => {
  const r = runRunAll(['--suite=unit', '--tier=core', '--max-files=1'])
  assert.equal(r.status, 0, 'deferral exits 0 (stderr: ' + r.stderr + ')')
  assert.match(r.stderr, /等价命令：node tests\/run-all\.mjs --tier=core --suite=unit\s*$/m,
    'the actual tier is carried faithfully: ' + r.stderr)
})

/* ---------- 4. parseDate sign-prefixed timestamps ---------- */

const libDate = require_('../../../cli/lib-date.cjs')
class W96CliError extends Error {
  constructor (message, code) { super(message); this.code = code }
}
const parseDate = libDate({
  CliError: W96CliError,
  dayjs: require_('dayjs'),
  nlDate: { parseNaturalDate: () => null }
}).parseDate

test('parseDate: bare 13-digit ms timestamps keep working', () => {
  assert.equal(parseDate('1735689600000'), 1735689600000)
})

test('parseDate: sign-prefixed digit soup is a USAGE error — no pre-1970 parse, no +3d collision', () => {
  for (const bad of ['+1735689600000', '-1735689600000']) {
    assert.throws(() => parseDate(bad), e => e instanceof W96CliError && /cannot parse date/.test(e.message),
      bad + ' must be rejected, got no throw')
  }
})

test('parseDate: relative-offset family unaffected by the timestamp tightening', () => {
  const base = parseDate('2026-01-10', '2026-01-10')
  assert.equal(parseDate('+1d', '2026-01-10') - base, 86400000)
})

/* ---------- 5. addTodo recycle-bin twin ---------- */

const { isolatedTmpDir } = require_('../../../tests/lib/tmp-dir.mjs')
process.env.TODO_DB_DIR = isolatedTmpDir('todo-cli-w96-gates-')
const db = require_('../../../src/main/db.js')
const lib = require_('../../../cli/lib.js')
db.init(process.env.TODO_DB_DIR)

test('addTodo: a repeat twin in the recycle bin throws DUPLICATE_IN_RECYCLE_BIN instead of returning null', () => {
  const t = lib.addTodo({ content: 'w96 binned twin', repeatId: 'w96-rid-1', date: '2030-03-05' })
  assert.ok(t && t.taskId, 'first add creates a real row')
  lib.deleteTodo(t.taskId)
  assert.throws(
    () => lib.addTodo({ content: 'w96 binned twin', repeatId: 'w96-rid-1', date: '2030-03-05' }),
    e => e instanceof Error && e.code === 'DUPLICATE_IN_RECYCLE_BIN' && /recycle bin/.test(e.message),
    'the binned twin must block with a loud, coded error — never a silent null')
})

test('addTodo: the LIVE-twin renewal dedupe still returns the existing row (no false block)', () => {
  const first = lib.addTodo({ content: 'w96 live twin', repeatId: 'w96-rid-2', date: '2030-04-05' })
  const second = lib.addTodo({ content: 'w96 live twin', repeatId: 'w96-rid-2', date: '2030-04-05' })
  assert.equal(second.taskId, first.taskId, 'the existing instance is returned idempotently')
})
