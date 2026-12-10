/**
 * Relay 413 body-limit responses are readable, not ECONNRESET.
 *
 * POSTing a body over the relay's limit must resolve as HTTP 413. Over-limit is only FLAGGED in
 * req 'data'; the body keeps being consumed and DISCARDED (no buffering, O(1) memory), and
 * exactly one 413 is written on req 'end' — after the client finished uploading and can reliably
 * read it. Writing the 413 from inside 'data' and then stopping consumption lets the unconsumed
 * body back up the connection and Node resets it before the client ever reads the response.
 *
 * Isolation: the protocol exercise lives in relay-413-drain.worker.mjs and runs in a WORKER
 * thread. fetch()'s undici keep-alive socket (and its timer handle) survives in the calling
 * process after the test passes; the Vitest forks pool exits each file's fork after its suite, and
 * that still-closing handle trips the win32 libuv teardown assert (exitCode 3221226505 /
 * 0xC0000409) after a green subtest — the file then reads as a random failure. Standalone runs
 * without force-exit never crash, so "standalone green" proves nothing about the forced-exit
 * path. In a worker, every client/server handle dies with the worker thread and the runner
 * child exits clean.
 *
 * Companion: relay-413-forceexit-teardown.test.mjs spawns this file under --test-force-exit and
 * requires exit code 0 — the discriminating check for the forced-exit scenario.
 *
 * Run: node --test tests/unit/lan-sync/relay-413-drain.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { Worker } from 'node:worker_threads'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

test('relay: a 9MB POST resolves as HTTP 413 (not ECONNRESET), and the server stays usable afterwards', async () => {
  const { failures } = await new Promise((resolve, reject) => {
    const worker = new Worker(path.join(path.dirname(fileURLToPath(import.meta.url)), 'relay-413-drain.worker.mjs'), { stderr: true })
    let errTail = ''
    let got = false
    worker.stderr.on('data', d => { errTail = (errTail + d).slice(-600) })
    worker.on('message', msg => { got = true; resolve(msg) })
    worker.on('error', reject)
    // only a pre-report exit is a failure — after the message the worker self-exits and a
    // runner-side terminate/force-exit may legitimately surface as a non-zero exit code
    worker.on('exit', code => { if (!got && code !== 0) reject(new Error(`relay-413 worker exited ${code}\nstderr: ${errTail}`)) })
  })
  assert.deepEqual(failures, [], 'worker-reported protocol failures')
})
