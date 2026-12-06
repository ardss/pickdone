/* W90 F2 (P1): `edit <t> --date none --reminder <time>` — the real path committed the reminder
   patch, then clearTodoDate zeroed reminderTime/offsets/extras: the command silently destroyed
   the reminder it just wrote while the dry-run preview claimed "explicit --reminder wins, same
   as the real path". Documented contract: an explicit --reminder wins — it must survive the
   date clear. Covers: reminder preserved across --date none (real write, JSON read-back);
   dry-run mirror shows the same shape; --date none WITHOUT --reminder still zeroes the old
   reminder (B3/B13 contract unchanged).
   Run: node --test tests/unit/cli/edit-reminder-survives-date-clear.test.mjs */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const CLI = fileURLToPath(new URL('../../../cli/pickdone.js', import.meta.url))
const REMINDER = '2026-12-05 09:30'

const runCli = (args, env) => new Promise(resolve => {
  execFile(process.execPath, [CLI, ...args], { env, timeout: 90000 }, (err, stdout, stderr) =>
    resolve({ code: err ? (err.code ?? 1) : 0, stdout, stderr }))
})
const isoEnv = () => {
  const iso = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-edit-rem-'))
  return { env: { ...process.env, TODO_DB_DIR: iso }, iso }
}
const lastJson = stdout => JSON.parse(stdout.slice(stdout.lastIndexOf('{\n  "ok"')))

test('edit --date none --reminder: reminder survives the date clear (real write)', async () => {
  const { env } = isoEnv()
  let r = await runCli(['add', 'remtask', '--date', 'today', '--json'], env)
  assert.equal(r.code, 0, r.stderr)
  const added = lastJson(r.stdout)
  const tid = added.data.taskId
  r = await runCli(['edit', tid, '--date', 'none', '--reminder', REMINDER, '--json'], env)
  assert.equal(r.code, 0, r.stderr)
  r = await runCli(['get', tid, '--json'], env)
  const t = lastJson(r.stdout).data
  assert.equal(t.todoTime, 0, 'date must be cleared (task back in the todo box)')
  assert.notEqual(t.reminderTime, 0, 'explicit --reminder must survive the --date none clear')
  assert.ok(t.reminderTime > 0, 'reminderTime must be a real timestamp, got ' + t.reminderTime)
})

test('dry-run mirror shows the same shape: date cleared AND reminder kept', async () => {
  const { env } = isoEnv()
  let r = await runCli(['add', 'remdry', '--date', 'today', '--json'], env)
  const tid = lastJson(r.stdout).data.taskId
  r = await runCli(['edit', tid, '--date', 'none', '--reminder', REMINDER, '--dry-run', '--json'], env)
  assert.equal(r.code, 0, r.stderr)
  const patch = lastJson(r.stdout).data.patch
  assert.equal(patch.todoTime, 0)
  assert.ok(patch.reminderTime > 0, 'dry preview must show the surviving reminder')
})

test('--date none without --reminder still zeroes an existing reminder (B3/B13 unchanged)', async () => {
  const { env } = isoEnv()
  let r = await runCli(['add', 'remkill', '--date', 'today', '--reminder', REMINDER, '--json'], env)
  const tid = lastJson(r.stdout).data.taskId
  r = await runCli(['get', tid, '--json'], env)
  assert.ok(lastJson(r.stdout).data.reminderTime > 0, 'setup: reminder present before the clear')
  r = await runCli(['edit', tid, '--date', 'none', '--json'], env)
  assert.equal(r.code, 0, r.stderr)
  r = await runCli(['get', tid, '--json'], env)
  const t = lastJson(r.stdout).data
  assert.equal(t.todoTime, 0)
  assert.equal(t.reminderTime, 0, 'reminders die with the date when no explicit --reminder is given')
})
