/**
 * `edit --dry-run` previews the trailing sub-ops (--remind-offset / --remind-extra / --estimate)
 * under `wouldApply` instead of an empty patch, and fails on an empty --content with USAGE exactly
 * like the real write. The dry mirror lives in cli/edit-dry-run.cjs.
 * Each CLI case spawns node cli/pickdone.js against a temp TODO_DB_DIR (never real data).
 * Run: node --test tests/unit/cli/edit-dry-run-previews-subops-and-content-guard.test.mjs
 */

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
  const iso = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-dry-subops-'))
  return { env: { ...process.env, TODO_DB_DIR: iso }, iso }
}
const lastJson = stdout => JSON.parse(stdout.slice(stdout.lastIndexOf('{\n  "ok"')))

async function makeTask (env) {
  const r = await runCli(['add', 'drysubop', '--date', 'today', '--reminder', REMINDER, '--json'], env)
  assert.equal(r.code, 0, r.stderr)
  return lastJson(r.stdout).data.taskId
}

test('dry-run previews the --remind-offset sub-op instead of an empty patch', async () => {
  const { env, iso } = isoEnv()
  const tid = await makeTask(env)
  const r = await runCli(['edit', tid, '--remind-offset', '10,30', '--dry-run', '--json'], env)
  assert.equal(r.code, 0, r.stderr)
  const data = lastJson(r.stdout).data
  assert.ok(data.wouldApply, 'the dry payload must carry a wouldApply section for the sub-op')
  assert.equal(data.wouldApply.reminderOffsets, '10,30', 'the raw offset value the real run feeds setReminderOffsets')
  fs.rmSync(iso, { recursive: true, force: true })
})

test('dry-run previews --remind-extra and --estimate sub-ops too', async () => {
  const { env, iso } = isoEnv()
  const tid = await makeTask(env)
  const r = await runCli(['edit', tid, '--remind-extra', '2026-12-06 14:00', '--estimate', '7', '--dry-run', '--json'], env)
  assert.equal(r.code, 0, r.stderr)
  const wouldApply = lastJson(r.stdout).data.wouldApply
  assert.equal(wouldApply.reminderExtra, '2026-12-06 14:00')
  assert.equal(wouldApply.estimate, '7')
  fs.rmSync(iso, { recursive: true, force: true })
})

test('dry-run fails on an empty --content exactly like the real write (USAGE)', async () => {
  const { env, iso } = isoEnv()
  const tid = await makeTask(env)
  const r = await runCli(['edit', tid, '--content', '', '--dry-run', '--json'], env)
  assert.notEqual(r.code, 0, 'the dry preview must not exit 0')
  const envelope = (r.stdout.match(/\{\s*"ok": false[\s\S]*\}/) || [r.stdout + r.stderr])[0]
  assert.match(envelope, /USAGE/)
  assert.match(envelope, /--content cannot be empty/)
  fs.rmSync(iso, { recursive: true, force: true })
})

test('a non-empty --content still previews normally after the guard (no regression)', async () => {
  const { env, iso } = isoEnv()
  const tid = await makeTask(env)
  const r = await runCli(['edit', tid, '--content', 'renamed dry', '--dry-run', '--json'], env)
  assert.equal(r.code, 0, r.stderr)
  assert.equal(lastJson(r.stdout).data.patch.taskContent, 'renamed dry')
  fs.rmSync(iso, { recursive: true, force: true })
})
