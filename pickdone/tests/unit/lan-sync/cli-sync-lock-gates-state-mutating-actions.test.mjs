/**
 * CLI sync channel lock gate covers state-mutating actions (sync-security regression):
 * while the security lock is engaged the CLI channel must refuse every TRANSPORT- or
 * TRUST-mutating command, not only the pairing/secret-minting ones. Previously set-enabled
 * (LAN listener/mDNS lifecycle), relay-disable, relay-forget and relay-sync (pushes the whole
 * DB on demand) executed while locked. The documented carve-out exempts READ-ONLY status
 * queries only — status / relay-status must stay open while locked, and every blocked command
 * must consume its seq and write an explicit { ok:false, error:'app-locked' } receipt.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { createSyncCmdHandler } = require('../../../src/main/cli-sync-channel.js')

/** Handler over a fake registry with the lock engaged; captures receipts and dispatch calls. */
function lockedChannel (isLocked = () => true) {
  const receipts = []
  const dispatchLog = []
  const ch = createSyncCmdHandler({
    dispatch: (op, p) => {
      dispatchLog.push([op, p])
      if (op === 'syncGetStatus') return { enabled: true, peers: [] }
      if (op === 'relayGetStatus') return { enabled: false }
      throw new Error('unavailable: ' + op)
    },
    setMeta: (k, v) => { assert.equal(k, 'cliSyncState'); receipts.push(JSON.parse(v)) },
    getMeta: () => null,
    log: { warn: () => {} },
    isLocked,
  })
  return { ch, receipts, dispatchLog }
}

async function run (ch, cmd) {
  ch.forward(JSON.stringify(cmd))
  await new Promise(r => setTimeout(r, 20))
}

test('mutating transport actions are refused with an app-locked receipt while the lock is engaged', async () => {
  const MUTATING = [
    { seq: 1, action: 'set-enabled', enabled: false },
    { seq: 2, action: 'relay-disable' },
    { seq: 3, action: 'relay-forget' },
    { seq: 4, action: 'relay-sync' },
    { seq: 5, action: 'pair' },
    { seq: 6, action: 'unpair' },
  ]
  const { ch, receipts, dispatchLog } = lockedChannel()
  for (const cmd of MUTATING) await run(ch, cmd)
  assert.equal(receipts.length, MUTATING.length)
  for (const r of receipts) {
    assert.equal(r.ok, false, `${r.action} must not succeed while locked`)
    assert.match(String(r.error), /app-locked/)
  }
  assert.deepEqual(dispatchLog, [], 'no mutating dispatch may reach the registry while locked')
})

test('read-only status queries stay open while locked (documented headless-monitoring carve-out)', async () => {
  const { ch, receipts, dispatchLog } = lockedChannel()
  await run(ch, { seq: 10, action: 'status' })
  await run(ch, { seq: 11, action: 'relay-status' })
  assert.equal(receipts.length, 2)
  assert.equal(receipts[0].ok, true)
  assert.equal(receipts[1].ok, true)
  assert.deepEqual(dispatchLog.map(d => d[0]), ['syncGetStatus', 'relayGetStatus'])
})

test('the same mutating actions execute normally when the app is unlocked', async () => {
  const receipts = []
  const dispatchLog = []
  const ch = createSyncCmdHandler({
    dispatch: (op) => {
      dispatchLog.push(op)
      if (op === 'syncGetStatus') return { enabled: true }
      return { done: true }
    },
    setMeta: (k, v) => receipts.push(JSON.parse(v)),
    getMeta: () => null,
    log: { warn: () => {} },
    isLocked: () => false,
  })
  for (const cmd of [
    { seq: 1, action: 'set-enabled', enabled: false },
    { seq: 2, action: 'relay-disable' },
    { seq: 3, action: 'relay-forget' },
    { seq: 4, action: 'relay-sync' },
  ]) {
    ch.forward(JSON.stringify(cmd))
    await new Promise(r => setTimeout(r, 20))
  }
  assert.equal(receipts.length, 4)
  for (const r of receipts) assert.equal(r.ok, true, `${r.action} must succeed when unlocked`)
  assert.deepEqual(dispatchLog, ['syncSetEnabled', 'syncGetStatus', 'relaySetEnabled', 'relayForget', 'relaySyncNow'])
})
