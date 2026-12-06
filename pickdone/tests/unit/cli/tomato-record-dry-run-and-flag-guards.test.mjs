/**
 * W89 F2 regression: tomato record destructive/ambiguous flag handling.
 *   1. [P2] `tomato record rm|fix --dry-run` silently ignored the flag and irreversibly mutated —
 *      both sub-ops now emit a read-only preview (lib.resolveRecord) and write nothing.
 *   2. [P3] `tomato list --task` (bare, parsed true) silently dropped the filter — now USAGE.
 *   3. [P3] lib.recordFix with BOTH --task and --free silently applied free and ignored task —
 *      now a USAGE error (loud-warn convention).
 *
 * Run: node --test tests/unit/cli/tomato-record-dry-run-and-flag-guards.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(HERE, '..', '..', '..')
const CLI = path.join(ROOT, 'cli', 'pickdone.js')

// Pin the isolated tmp DB BEFORE the first lib require (db.js caches its dir at init)
process.env.TODO_DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'w89-f2-tomato-'))
process.env.TODO_USER_DATA_DIR = process.env.TODO_DB_DIR
const require_ = createRequire(import.meta.url)
const db = require_(path.join(ROOT, 'src/main/db.js'))
db.init(process.env.TODO_DB_DIR)
const lib = require_(path.join(ROOT, 'cli', 'lib.js'))

const CHILD_TIMEOUT_MS = 120000

function runCli (dir, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, TODO_DB_DIR: dir }, stdio: ['ignore', 'pipe', 'pipe'],
    })
    const out = []
    const err = []
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { child.kill('SIGKILL') } catch { /* already gone */ }
      reject(new Error(`CLI child timed out: ${args.join(' ')}`))
    }, CHILD_TIMEOUT_MS)
    child.stdout.on('data', d => out.push(d))
    child.stderr.on('data', d => err.push(d))
    child.on('error', e => { if (!settled) { settled = true; clearTimeout(timer); reject(e) } })
    child.on('close', (status) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ status, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') })
    })
  })
}

test('tomato record rm --dry-run previews read-only and does NOT remove the record', async () => {
  const rec = lib.backfillRecord({ content: 'W89 tomato dry 甲', date: '2026-11-20', at: '09:00', minutes: 25 })
  const r = await runCli(process.env.TODO_DB_DIR, ['tomato', 'record', 'rm', String(rec.tomatoId), '--dry-run', '--json'])
  assert.equal(r.status, 0, `expected exit 0 — stderr: ${r.stderr}`)
  const preview = JSON.parse(r.stdout)
  assert.equal(preview.data.dryRun, true)
  assert.equal(preview.data.would, 'remove focus record')
  assert.equal(preview.data.tomatoId, rec.tomatoId)
  // the record must still be there
  assert.equal(lib.resolveRecord(rec.tomatoId).tomatoId, rec.tomatoId)
})

test('tomato record fix --dry-run previews read-only and does NOT mutate the record', async () => {
  const rec = lib.backfillRecord({ content: 'W89 tomato dry 乙', date: '2026-11-20', at: '10:00', minutes: 25 })
  const r = await runCli(process.env.TODO_DB_DIR, ['tomato', 'record', 'fix', String(rec.tomatoId), '--minutes', '99', '--dry-run', '--json'])
  assert.equal(r.status, 0, `expected exit 0 — stderr: ${r.stderr}`)
  const preview = JSON.parse(r.stdout)
  assert.equal(preview.data.dryRun, true)
  assert.equal(preview.data.would, 'fix focus record')
  assert.equal(preview.data.current.focusDuration, 25, 'preview carries the CURRENT shape')
  assert.equal(lib.resolveRecord(rec.tomatoId).focusDuration, 25, 'dry must not have written 99')
})

test('tomato list --task (bare, parsed true) is a loud USAGE error, not a dropped filter', async () => {
  const r = await runCli(process.env.TODO_DB_DIR, ['tomato', 'list', '--task'])
  assert.equal(r.status, 1, `expected exit 1 — stdout: ${r.stdout}`)
  const e = JSON.parse(r.stderr)
  assert.equal(e.error, 'USAGE')
  assert.match(e.message, /--task/)
})

test('record fix rejects the contradictory --task + --free combination with USAGE', () => {
  const rec = lib.backfillRecord({ content: 'W89 tomato dry 丙', date: '2026-11-20', at: '11:00', minutes: 25 })
  assert.throws(
    () => lib.recordFix(rec.tomatoId, { task: 'W89 tomato dry 甲', free: true }),
    e => e.code === 'USAGE' && /mutually exclusive/.test(e.message)
  )
  // the record must be untouched after the rejection
  assert.equal(lib.resolveRecord(rec.tomatoId).focusTaskId, rec.focusTaskId ?? null)
})

test('record fix still accepts --free alone (non-contradictory use is unchanged)', () => {
  const rec = lib.backfillRecord({ content: 'W89 tomato dry 丁', date: '2026-11-20', at: '12:00', minutes: 25 })
  const { rec: after } = lib.recordFix(rec.tomatoId, { free: true })
  assert.equal(after.focusTaskId, null)
  assert.equal(after.focus, '')
})
