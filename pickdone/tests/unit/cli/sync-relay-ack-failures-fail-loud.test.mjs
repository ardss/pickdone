/* W93 F4 regression: the sync relay status/disable/forget handlers printed their success
 * line ("✓ relay disabled" / "✓ relay identity forgotten") or emitted an {ok:true}-shaped
 * JSON envelope and exited 0 even when the App's ack carried { ok:false, error } (the
 * documented cli-sync-channel payload contract) — false green on a failed relay operation;
 * `relay status` additionally crashed with a bare TypeError reading fields off undefined
 * ack.status. Also: `sync pair --json` printed the plain-text pairing-code line to STDOUT
 * before the JSON envelope, breaking JSON.parse(stdout).
 * Run: node --test tests/unit/cli/sync-relay-ack-failures-fail-loud.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const runSync = require('../../../cli/lib-sync.cjs')

class CliError extends Error {
  constructor (message, code) { super(message); this.code = code }
}

function fakeLib (acks) {
  let i = 0
  return {
    CliError,
    writeSyncCmd: () => ++i,
    waitForSyncAck: async () => acks[Math.min(i - 1, acks.length - 1)],
  }
}

async function invoke (op, acks, json = true) {
  const lines = []
  const origLog = console.log
  console.log = (...a) => lines.push(a.join(' '))
  try {
    return await runSync({
      opts: { _: op.split(' '), json },
      lib: fakeLib(acks),
      emit: value => ({ emitted: value }),
    })
  } finally {
    console.log = origLog
  }
}

test('relay status with a FAILED ack throws SYNC_ERROR instead of crashing on undefined status', async () => {
  await assert.rejects(
    invoke('relay status', [{ ok: false, error: 'relay disabled by server' }]),
    e => e.code === 'SYNC_ERROR' && /relay disabled by server/.test(e.message))
})

test('relay status JSON mode never emits an ok-shaped envelope for a failed ack', async () => {
  await assert.rejects(
    invoke('relay status', [{ ok: false }]),
    e => e.code === 'SYNC_ERROR' && /unknown/.test(e.message))
})

test('relay disable with a FAILED ack throws SYNC_ERROR — never prints the success line', async () => {
  let result
  try {
    result = await invoke('relay disable', [{ ok: false, error: 'bus rejected' }])
  } catch (e) {
    assert.equal(e.code, 'SYNC_ERROR')
    assert.ok(/relay disable failed/.test(e.message))
    result = e
  }
  assert.ok(!(result && result.emitted), 'no success envelope on a failed ack')
})

test('relay disable with a healthy ack still emits the result (guard adds no false failures)', async () => {
  const result = { retention: 'config kept' }
  const out = await invoke('relay disable', [{ ok: true, result }])
  assert.deepEqual(out, { emitted: result })
})

test('relay forget with a FAILED ack throws SYNC_ERROR — never prints the success line', async () => {
  await assert.rejects(
    invoke('relay forget', [{ ok: false, error: 'identity busy' }]),
    e => e.code === 'SYNC_ERROR' && /relay forget failed/.test(e.message))
})

test('relay forget with a healthy ack still emits the result', async () => {
  const result = { forgotten: 'dev-1' }
  const out = await invoke('relay forget', [{ ok: true, result }])
  assert.deepEqual(out, { emitted: result })
})

test('sync pair --json keeps the plain-text pairing-code hint OFF stdout (JSON.parse(stdout) must work)', async () => {
  const lines = []
  const origLog = console.log
  console.log = (...a) => lines.push(a.join(' '))
  let returned
  try {
    returned = await runSync({
      opts: { _: ['pair'], json: true, host: '10.0.0.9', timeout: '15' },
      lib: fakeLib([
        { ok: true, code: { code: '123456' } }, // pairing-code ack
        { ok: true, status: { peers: [] } }     // pair ack
      ]),
      emit: value => ({ emitted: value }),
    })
  } finally {
    console.log = origLog
  }
  assert.ok(returned && returned.emitted && returned.emitted.paired === true, 'JSON envelope emitted')
  assert.equal(lines.length, 0, 'stdout carries NOTHING but the JSON envelope — got: ' + JSON.stringify(lines))
})
