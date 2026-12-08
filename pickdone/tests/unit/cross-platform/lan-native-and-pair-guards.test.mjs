// A native client (the Android app pairs and syncs over LAN through the CapacitorHttp stack,
// which sends NO Origin header) is admitted on a LAN bind, while the pre-authentication routes
// stay guarded:
//  - LAN bind: a no-Origin peer passes the origin stage; a loopback (default) bind still
//    rejects a non-loopback no-Origin peer.
//  - Pair route: refuses text/plain cross-site POSTs and non-allowlisted browser Origins, and
//    rate limits hammering per peer; a legitimate native JSON pair still succeeds.
//  - Refresh route: the CSRF nonce is compared in constant time.
//  - The task DTO carries completedAt both ways so a completion stamped on one device survives.
//
// Run: node --test tests/unit/cross-platform/lan-native-and-pair-guards.test.mjs
import { test, after } from 'node:test'
import assert from 'node:assert/strict'

import { CrossPlatformBridge } from '../../../src/main/cross-platform/http-bridge.mjs'
import { taskToDto, taskFromDto } from '../../../shared/cross-platform/dto.mjs'

function memoryStore (initial) {
  let v = initial
  return { load: () => v, save: s => { v = s } }
}

function makeBridge (bindAddress, repo = {}) {
  return new CrossPlatformBridge({
    repo,
    stores: {
      pairingSecret: memoryStore('test-secret'),
      sessionNonce: memoryStore('test-nonce'),
      revocations: memoryStore([])
    },
    bindAddress,
    log: () => {}
  })
}

const fakeReq = (remoteAddress, origin) => ({ headers: origin ? { origin } : {}, socket: { remoteAddress } })
const LAN_PHONE = '198.51.100.5'

test('LAN bind: a native (no-Origin) phone peer passes the origin stage', () => {
  const lan = makeBridge('0.0.0.0')
  assert.equal(lan._isNativePeer(fakeReq(LAN_PHONE)), true, 'LAN-bound bridge trusts a no-Origin native peer')
  assert.equal(lan._isNativePeer(fakeReq(LAN_PHONE, 'https://evil.example')), false, 'a peer WITH an Origin still goes through the allowlist')
  assert.equal(lan._isNativePeer(fakeReq('127.0.0.1')), true)
})

test('loopback bind (default): a non-loopback no-Origin peer is still rejected', () => {
  const local = makeBridge('127.0.0.1')
  assert.equal(local._isNativePeer(fakeReq(LAN_PHONE)), false, 'LAN is off -> no waiver for remote peers')
  assert.equal(local._isNativePeer(fakeReq('127.0.0.1')), true)
})

async function post (port, path, body, headers) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
  return { status: res.status, json: await res.json().catch(() => ({})) }
}
const JSON_H = { 'Content-Type': 'application/json' }

test('pair route: a text/plain cross-site POST (no preflight shape) is refused before any challenge logic', async () => {
  const bridge = makeBridge('127.0.0.1')
  const { port } = await bridge.start({ port: 0 })
  after(() => bridge.close())
  const r = await post(port, '/crossplatform/pair', { challengeId: 'x', code: '000000', deviceId: 'd' }, { 'Content-Type': 'text/plain' })
  assert.equal(r.status, 415)
  assert.equal(r.json.error, 'unsupported_media_type')
})

test('pair route: a browser Origin that is not allowlisted is refused', async () => {
  const bridge = makeBridge('127.0.0.1')
  const { port } = await bridge.start({ port: 0 })
  after(() => bridge.close())
  const r = await post(port, '/crossplatform/pair', { challengeId: 'x', code: '000000', deviceId: 'd' }, { ...JSON_H, Origin: 'https://evil.example' })
  assert.equal(r.status, 403)
  assert.equal(r.json.error, 'origin_rejected')
})

test('pair route: hammering is rate limited per peer', async () => {
  const bridge = makeBridge('127.0.0.1')
  const { port } = await bridge.start({ port: 0 })
  after(() => bridge.close())
  let last = null
  for (let i = 0; i < 25; i++) last = await post(port, '/crossplatform/pair', { challengeId: 'x', code: '000000', deviceId: 'd' }, JSON_H)
  assert.equal(last.status, 429)
  assert.equal(last.json.error, 'rate_limited')
})

test('pair route: a legitimate native JSON pair still succeeds and issues credentials', async () => {
  const bridge = makeBridge('0.0.0.0')
  const { port } = await bridge.start({ port: 0 })
  after(() => bridge.close())
  const ch = bridge.issuePairing('pixel-9', { scope: 'WRITE' })
  const r = await post(port, '/crossplatform/pair', { challengeId: ch.challengeId, code: ch.code, deviceId: 'pixel-9' }, JSON_H)
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.ok(r.json.token)
})

test('refresh route: the CSRF nonce is compared in constant time (same-length forgery rejected)', async () => {
  const bridge = makeBridge('127.0.0.1')
  const { port } = await bridge.start({ port: 0 })
  after(() => bridge.close())
  const forged = bridge.sessionNonce.split('').reverse().join('')
  const r = await post(port, '/crossplatform/refresh', { deviceId: 'd', messageId: 'm1' }, { ...JSON_H, Authorization: 'Bearer nope', 'X-PickDone-Request': forged })
  assert.equal(r.status, 403)
  assert.equal(r.json.error, 'csrf_rejected')
})

test('task DTO carries completedAt both ways (a completion stamped on one device survives the sync)', () => {
  const row = { id: 't1', content: 'done thing', complete: 1, completedAt: 1700000000000, updatedAt: 5, deleted: 0, deletedAt: 0 }
  const dto = taskToDto(row)
  assert.equal(dto.completedAt, 1700000000000, 'egress keeps completedAt')
  assert.equal(taskFromDto(dto).completedAt, 1700000000000, 'ingest keeps completedAt')
})
