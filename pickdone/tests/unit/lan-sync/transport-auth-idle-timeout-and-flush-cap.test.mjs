/**
 * transport.js auth-phase timeout and flush rules:
 *   - with preAuthIdleMs: 0 the auth-phase 'timeout' listener STILL exists: an authenticated
 *     peer that goes silent is destroyed after authIdleMs (otherwise, with the pre-auth budget
 *     disabled, a dead peer holds its maxSockets slot forever).
 *   - flushThenDestroy accepts a per-call cap: pair accept/reject teardown uses 250ms instead
 *     of the 1s data-path default (a stalled peer must not hold the pairing flow).
 * Run: node --test tests/unit/lan-sync/transport-auth-idle-timeout-and-flush-cap.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const transport = require('../../../src/main/lan-sync/transport.js')
const cipher = require('../../../src/main/lan-sync/cipher.js')
const { deriveAuthCode } = require('../../../src/main/lan-sync/pairing.js')

const SECRET = 'd20-secret-1'

test('authenticated silent peer is destroyed after authIdleMs even with preAuthIdleMs: 0', async () => {
  const server = transport.createLanServer({
    port: 0, host: '127.0.0.1', deviceId: 'd20-srv', pairingSecret: SECRET,
    preAuthIdleMs: 0, // the DISABLED branch: pre-fix, no 'timeout' listener existed at all
    authIdleMs: 250,
  })
  await new Promise((resolve, reject) => {
    server.once('listening', resolve)
    server.once('error', reject)
  })
  const port = server.port
  let sawAck = false
  let closed = false
  const client = net.connect(port, '127.0.0.1')
  client.setEncoding('utf8')
  client.on('connect', () => {
    client.write(JSON.stringify({
      type: 'hello', deviceId: 'd20-client', protoVer: transport.PROTO_VER,
      authCode: deriveAuthCode(SECRET, 'd20-client'), enc: 1, salt: cipher.randomToken(),
    }) + '\n')
  })
  client.on('data', (d) => { if (String(d).includes('"ok":true')) sawAck = true })
  client.on('close', () => { closed = true })
  // The server must tear the silent authenticated socket down (authIdleMs 250ms + slack).
  const deadline = Date.now() + 5000
  while (!closed && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50))
  client.destroy()
  await server.close()
  assert.ok(sawAck, 'the peer authenticated (precondition)')
  assert.ok(closed, 'red before the fix: the auth-phase timeout had NO listener with preAuthIdleMs 0 — the zombie socket held its slot forever')
})

/** Socket double for flushThenDestroy: never closes on its own (simulates a stalled peer). */
function stalledSocket () {
  const s = new EventEmitter()
  s.destroyed = false
  s.writable = true
  s.end = () => { s.writable = false; return s } // never emits 'close'
  s.destroy = () => { s.destroyed = true; s.emit('close') }
  return s
}

test('flushThenDestroy honors a short per-call cap (pair-control 250ms window)', async () => {
  const a = stalledSocket()
  transport.flushThenDestroy(a, 250)
  // [load-budget 2026-10-25] predicate polling replaces the sleep(600) double-trap:
  // the old fixed waits sat BETWEEN the 250ms cap and the 1000ms cap — either direction
  // of timer inflation under load flipped an assertion. The destroyed flag is observable.
  const deadline = Date.now() + 5000
  while (!a.destroyed && Date.now() < deadline) await new Promise(r => setTimeout(r, 50))
  assert.equal(a.destroyed, true, 'the 250ms pair-control cap fires well inside the old 1s window')

  const b = stalledSocket()
  transport.flushThenDestroy(b) // default data-path cap: 1000ms
  const t0 = Date.now()
  // negative direction: sample at ~500ms (mid-gap, safely under the 1s cap) — a wrong
  // early destroy is caught even if timers inflate (we check elapsed, not the sleep).
  while (!b.destroyed && Date.now() - t0 < 500) await new Promise(r => setTimeout(r, 50))
  assert.equal(b.destroyed, false, 'the default 1s cap is untouched at mid-gap (no early destroy of data paths)')
  while (!b.destroyed && Date.now() - t0 < 5000) await new Promise(r => setTimeout(r, 50))
  assert.equal(b.destroyed, true, 'the default cap still fires at 1s')
})
