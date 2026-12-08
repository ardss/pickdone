/**
 * `add --estimate` (flag with no value) is a USAGE error, never a silent no-op: the add path
 * rejects the bare flag with "--estimate requires a value (0-20)" and writes nothing; a valued
 * --estimate keeps working.
 * Each CLI case spawns node cli/pickdone.js against a temp TODO_DB_DIR (never real data).
 * Run: node --test tests/unit/cli/add-bare-estimate-throws-usage.test.mjs
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const CLI = fileURLToPath(new URL('../../../cli/pickdone.js', import.meta.url))

const runCli = (args, env) => new Promise(resolve => {
  execFile(process.execPath, [CLI, ...args], { env, timeout: 90000 }, (err, stdout, stderr) =>
    resolve({ code: err ? (err.code ?? 1) : 0, stdout, stderr }))
})
const isoEnv = () => {
  const iso = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-add-est-'))
  return { env: { ...process.env, TODO_DB_DIR: iso }, iso }
}
const lastJson = stdout => JSON.parse(stdout.slice(stdout.lastIndexOf('{\n  "ok"')))

test('bare `add --estimate` fails loudly with a USAGE error (no silent no-op)', async () => {
  const { env, iso } = isoEnv()
  const r = await runCli(['add', 'estless', '--estimate', '--json'], env)
  assert.notEqual(r.code, 0, 'a bare --estimate must not exit 0')
  const envelope = (r.stdout.match(/\{\s*"ok": false[\s\S]*\}/) || [r.stdout + r.stderr])[0]
  assert.match(envelope, /USAGE/, 'the failure must be USAGE-class')
  assert.match(envelope, /--estimate requires a value/, 'the message must say what is missing')
  fs.rmSync(iso, { recursive: true, force: true })
})

test('valued `add --estimate <n>` still succeeds and stores the estimate', async () => {
  const { env, iso } = isoEnv()
  const r = await runCli(['add', 'estfive', '--estimate', '5', '--json'], env)
  assert.equal(r.code, 0, r.stderr)
  const added = lastJson(r.stdout).data
  const back = await runCli(['get', added.taskId, '--json'], env)
  assert.equal(lastJson(back.stdout).data.tomatoEstimate, 5, 'the estimate must be stored')
  fs.rmSync(iso, { recursive: true, force: true })
})
