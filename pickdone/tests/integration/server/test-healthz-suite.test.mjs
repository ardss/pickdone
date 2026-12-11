/**
 * server/test-healthz.mjs — the relay's healthz/auth suite is a node:test file that lives in the
 * product tree (server/) and is therefore reported with 0% by the vitest coverage run: nothing
 * imports it. This wrapper executes the suite IN-PROCESS with the node:test programmatic runner
 * (isolation 'none', so no child process — the file's own tests bind loopback 127.0.0.1 sockets
 * on port 0 and use a temp data dir, which is integration-tier territory) and fails loud if any
 * of its cases stops passing.
 * The runner harness never signals end-of-stream inside a vitest fork (the idle drain it waits
 * for never happens around vitest's own handles), so the iterator is left as soon as every
 * suite case has reported a terminal result instead of waiting for stream completion.
 * Run: node --test tests/integration/server/test-healthz-suite.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

// node:test on purpose — the suite under test IS a node:test file, and only its programmatic
// run() API can execute it in-process (vitest has no equivalent; the import syntax is linted
// away for test authoring, so the module is loaded through createRequire instead)
const { run } = createRequire(import.meta.url)('node:test')

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SUITE = path.join(HERE, '..', '..', '..', 'server', 'test-healthz.mjs')

const EXPECTED = [
  'CLI main() accepts --store file --data <dir> and serves /v1/healthz',
  'GET /v1/healthz returns 200 with minimal service payload and zero user data',
  'protected sync routes still fail closed without valid bearer auth'
]

test('server/test-healthz.mjs passes: healthz payload, fail-closed auth routes, CLI --store file boot', async () => {
  const stream = run({ files: [SUITE], isolation: 'none', concurrency: 1 })
  const results = []
  const finished = new Promise((resolve, reject) => {
    // The whole suite = one terminal result per case; 30 s catches a wedged suite outright
    const timer = setTimeout(() => reject(new Error(
      'server/test-healthz.mjs did not finish within 30s; collected: ' + JSON.stringify(results))), 30000)
    timer.unref?.()
    const check = () => { if (results.length >= EXPECTED.length) { clearTimeout(timer); resolve() } }
    // Drive the stream through its async iterator (the only mode that delivers events here)
    ;(async () => {
      try {
        for await (const ev of stream) {
          if ((ev.type === 'test:pass' || ev.type === 'test:fail') && ev.data.details.type === 'test') {
            results.push({
              name: ev.data.name,
              ok: ev.type === 'test:pass',
              error: ev.type === 'test:fail' ? (ev.data.details.error && ev.data.details.error.message) : undefined
            })
            check()
          }
          if (results.length >= EXPECTED.length) break
        }
      } catch (e) { clearTimeout(timer); reject(e) }
    })()
  })
  await finished
  assert.equal(results.length, EXPECTED.length,
    `all three suite cases ran (got ${results.length}: ${results.map(r => r.name).join(' | ')})`)
  const failed = results.filter(r => !r.ok)
  assert.deepEqual(failed, [], 'no suite case may fail')
  assert.deepEqual(results.map(r => r.name).sort(), [...EXPECTED].sort(),
    'the exact healthz/auth contract surface is still under test')
})
