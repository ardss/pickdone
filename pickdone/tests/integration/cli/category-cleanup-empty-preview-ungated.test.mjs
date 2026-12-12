/**
 * `category cleanup-empty` is dry-by-default: the pure-read preview (no --yes) passes the write
 * isolation gate ungated; `--yes` (the executing write) stays gated (TODO_DB_DIR / --yes-i-know).
 * Each case spawns node cli/pickdone.js with the isolation vars stripped from the child env.
 * The human-output wrapper (runCategoryCleanupEmpty in cli-entry-helpers.cjs) is driven directly
 * on a fake lib below: the --repoint normalization, the --json emit path and all four console
 * branches (no junk / junk listing / dry-run plan / executed summary + backup line).
 * Run: node --test tests/unit/cli/category-cleanup-empty-preview-ungated.test.mjs
 */

import { test } from 'vitest'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require_ = createRequire(import.meta.url)
const { runCategoryCleanupEmpty } = require_('../../../cli/cli-entry-helpers.cjs')

const CLI = fileURLToPath(new URL('../../../cli/pickdone.js', import.meta.url))
const runCli = (args, env) => new Promise(resolve => {
  execFile(process.execPath, [CLI, ...args], { env, timeout: 90000 }, (err, stdout, stderr) =>
    resolve({ code: err ? (err.code ?? 1) : 0, stdout, stderr }))
})
const bareEnv = () => {
  const env = { ...process.env }
  delete env.TODO_DB_DIR
  delete env.TODO_USER_DATA_DIR
  return env
}

test('category cleanup-empty preview (no --yes) passes the isolation gate (pure read)', async () => {
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-clean-empty-'))
  const env = bareEnv(); env.APPDATA = fake
  const r = await runCli(['category', 'cleanup-empty', '--json'], env)
  assert.equal(r.code, 0, 'preview must not be gated: ' + r.stderr)
  assert.ok(!/ISOLATION_REQUIRED/.test(r.stderr))
  const parsed = JSON.parse(r.stdout.slice(r.stdout.lastIndexOf('{\n  "ok"')))
  assert.equal(parsed.ok, true)
})

test('category cleanup-empty with --yes (real write) stays gated', async () => {
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-clean-empty-yes-'))
  const env = bareEnv(); env.APPDATA = fake
  const r = await runCli(['category', 'cleanup-empty', '--yes'], env)
  assert.equal(r.code, 1)
  assert.match(r.stderr, /ISOLATION_REQUIRED/)
  assert.match(r.stderr, /--yes-i-know/)
})

/* ---- runCategoryCleanupEmpty: the human-output wrapper, on a scripted lib result ---- */

/** Run the wrapper with a fake lib; capture console.log lines and what the lib received. */
function runWrapper (opts, result) {
  const lines = []
  const seen = []
  const fakeLib = { cleanupEmptyCategories: arg => { seen.push(arg); return result } }
  const origLog = console.log
  console.log = (...a) => lines.push(a.map(String).join(' '))
  try {
    runCategoryCleanupEmpty({ opts, lib: fakeLib, emit: r => lines.push('EMIT:' + JSON.stringify(r)) })
  } finally {
    console.log = origLog
  }
  return { lines, seen }
}

test('runCategoryCleanupEmpty normalizes --repoint (bare flag -> undefined) and passes yes through', () => {
  const result = { junk: [], taskCount: 0, targetId: 0, dryRun: true }
  const bare = runWrapper({ _: ['cleanup-empty'], repoint: true }, result)
  assert.deepEqual(bare.seen, [{ repoint: undefined, yes: false }], 'a bare --repoint carries no value')
  const valued = runWrapper({ _: ['cleanup-empty'], repoint: 'work', yes: true }, result)
  assert.deepEqual(valued.seen, [{ repoint: 'work', yes: true }])
})

test('runCategoryCleanupEmpty --json emits the lib result verbatim instead of printing', () => {
  const result = { junk: [{ id: 7, name: ' ' }], taskCount: 1, targetId: 0, dryRun: true, extra: 'kept' }
  const { lines } = runWrapper({ _: ['cleanup-empty'], json: true }, result)
  assert.equal(lines.length, 1)
  assert.equal(lines[0], 'EMIT:' + JSON.stringify(result), 'the JSON path emits the object untouched — one judgment path')
})

test('runCategoryCleanupEmpty prints "nothing to clean" for an empty junk list', () => {
  const { lines } = runWrapper({ _: ['cleanup-empty'] }, { junk: [], taskCount: 0, targetId: 0, dryRun: true })
  assert.deepEqual(lines, ['no empty/whitespace-named categories — nothing to clean'])
})

test('runCategoryCleanupEmpty dry-run lists the junk rows and the re-point plan', () => {
  const { lines } = runWrapper({ _: ['cleanup-empty'] },
    { junk: [{ id: 7, name: '   ' }, { id: 9, name: null }], taskCount: 2, targetId: 0, dryRun: true })
  assert.deepEqual(lines, [
    'empty/whitespace-named categories:',
    '  7\t"   "',
    '  9\t""',
    '= dry run: would re-point 2 task(s) → 0 (unfiled) and tombstone 2 category row(s). Re-run with --yes to execute.'
  ], 'a null category name renders as an empty quoted string')
})

test('runCategoryCleanupEmpty executed form reports the re-point, the tombstones and the backup file', () => {
  const { lines } = runWrapper({ _: ['cleanup-empty'], yes: true },
    { junk: [{ id: 7, name: ' ' }], taskCount: 3, targetId: 5, backupFile: '/backup/cat-cleanup-empty-1.json' })
  assert.deepEqual(lines, [
    'empty/whitespace-named categories:',
    '  7\t" "',
    '✓ re-pointed 3 task(s) → 5, tombstoned 1 empty category row(s)',
    '  backup: /backup/cat-cleanup-empty-1.json'
  ], 'a real targetId prints as the id (the dry-run case above shows the 0/unfiled wording)')
})

test('runCategoryCleanupEmpty executed form omits the backup line when no backup file exists', () => {
  const { lines } = runWrapper({ _: ['cleanup-empty'], yes: true },
    { junk: [{ id: 3, name: '' }], taskCount: 1, targetId: 0 })
  assert.deepEqual(lines, [
    'empty/whitespace-named categories:',
    '  3\t""',
    '✓ re-pointed 1 task(s) → 0 (unfiled), tombstoned 1 empty category row(s)'
  ], 'no backupFile in the result → no backup line')
})
