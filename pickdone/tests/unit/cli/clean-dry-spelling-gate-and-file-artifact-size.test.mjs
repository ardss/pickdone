/* W93 F4 regression — `clean` gate and file-artifact sizing:
 *   1. `pickdone clean --dry` was blocked by the isolation gate (ISOLATION_REQUIRED) even
 *      though it is a read-only preview: the gate checked only opts['dry-run'] while the
 *      clean case whitelists AND reads opts.dry. Both spellings pass the gate now.
 *   2. env-clean dirSize returned 0 for FILE targets (readdirSync ENOTDIR caught → 0), so
 *      stale file artifacts under tests/.artifacts always reported "0B".
 * Run: node --test tests/unit/cli/clean-dry-spelling-gate-and-file-artifact-size.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const PICKDONE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const CLI = path.join(PICKDONE_ROOT, 'cli', 'pickdone.js')
const require = createRequire(import.meta.url)

test('clean --dry (short spelling) passes the isolation gate — it is a read-only preview', () => {
  // No TODO_DB_DIR, no --yes-i-know: the old gate red-ed ISOLATION_REQUIRED here.
  const r = spawnSync(process.execPath, [CLI, 'clean', '--dry', '--json'], {
    cwd: PICKDONE_ROOT, encoding: 'utf8', timeout: 120000,
  })
  const combined = String(r.stdout || '') + String(r.stderr || '')
  assert.ok(!/ISOLATION_REQUIRED/.test(combined), 'the read-only preview must not demand a write-isolation dir')
  assert.equal(r.status, 0, 'exit 0, stderr: ' + r.stderr)
  const i = String(r.stdout || '').indexOf('{')
  const envelope = JSON.parse(String(r.stdout || '').slice(i)) // --json stdout is one pretty envelope
  assert.equal(envelope.ok, true)
  assert.ok(Array.isArray(envelope.data.list))
})

test('clean --dry-run (long spelling) still passes the gate too (no regression)', () => {
  const r = spawnSync(process.execPath, [CLI, 'clean', '--dry-run', '--json'], {
    cwd: PICKDONE_ROOT, encoding: 'utf8', timeout: 120000,
  })
  assert.equal(r.status, 0, String(r.stderr || ''))
})

test('clean without any dry flag and without --yes still demands confirmation (NEEDS_CONFIRM guard intact)', () => {
  // Needs a writable isolation dir? No — clean is confirm-gated BEFORE any write; use the
  // sandbox to be safe anyway.
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'clean-gate-'))
  const r = spawnSync(process.execPath, [CLI, 'clean', '--json'], {
    cwd: PICKDONE_ROOT, encoding: 'utf8', timeout: 60000,
    env: { ...process.env, TODO_DB_DIR: sandbox, YES_I_KNOW: undefined },
  })
  const errText = String(r.stderr || '')
  assert.notEqual(r.status, 0, 'bare clean without --yes must not execute')
  assert.ok(/NEEDS_CONFIRM/.test(errText))
})

test('dirSize reports real bytes for FILE artifacts (tests/.artifacts stale logs are files)', () => {
  const { collectTargets, dirSize, fmt } = require(path.join(PICKDONE_ROOT, 'cli', 'env-clean.js'))
  const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clean-filesize-'))
  const artifacts = path.join(appRoot, 'tests', '.artifacts')
  fs.mkdirSync(artifacts, { recursive: true })
  const stale = path.join(artifacts, 'stale-w93.log')
  fs.writeFileSync(stale, 'x'.repeat(2048))
  const old = new Date(Date.now() - 48 * 3600 * 1000) // > STALE_MS (12h)
  fs.utimesSync(stale, old, old)
  // collectTargets (uncapped, unlike cleanEnv's MAX_LIST display cap) must list the FILE entry
  const target = collectTargets({ appRoot }).find(t => String(t.p) === stale)
  assert.ok(target, 'the stale file artifact is collected as a target')
  assert.equal(dirSize(stale), 2048, 'dirSize stats the FILE directly — not a caught 0')
  assert.equal(fmt(2048), '2KB')
  assert.notEqual(fmt(dirSize(stale)), '0B')
})

test('findAppRoot resolves to the pickdone package root from the real tree', () => {
  const { findAppRoot } = require(path.join(PICKDONE_ROOT, 'cli', 'env-clean.js'))
  assert.equal(path.resolve(findAppRoot()), path.resolve(PICKDONE_ROOT))
})
