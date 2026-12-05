/**
 * W89 F2 regression: `edit --dry-run` must mirror the real write for --priority and --date none.
 *   1. [P2] dry used `parseInt` raw for --priority while the real run validates range3(0-3) —
 *      an out-of-range priority previewed a patch the real run throws USAGE on (dry/real divergence).
 *   2. [P2] `--date none` dry preview emitted only todoTime=0 while the real clearTodoDate zeroes
 *      reminderTime/reminderOffsets/reminderExtra AND removes the anchored chips — the preview
 *      now mirrors the full shape plus a wouldClearChips note.
 *
 * Run: node --test tests/unit/cli/edit-dry-run-priority-range-and-date-clear-parity.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(HERE, '..', '..', '..')
const CLI = path.join(ROOT, 'cli', 'pickdone.js')

const CHILD_TIMEOUT_MS = 120000

function runCli (dir, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, TODO_DB_DIR: dir, TODO_USER_DATA_DIR: dir }, stdio: ['ignore', 'pipe', 'pipe'],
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

async function runJson (dir, args) {
  const [cmd, ...rest] = args
  const r = await runCli(dir, [cmd, '--json', ...rest])
  assert.equal(r.status, 0, `expected exit 0 for "${args.join(' ')}" — stderr: ${r.stderr}`)
  return JSON.parse(r.stdout)
}

// Isolated tmp DB pinned before the first CLI spawn (each child gets it via env)
const DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'w89-f2-edit-dry-'))

test('edit --dry-run --priority 9 fails USAGE exactly like the real run (range3 bound in dry)', async () => {
  const t = await runJson(DB_DIR, ['add', 'W89 dry priority 甲'])
  const r = await runCli(DB_DIR, ['edit', String(t.data.taskId || t.data.task?.taskId || t.data.id || t.data.target?.taskId), '--priority', '9', '--dry-run', '--json'])
  assert.equal(r.status, 1, `expected exit 1, got stdout: ${r.stdout}`)
  const e = JSON.parse(r.stderr)
  assert.equal(e.error, 'USAGE')
  assert.match(e.message, /0-3/)
})

test('edit --dry-run --priority 3 (without --important) still mirrors the important coupling', async () => {
  const t = await runJson(DB_DIR, ['add', 'W89 dry priority 乙'])
  const r = await runJson(DB_DIR, ['edit', String(t.data.taskId), '--priority', '3', '--dry-run'])
  const patch = r.data.patch
  assert.equal(patch.priority, 3)
  assert.equal(patch.important, 1, 'coupling derivation must survive the range3 change')
})

test('edit --dry-run --date none mirrors the full clearTodoDate shape (reminders zeroed + chips note)', async () => {
  const t = await runJson(DB_DIR, ['add', 'W89 dry dateclear 丙', '--date', '2026-11-20', '--reminder', '2026-11-20 09:00'])
  const r = await runJson(DB_DIR, ['edit', String(t.data.taskId), '--date', 'none', '--dry-run'])
  const patch = r.data.patch
  assert.equal(patch.todoTime, 0)
  assert.equal(patch.reminderTime, 0, 'real clearTodoDate zeroes reminderTime — preview must show it')
  assert.deepEqual(patch.reminderOffsets, [])
  assert.deepEqual(patch.reminderExtra, [])
  assert.equal(patch.wouldClearChips, true, 'real clear removes anchored chips — preview must note it')
})

test('edit --dry-run --date <real date> does not leak the clear shape (only todoTime set)', async () => {
  const t = await runJson(DB_DIR, ['add', 'W89 dry datekeep 丁'])
  const r = await runJson(DB_DIR, ['edit', String(t.data.taskId), '--date', '2026-11-21', '--dry-run'])
  const patch = r.data.patch
  assert.ok(patch.todoTime)
  assert.equal(patch.reminderTime, undefined)
  assert.equal(patch.wouldClearChips, undefined)
})
