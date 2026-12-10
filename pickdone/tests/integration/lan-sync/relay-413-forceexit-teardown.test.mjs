/**
 * Discriminating regression for the relay-413-drain teardown crash (2026-10-12).
 *
 * Failure mode: the drain protocol assertions all passed, but a child process that
 * calls process.exit(0) immediately after completion died with exitCode 3221226505
 * (0xC0000409, win32 libuv teardown assert) because fetch's undici keep-alive socket
 * was still unwinding when forced exit snapped the process. Running the protocol
 * inside relay-413-drain.worker.mjs isolates those handles to the worker thread so
 * the parent exits cleanly even under immediate process.exit(0).
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'

const WORKER = path.join(import.meta.dirname, 'relay-413-drain.worker.mjs')

const HARNESS = [
  "const { Worker } = require('node:worker_threads')",
  'const w = new Worker(process.env.WORKER_PATH, { stderr: true })',
  "w.on('message', (msg) => {",
  '  if (msg && Array.isArray(msg.failures) && msg.failures.length === 0) {',
  "    process.stdout.write('PASS\\n')",
  '    process.exit(0)',
  '  }',
  "  process.stderr.write(JSON.stringify(msg) + '\\n')",
  '  process.exit(1)',
  '})',
  "w.on('error', (err) => { process.stderr.write(String(err) + '\\n'); process.exit(1) })"
].join('\n')

test('relay-413-drain exits 0 under immediate process.exit(0) (no libuv teardown crash), 3x', () => {
  for (let i = 0; i < 3; i++) {
    const r = spawnSync(process.execPath, ['-e', HARNESS], {
      encoding: 'utf8',
      timeout: 120_000,
      env: { ...process.env, WORKER_PATH: WORKER }
    })
    assert.equal(r.error, undefined, `iteration ${i + 1}: child spawned cleanly (${r.error})`)
    assert.equal(
      r.status, 0,
      `iteration ${i + 1}: forced-exit child must exit 0 — got ${r.status} ` +
      `(0xC0000409 = libuv teardown assert: a handle was still closing at exit)\n` +
      String(r.stderr || '').slice(-800)
    )
    assert.match(String(r.stdout), /PASS/, `iteration ${i + 1}: the drain worker itself passed`)
  }
})
