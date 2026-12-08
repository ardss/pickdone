/**
 * Two CLI crash guards answer with a structured CliError instead of a raw TypeError surfaced as
 * INTERNAL: `events import --dry-run` on a non-array JSON file is EMPTY_EVENTS (a valid array still
 * previews), and `skill install` with USERPROFILE and HOME both unset is NO_HOME.
 * Spawns the real CLI with its own TODO_DB_DIR / TODO_USER_DATA_DIR temp dirs.
 * Run: node --test tests/unit/cli/events-import-dry-run-structured-error-skill-install-no-home.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { execFile } from 'node:child_process'

const CLI = new URL('../../../cli/pickdone.js', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')

function run (args, envPatch = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f4-cli-'))
  const env = {
    ...process.env,
    TODO_DB_DIR: path.join(dir, 'db'),
    TODO_USER_DATA_DIR: path.join(dir, 'ud'),
    ...envPatch,
  }
  return new Promise(resolve => {
    execFile(process.execPath, [CLI, ...args], { env, encoding: 'utf8', cwd: dir }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code : 0, stdout, stderr })
    })
  })
}

test('events import --dry-run on a non-array JSON file → structured EMPTY_EVENTS (not INTERNAL)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f4-events-'))
  const file = path.join(dir, 'events.json')
  fs.writeFileSync(file, JSON.stringify({ not: 'an array' }))
  const r = await run(['events', 'import', '--file', file, '--dry-run', '--json'])
  assert.equal(r.code, 1)
  const body = JSON.parse(r.stderr.trim().split('\n').pop())
  assert.equal(body.ok, false)
  assert.equal(body.error, 'EMPTY_EVENTS', 'red before the fix: TypeError → error:"INTERNAL"')
  assert.match(body.message, /non-empty JSON array/)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a valid non-empty array still previews in dry-run (guard does not over-block)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f4-events-'))
  const file = path.join(dir, 'events.json')
  fs.writeFileSync(file, JSON.stringify([{ kind: 'task.add', content: 'hello' }]))
  const r = await run(['events', 'import', '--file', file, '--dry-run', '--json'])
  assert.equal(r.code, 0, 'stderr: ' + r.stderr)
  const start = r.stdout.indexOf('{')
  const body = JSON.parse(r.stdout.slice(start))
  assert.equal(body.ok, true)
  assert.equal(body.data.dryRun, true)
  assert.equal(body.data.total, 1)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('skill install with USERPROFILE and HOME unset → structured NO_HOME (not INTERNAL)', async () => {
  const r = await run(['skill', 'install', '--json'], { USERPROFILE: '', HOME: '' })
  assert.equal(r.code, 1)
  const body = JSON.parse(r.stderr.trim().split('\n').pop())
  assert.equal(body.ok, false)
  assert.equal(body.error, 'NO_HOME', 'red before the fix: path.join(undefined) TypeError → error:"INTERNAL"')
  assert.match(body.message, /home directory/i)
})
