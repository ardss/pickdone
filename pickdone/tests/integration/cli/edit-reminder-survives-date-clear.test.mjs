/**
 * `edit <t> --date none --reminder <time>`: an explicit --reminder wins and survives the date
 * clear (real write, JSON read-back; the dry-run mirror shows the same shape). `--date none`
 * WITHOUT --reminder still zeroes the old reminder.
 * Each CLI case spawns node cli/pickdone.js against a temp TODO_DB_DIR (never real data).
 * Run: node --test tests/unit/cli/edit-reminder-survives-date-clear.test.mjs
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
const { preserveReminderAcrossDateClear } = require_('../../../cli/cli-entry-helpers.cjs')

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

/* ---- preserveReminderAcrossDateClear (W90 F2): the re-apply step the real write path runs after
 * clearTodoDate, driven directly on a recorded fake lib so every guard branch is pinned ---- */

/** Fake lib that records patchTodo calls. */
function fakeLib () {
  const patches = []
  return { patches, patchTodo: (tid, patch, meta) => { patches.push({ tid, patch, meta }); return { taskId: tid, ...patch } } }
}

test('preserveReminderAcrossDateClear: only fires on a date clear WITH an explicit --reminder and reminder keys', () => {
  const R = 1760000000000
  const patch = { todoTime: 0, reminderTime: R, reminderOffsets: [10], reminderExtra: [] }
  // no date clear happened → nothing to preserve
  assert.equal(preserveReminderAcrossDateClear({ cleared: false, opts: { reminder: 'x' }, patch, lib: fakeLib(), tid: 'T1' }), null)
  // cleared, but no --reminder given → the clear stands alone
  assert.equal(preserveReminderAcrossDateClear({ cleared: true, opts: {}, patch, lib: fakeLib(), tid: 'T1' }), null)
  // cleared with --reminder, but the patch carries no reminder subset → nothing to restore
  assert.equal(preserveReminderAcrossDateClear({ cleared: true, opts: { reminder: '2026-12-05 09:30' }, patch: { todoTime: 0 }, lib: fakeLib(), tid: 'T1' }), null)
})

test('preserveReminderAcrossDateClear re-applies exactly the reminder subset of the patch (explicit --reminder wins)', () => {
  const R = 1760000000000
  const lib = fakeLib()
  const restored = preserveReminderAcrossDateClear({
    cleared: true,
    opts: { reminder: '2026-12-05 09:30' },
    patch: { todoTime: 0, reminderTime: R, reminderOffsets: [10, 30], reminderExtra: ['2026-12-06 14:00'], taskDescribe: 'unrelated field stays out' },
    lib,
    tid: 'T1'
  })
  assert.deepEqual(restored, { reminderTime: R, reminderOffsets: [10, 30], reminderExtra: ['2026-12-06 14:00'] },
    'only the reminder keys are restored — the todoTime=0 clear is NOT undone')
  assert.deepEqual(lib.patches, [{
    tid: 'T1',
    patch: { reminderTime: R, reminderOffsets: [10, 30], reminderExtra: ['2026-12-06 14:00'] },
    meta: { action: 'edit', note: 'reminder preserved across --date none (explicit --reminder wins)' }
  }])
})

test('preserveReminderAcrossDateClear restores only the keys the patch actually carries', () => {
  const lib = fakeLib()
  const restored = preserveReminderAcrossDateClear({
    cleared: true,
    opts: { reminder: '2026-12-05 09:30' },
    patch: { todoTime: 0, reminderTime: 1760000000000 },
    lib,
    tid: 'T2'
  })
  assert.deepEqual(restored, { reminderTime: 1760000000000 }, 'a patch without offsets/extras restores the main reminder only')
  assert.equal(lib.patches.length, 1)
})
