/**
 * cli/lib-restore-backup.cjs answers a JSON `null` (or any non-object scalar) snapshot with the
 * structured SNAPSHOT_INVALID CliError, never a raw TypeError from property access on the parsed
 * value. Arrays stay legal (legacy flat-shape dumps). Spawns the real CLI against a temp
 * TODO_DB_DIR.
 * Run: node --test tests/live/cli/restore-backup-null-snapshot-guard.test.mjs
 */
import { test } from 'vitest'
import path from 'node:path'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { isolatedTmpDir } from '../../support/tmp-dir.mjs'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-cli-restorebak-null-')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const cliPath = path.join(ROOT, 'cli', 'pickdone.js')

const runCliFail = args => {
  try {
    execFileSync(process.execPath, [cliPath, ...args], { timeout: 120000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return null
  } catch (e) {
    try { return JSON.parse(e.stderr || e.stdout) } catch { return { error: 'UNKNOWN', message: String(e.message) } }
  }
}

const writeSnap = content => {
  const f = path.join(process.env.TODO_DB_DIR, `snap-${Math.random().toString(36).slice(2)}.json`)
  fs.writeFileSync(f, content)
  return f
}

test('a JSON null snapshot gets structured SNAPSHOT_INVALID, not a raw TypeError', () => {
  const out = runCliFail(['restore-backup', writeSnap('null')])
  assert.equal(out.error, 'SNAPSHOT_INVALID', 'the error is structured: ' + JSON.stringify(out))
  assert.ok(!/TypeError/.test(out.message || ''), 'no raw TypeError leaks to the user: ' + out.message)
})

test('a JSON string snapshot gets structured SNAPSHOT_INVALID too', () => {
  const out = runCliFail(['restore-backup', writeSnap('"just a string"')])
  assert.equal(out.error, 'SNAPSHOT_INVALID')
})

test('a JSON number snapshot gets structured SNAPSHOT_INVALID too', () => {
  const out = runCliFail(['restore-backup', writeSnap('42')])
  assert.equal(out.error, 'SNAPSHOT_INVALID')
})

test('a legacy flat array snapshot still validates (arrays are legal shapes)', () => {
  const f = writeSnap(JSON.stringify([{ taskId: 1, taskContent: 'a' }]))
  const raw = JSON.parse(execFileSync(process.execPath, [cliPath, 'restore-backup', f, '--json'],
    { timeout: 120000, encoding: 'utf8' }))
  const out = raw && raw.data ? raw.data : raw
  assert.equal(out.todos, 1, 'the legacy array shape still counts its rows')
})
