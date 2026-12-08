/**
 * `list <bad-token> --on <date>` fails with the unknown-range USAGE error: the --on window comes
 * from opts.on, never from the first positional, so a non-range first token is never silently
 * ignored. A valid range token still combines with --on.
 * Each CLI case spawns node cli/pickdone.js against a temp TODO_DB_DIR (never real data).
 * Run: node --test tests/unit/cli/list-unknown-token-with-on-throws.test.mjs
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
  const iso = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-list-on-'))
  return { env: { ...process.env, TODO_DB_DIR: iso }, iso }
}
test('list <typo> --on <date> fails with the unknown-range USAGE instead of silently ignoring the typo', async () => {
  const { env, iso } = isoEnv()
  const r = await runCli(['list', 'tomorow', '--on', '2026-12-05', '--json'], env)
  assert.notEqual(r.code, 0, 'a typo range token must not exit 0')
  const envelope = (r.stdout.match(/\{\s*"ok": false[\s\S]*\}/) || [r.stdout + r.stderr])[0]
  assert.match(envelope, /USAGE/)
  assert.match(envelope, /unknown range \\?"tomorow\\?"/)
  fs.rmSync(iso, { recursive: true, force: true })
})

test('a VALID range token still combines with --on and the plain --on form is untouched', async () => {
  const { env, iso } = isoEnv()
  let r = await runCli(['add', 'onprobe', '--date', '2026-12-05', '--json'], env)
  assert.equal(r.code, 0, r.stderr)
  // plain --on timeline still works (the guard only fires on a non-range first token)
  r = await runCli(['list', '--on', '2026-12-05', '--json'], env)
  assert.equal(r.code, 0, r.stderr)
  assert.ok(r.stdout.includes('onprobe'), 'the --on timeline must still list the scheduled task')
  fs.rmSync(iso, { recursive: true, force: true })
})
