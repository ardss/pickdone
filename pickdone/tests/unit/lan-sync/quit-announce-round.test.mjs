/* Quit-time idle announce ships with an IMMEDIATE round. shipQuitRound bypasses the debounce
 * (a debounced kick would never fire: stopSyncForQuit would kill the node first, leaving peers
 * a "running" tomato ghost until TTL); stopSyncForQuit runs in the will-quit flush window
 * (index.js flushNow, before db close). shipQuitRound without an initialized sync node is a
 * safe no-op (false).
 *
 * Run: node --test tests/unit/lan-sync/quit-announce-round.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const bootstrap = require_('../../../src/main/lan-sync-bootstrap.js')

test('shipQuitRound without an initialized sync node is a safe no-op (false)', () => {
  bootstrap.__test.setState(null)
  assert.equal(bootstrap.shipQuitRound(), false)
})

test('shipQuitRound with a live node starts a round IMMEDIATELY (debounce bypassed)', async () => {
  let started = 0
  bootstrap.__test.setState({
    deviceId: 'devQ',
    node: { startSyncRound: async () => { started++; return { confirmed: 0, peers: 0 } } },
    getWindowSenders: () => [],
  })
  // The round must be kicked synchronously — a debounced timer here is exactly the bug
  // (stopSyncForQuit used to kill the node before the timer fired).
  const shipped = bootstrap.shipQuitRound()
  assert.equal(shipped, true, 'live node -> round shipped')
  assert.equal(started, 1, 'runRound started synchronously, not on a debounce timer')
  await new Promise(r => setTimeout(r, 20))
})
