// W88 F3 (P3) — CrossPlatformBridge.start() must resolve the ACTUAL bound address.
//
// bindAddress is injectable for LAN mode, but start() hardcoded '127.0.0.1' in both the
// early-return and listen-resolution branches, so a LAN-bound bridge advertised loopback
// (e.g. to QR-code / device-pairing UIs).
//
// Run: node --test tests/unit/cross-platform/http-bridge-start-reports-bound-address.test.mjs
import { test, after } from 'node:test'
import assert from 'node:assert/strict'

import { CrossPlatformBridge } from '../../../src/main/cross-platform/http-bridge.mjs'

function memoryStore (initial) {
  let v = initial
  return { load: () => v, save: s => { v = s } }
}

function makeBridge (bindAddress) {
  return new CrossPlatformBridge({
    repo: {}, // start() never touches the repo; only the transport is exercised here
    stores: {
      pairingSecret: memoryStore('test-secret'),
      sessionNonce: memoryStore('test-nonce'),
      revocations: memoryStore([])
    },
    bindAddress,
    log: () => {}
  })
}

test('start() resolves the injected LAN bindAddress, not hardcoded 127.0.0.1', async () => {
  const bridge = makeBridge('0.0.0.0')
  after(() => bridge.close())
  const res = await bridge.start({ port: 0 })
  assert.equal(res.address, '0.0.0.0')
  assert.equal(typeof res.port, 'number')
  assert.ok(res.port > 0)
})

test('start() on the default loopback inject resolves 127.0.0.1 (default unchanged)', async () => {
  const bridge = makeBridge('127.0.0.1')
  after(() => bridge.close())
  const res = await bridge.start({ port: 0 })
  assert.equal(res.address, '127.0.0.1')
})

test('already-running start() early-return resolves the bound address too', async () => {
  const bridge = makeBridge('0.0.0.0')
  after(() => bridge.close())
  const first = await bridge.start({ port: 0 })
  const second = await bridge.start({ port: 0 })
  assert.equal(second.port, first.port)
  assert.equal(second.address, '0.0.0.0')
})
