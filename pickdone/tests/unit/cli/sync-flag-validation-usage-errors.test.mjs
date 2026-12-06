/** W94 F4 regression: strict numeric/secret flag validation in the `sync` command group.
 *  `sync pair --port abc` and `--timeout abc` used to fall back SILENTLY to defaults (the
 *  success line then echoed a port that was never user-confirmed); `sync relay enable
 *  --root-key` rode through unvalidated despite the advertised <64hex> contract.
 *  Behavioral: a non-integer port/timeout and a malformed root key are USAGE CliErrors
 *  BEFORE any sync command is written (writeSyncCmd never called); valid values pass.
 *  Mirrors the cli/lib-repeat.cjs intFlag doctrine.
 * Run: node --test tests/unit/cli/sync-flag-validation-usage-errors.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)

const runSync = require('../../../cli/lib-sync.cjs')

class CliError extends Error { constructor (msg, code) { super(msg); this.code = code } }

/** Fake lib: programmable acks + captured writeSyncCmd calls (nothing actually written). */
function makeLib ({ acks = {}, status = null } = {}) {
  const cmds = []
  return {
    cmds,
    CliError,
    writeSyncCmd (cmd) { cmds.push(cmd); return cmds.length },
    waitForSyncAck: async seq => (seq in acks) ? acks[seq] : { ok: true, status },
  }
}

const BAD = e => e.code === 'USAGE'

test('sync pair: non-integer --port is a USAGE error and writes NOTHING', async () => {
  const lib = makeLib()
  await assert.rejects(() => runSync({ opts: { _: ['pair'], host: '10.0.0.5', port: 'abc' }, lib, emit: null }), BAD)
  assert.deepEqual(lib.cmds, [])
})

test('sync pair: bare --port and out-of-range --port are USAGE errors', async () => {
  await assert.rejects(() => runSync({ opts: { _: ['pair'], host: 'h', port: true }, lib: makeLib(), emit: null }), BAD)
  await assert.rejects(() => runSync({ opts: { _: ['pair'], host: 'h', port: '99999' }, lib: makeLib(), emit: null }), BAD)
})

test('sync pair: non-integer --timeout is a USAGE error and writes NOTHING', async () => {
  const lib = makeLib()
  await assert.rejects(() => runSync({ opts: { _: ['pair'], host: '10.0.0.5', timeout: 'abc' }, lib, emit: null }), BAD)
  assert.deepEqual(lib.cmds, [])
})

test('sync pair: valid integer --port/--timeout pass through verbatim', async () => {
  const lib = makeLib({ acks: { 2: { ok: true, status: { peers: [] } } } })
  const logs = []
  const orig = console.log
  console.log = (...a) => logs.push(a.join(' '))
  try { await runSync({ opts: { _: ['pair'], host: '10.0.0.5', port: '58471', timeout: '120' }, lib, emit: null }) } finally { console.log = orig }
  const pair = lib.cmds.find(c => c.action === 'pair')
  assert.equal(pair.port, 58471, 'the confirmed port rides the command, not a fallback')
  const line = logs.join('\n')
  assert.ok(line.includes('10.0.0.5:58471'), 'the success line echoes the user-confirmed port')
})

test('sync pair-respond: non-integer --timeout is a USAGE error and writes NOTHING', async () => {
  const lib = makeLib()
  await assert.rejects(() => runSync({ opts: { _: ['pair-respond'], timeout: 'abc' }, lib, emit: null }), BAD)
  assert.deepEqual(lib.cmds, [])
})

test('sync relay enable: malformed --root-key is a USAGE error and writes NOTHING', async () => {
  for (const bad of ['tooshort', 'z'.repeat(64), 'a'.repeat(63) + 'g']) {
    const lib = makeLib()
    await assert.rejects(() => runSync({ opts: { _: ['relay', 'enable'], account: 'acc', 'base-url': 'https://relay.example', 'root-key': bad }, lib, emit: null }), BAD)
    assert.deepEqual(lib.cmds, [])
  }
})

test('sync relay enable: a valid 64-hex --root-key is accepted and forwarded', async () => {
  const lib = makeLib({ acks: { 1: { ok: true, result: {} } } })
  const hex = 'a'.repeat(64)
  await runSync({ opts: { _: ['relay', 'enable'], account: 'acc', 'base-url': 'https://relay.example', 'root-key': hex }, lib, emit: null })
  const cmd = lib.cmds.find(c => c.action === 'relay-enable')
  assert.equal(cmd.rootKey, hex)
})
