/**
 * cli/pickdone.js fail() flushes stderr BEFORE exiting: under a PIPE the JSON error envelope
 * arrives complete and parses as {ok:false,...} - never truncated because the process tore down
 * before the write drained. Pinned for the CliError path and the UNKNOWN_COMMAND path. Each case
 * spawns the real CLI with piped stdio against a temp TODO_DB_DIR.
 * Run: node --test tests/live/cli/cli-fail-flush-envelope.test.mjs
 */
import { test, vi } from 'vitest'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const CLI = path.join(ROOT, 'cli', 'pickdone.js')
const require_ = createRequire(import.meta.url)
const { fail } = require_(path.join(ROOT, 'cli', 'cli-entry-helpers.cjs'))
const { CliError } = require_(path.join(ROOT, 'cli', 'lib.js'))

function runCliExpectingFailure (args) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pickdone-cli-fail-'))
  try {
    // stderr/stdout PIPED (not inherited) — the exact condition the truncation bug bit in
    const r = spawnSync(process.execPath, [CLI, ...args], { timeout: 180000,
      encoding: 'utf8',
      env: { ...process.env, TODO_DB_DIR: dir },
    })
    return r
  } finally { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }
}

test('fail(): a piped error envelope arrives complete and parses as {ok:false,...}', () => {
  const r = runCliExpectingFailure(['done', 'no-such-task-id', '--json'])
  assert.equal(r.status, 1, 'the failure exit code is preserved')
  assert.ok(r.stderr && r.stderr.trim(), 'an error envelope was written to stderr')
  const envelope = JSON.parse(r.stderr.trim()) // throws on truncation — the regression signal
  assert.equal(envelope.ok, false)
  assert.equal(envelope.command, 'done')
  assert.equal(envelope.error, 'TASK_NOT_FOUND')
  assert.ok(envelope.message)
  assert.equal(r.stdout.trim(), '', 'the envelope goes to stderr only, one judgment path')
})

test('fail(): the UNKNOWN_COMMAND path still emits a complete envelope', () => {
  const r = runCliExpectingFailure(['zzz-not-a-command', '--json'])
  assert.equal(r.status, 1)
  const envelope = JSON.parse(r.stderr.trim())
  assert.equal(envelope.ok, false)
  assert.equal(envelope.error, 'UNKNOWN_COMMAND')
})

/* In-process fail() contract: the envelope content, the INTERNAL stack channel and the
 * flush-then-exit ordering, stubbed at process.stderr.write / process.exit so the exit is
 * observed, not performed. fail() must latch its exit DURING the call (the callback path) so the
 * unref'd 1000 ms safety timer becomes a no-op instead of a delayed real process.exit(1). */

/** Stub stderr/exit, run fail(e, command), return everything that was written/observed. */
function captureFail (e, command) {
  const written = []
  let exits = []
  const writeSpy = vi.spyOn(process.stderr, 'write').mockImplementation((text, cb) => {
    written.push(String(text))
    if (cb) cb() // the drain callback fires synchronously — exitOnce latches inside the test
    return true
  })
  const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {})
  try {
    fail(e, command)
    exits = exitSpy.mock.calls.map(c => c[0]) // read before mockRestore resets the call log
  } finally {
    writeSpy.mockRestore()
    exitSpy.mockRestore()
  }
  return { written, exits }
}

test('fail(): a CliError writes only the {ok:false} envelope to stderr and exits 1 after the drain', () => {
  const cap = captureFail(new CliError('task not found: T9', 'TASK_NOT_FOUND'), 'done')
  assert.deepEqual(JSON.parse(cap.written[0]), { ok: false, command: 'done', error: 'TASK_NOT_FOUND', message: 'task not found: T9' })
  assert.equal(cap.written.length, 1, 'a CliError carries no stack — nothing else is written')
  assert.deepEqual(cap.exits, [1], 'the exit happens once, with the failure code')
})

test('fail(): an INTERNAL error writes the stack to stderr first, then an INTERNAL envelope', () => {
  const boom = new TypeError('boom')
  const cap = captureFail(boom)
  assert.equal(cap.written.length, 2, 'stack + envelope')
  assert.match(cap.written[0], /TypeError: boom/, 'the stack rides stderr regardless of --json (C1 fix 7)')
  const envelope = JSON.parse(cap.written[1])
  assert.deepEqual(envelope, { ok: false, command: null, error: 'INTERNAL', message: 'boom' })
  assert.deepEqual(cap.exits, [1])
})

test('fail(): a non-Error throw is stringified into the INTERNAL envelope', () => {
  const cap = captureFail('total meltdown', 'search')
  assert.equal(cap.written.length, 1, 'no stack write for a non-Error')
  assert.deepEqual(JSON.parse(cap.written[0]), { ok: false, command: 'search', error: 'INTERNAL', message: 'total meltdown' })
})

test('fail(): a throwing stderr still reaches exit 1 (the C1 flush fallback path)', () => {
  const exits = []
  const writeSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => { throw new Error('stderr gone') })
  const exitSpy = vi.spyOn(process, 'exit').mockImplementation(code => { exits.push(code) })
  try {
    fail(new CliError('task not found: T9', 'TASK_NOT_FOUND'), 'done')
  } finally {
    writeSpy.mockRestore()
    exitSpy.mockRestore()
  }
  assert.deepEqual(exits, [1], 'a torn-down stderr cannot skip the failure exit')
})

test('fail(): the stack write tolerates a stderr that dies mid-report (C1 fix 7 catch)', async () => {
  const exits = []
  const writeSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => { throw new Error('stderr gone') })
  const exitSpy = vi.spyOn(process, 'exit').mockImplementation(code => { exits.push(code) })
  try {
    // a non-CliError triggers the stack write FIRST — the write throws inside its own try/catch,
    // the envelope write then throws into the flush fallback, and the exit still happens once
    fail(new TypeError('boom'))
  } finally {
    writeSpy.mockRestore()
    exitSpy.mockRestore()
  }
  assert.deepEqual(exits, [1])
})

test('fail(): the 1000 ms safety timer is a no-op once the drain callback already exited', async () => {
  const cap = captureFail(new TypeError('late guard probe'))
  assert.deepEqual(cap.exits, [1], 'the drain callback path exited inside the call')
  // the unref'd guard timer fires ~1 s later; exitOnce must early-return (exited already latched),
  // never issuing a second process.exit — no real exit can leak out of this test
  await new Promise(r => setTimeout(r, 1100))
  assert.deepEqual(cap.exits, [1])
})
