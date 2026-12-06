/**
 * W87-F2 fix 4 regression — cli/lib-sync.cjs `sync relay sync`: after the throw guard
 * (`!ack.ok || !ack.result || ack.result.ok !== true` → CliError SYNC_ERROR) the human path
 * still carried a dead `✗ relay round failed` branch that could never execute. The throw IS
 * the contract; a failed round must throw the named CliError, and only a successful round
 * reaches the success line.
 * Run: node --test tests/unit/cli/sync-relay-round-contract.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const runSync = require_('../../../cli/lib-sync.cjs')

const fakeLib = ack => ({
  CliError: class CliError extends Error { constructor (m, c) { super(m); this.code = c } },
  writeSyncCmd: () => 1,
  waitForSyncAck: async () => ack,
})

test('a failed relay round throws the named SYNC_ERROR CliError (never a printed ✗ line)', async () => {
  const lines = []
  const origLog = console.log
  console.log = (...a) => lines.push(a.join(' '))
  try {
    await assert.rejects(
      () => runSync({ opts: { _: ['relay', 'sync'] }, lib: fakeLib({ ok: false, error: 'boom' }), emit: () => {}, console }),
      e => e.code === 'SYNC_ERROR' && /boom/.test(e.message)
    )
  } finally { console.log = origLog }
  assert.equal(lines.length, 0, 'no success/failure line may print on the failure path')
})

test('a failed ack.result also throws SYNC_ERROR naming the inner error', async () => {
  await assert.rejects(
    () => runSync({ opts: { _: ['relay', 'sync'] }, lib: fakeLib({ ok: true, result: { ok: false, error: 'inner' } }), emit: () => {} }),
    e => e.code === 'SYNC_ERROR' && /inner/.test(e.message)
  )
})

test('a successful round prints the success summary line', async () => {
  const lines = []
  const origLog = console.log
  console.log = (...a) => lines.push(a.join(' '))
  try {
    await runSync({
      opts: { _: ['relay', 'sync'] },
      lib: fakeLib({ ok: true, result: { ok: true, pushed: 2, pulled: 1, quarantined: 0, businessApplied: 1, cursor: 7 } }),
      emit: () => {},
    })
  } finally { console.log = origLog }
  assert.match(lines.join('\n'), /relay round ok/, 'the success line must print')
  assert.match(lines.join('\n'), /pushed 2/)
})
