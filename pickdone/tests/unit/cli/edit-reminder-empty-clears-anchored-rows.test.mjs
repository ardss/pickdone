/* W92 F3: `edit <t> --reminder ""` was a PARTIAL clear — isDateClear accepted '' but
   isReminderClear did not (despite its "same clear words as --date" comment), so reminderTime
   was written to 0 while reminderOffsets/reminderExtra survived anchored. Stale offsets are the
   exact resurrection hazard the B3/B13 full-clear path (EditPanel onRemindersClear contract)
   was fixed to avoid: re-adding a reminder later silently revived old early-warning chips.
   '' must now take the same full-clear path as `--reminder none`, in the real write AND the
   dry-run mirror.
   Run: node --test tests/unit/cli/edit-reminder-empty-clears-anchored-rows.test.mjs */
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
  const iso = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-rem-empty-'))
  return { env: { ...process.env, TODO_DB_DIR: iso }, iso }
}
const lastJson = stdout => JSON.parse(stdout.slice(stdout.lastIndexOf('{\n  "ok"')))

async function taskWithAnchoredReminders (env) {
  let r = await runCli(['add', 'remempty', '--date', 'today', '--reminder', REMINDER, '--json'], env)
  assert.equal(r.code, 0, r.stderr)
  const tid = lastJson(r.stdout).data.taskId
  r = await runCli(['edit', tid, '--remind-offset', '10,30', '--json'], env)
  assert.equal(r.code, 0, 'setup: offsets require the main reminder — ' + r.stderr)
  return tid
}

test('edit --reminder "" clears reminderTime AND drops the anchored offsets (real write)', async () => {
  const { env, iso } = isoEnv()
  const tid = await taskWithAnchoredReminders(env)
  const r = await runCli(['edit', tid, '--reminder', '', '--json'], env)
  assert.equal(r.code, 0, r.stderr)
  const t = lastJson(r.stdout).data
  assert.equal(t.reminderTime, 0, 'reminderTime must be zeroed')
  assert.deepEqual(t.reminderOffsets, [], 'anchored offsets must die with the reminder (no stale revival)')
  assert.deepEqual(t.reminderExtra, [], 'anchored extras must die with the reminder')
  fs.rmSync(iso, { recursive: true, force: true })
})

test('edit --reminder "" dry-run mirror shows the same full clear as --reminder none', async () => {
  const { env, iso } = isoEnv()
  const tid = await taskWithAnchoredReminders(env)
  for (const clearWord of ['', 'none']) {
    const r = await runCli(['edit', tid, '--reminder', clearWord, '--dry-run', '--json'], env)
    assert.equal(r.code, 0, r.stderr)
    const patch = lastJson(r.stdout).data.patch
    assert.equal(patch.reminderTime, 0, `clear word ${JSON.stringify(clearWord)}: dry mirror zeroes reminderTime`)
    assert.deepEqual(patch.reminderOffsets, [], `clear word ${JSON.stringify(clearWord)}: dry mirror drops offsets`)
    assert.deepEqual(patch.reminderExtra, [], `clear word ${JSON.stringify(clearWord)}: dry mirror drops extras`)
  }
  fs.rmSync(iso, { recursive: true, force: true })
})
