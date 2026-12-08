/*
 * Unit tests for src/main/lan-sync/transport-frames.js — the per-frame wire helpers split
 * out of transport.js: send / sendEnc / flushThenDestroy / unwrapInbound, exercised
 * against the REAL cipher (node:crypto AES-256-GCM) and an in-memory fake socket.
 * Pins: dead-socket refusal booleans, one-write framing (line + trailing newline),
 * the encrypted-frame seq bookkeeping, the strictly-increasing replay guard on session
 * frames, the post-auth plaintext refusal, and the flush-then-destroy teardown order.
 * Run: node --test tests/unit/lan-sync/transport-frames-wire.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'
const require = createRequire(import.meta.url)
const frames = require('../../../src/main/lan-sync/transport-frames.js')
const cipher = require('../../../src/main/lan-sync/cipher.js')

const KEY = cipher.deriveSessionKey('pair-secret-1', cipher.randomToken(16))

/** In-memory socket: records written lines, supports the end/once/destroy surface the
 *  helpers use. emitClose() simulates the peer-side close event. */
function fakeSocket ({ destroyed = false, writable = true, writeResult = true, throwOnWrite = false } = {}) {
  const lines = []
  const emitter = new EventEmitter()
  const socket = new EventEmitter()
  socket.destroyed = destroyed
  socket.writable = writable
  socket._lanKey = null
  socket._lanSendSeq = 0
  socket.ended = false
  socket.destroyCount = 0
  socket.write = line => {
    if (throwOnWrite) throw new Error('EPIPE from fake socket')
    lines.push(line)
    return writeResult
  }
  socket.end = cb => { socket.ended = true; if (typeof cb === 'function') cb() }
  socket.destroy = () => { socket.destroyCount++; socket.destroyed = true; emitter.emit('close') }
  socket.lines = lines
  return socket
}

const conn = overrides => Object.assign({ sessionKey: null, hsKey: null, authorized: false, recvSeq: -1 }, overrides)

test('send refuses dead or non-writable sockets without writing', () => {
  const msg = { type: 'hello' }
  assert.equal(frames.send(null, msg), false)
  const dead = fakeSocket({ destroyed: true })
  assert.equal(frames.send(dead, msg), false)
  assert.equal(dead.lines.length, 0, 'destroyed socket is never written to')
  const readonly = fakeSocket({ writable: false })
  assert.equal(frames.send(readonly, msg), false)
  assert.equal(readonly.lines.length, 0)
})

test('send without a session key writes one plaintext JSON line with a trailing newline', () => {
  const s = fakeSocket()
  assert.equal(frames.send(s, { type: 'hello', salt: 'abc' }), true)
  assert.equal(s.lines.length, 1, 'exactly one concat write per frame')
  assert.ok(s.lines[0].endsWith('\n'), 'newline-terminated line')
  assert.deepEqual(JSON.parse(s.lines[0]), { type: 'hello', salt: 'abc' })
})

test('send under a session key encrypts the frame and bumps the per-connection send seq', () => {
  const s = fakeSocket()
  s._lanKey = KEY
  assert.equal(frames.send(s, { type: 'sync-data', n: 1 }), true)
  assert.equal(frames.send(s, { type: 'sync-data', n: 2 }), true)
  assert.equal(s.lines.length, 2)
  const f1 = JSON.parse(s.lines[0])
  const f2 = JSON.parse(s.lines[1])
  assert.equal(cipher.isEncFrame(f1), true, 'the written line is an encrypted frame')
  assert.equal(f1.seq, 0, 'send seq starts at 0 per connection')
  assert.equal(f2.seq, 1, 'each frame carries the next seq')
  assert.deepEqual(cipher.decryptFrame(KEY, f1), { type: 'sync-data', n: 1 }, 'the peer with the same key reads the payload back')
})

test('send reports failure when the kernel rejects or throws on the write', () => {
  const rejecting = fakeSocket({ writeResult: false })
  assert.equal(frames.send(rejecting, { type: 'x' }), false, 'a false kernel write is reported')
  const throwing = fakeSocket({ throwOnWrite: true })
  assert.equal(frames.send(throwing, { type: 'x' }), false, 'a throwing write is swallowed into a false')
  assert.equal(throwing.lines.length, 0)
})

test('sendEnc writes an encrypted frame under an explicit handshake key and refuses dead sockets', () => {
  const s = fakeSocket()
  assert.equal(frames.sendEnc(s, KEY, { type: 'pair-accept', secret: 's3cret' }), true)
  assert.equal(s.lines.length, 1)
  const frame = JSON.parse(s.lines[0])
  assert.deepEqual(cipher.decryptFrame(KEY, frame), { type: 'pair-accept', secret: 's3cret' })
  assert.equal(frame.seq, undefined, 'handshake frames carry no seq')
  const dead = fakeSocket({ destroyed: true })
  assert.equal(frames.sendEnc(dead, KEY, { type: 'pair-accept' }), false, 'dead socket reports false (D17 P1)')
  assert.equal(frames.sendEnc(null, KEY, {}), false)
})

test('flushThenDestroy ends first and destroys on the close event', () => {
  const s = fakeSocket()
  frames.flushThenDestroy(s, 5000)
  assert.equal(s.ended, true, 'end() is called so buffered frames flush')
  assert.equal(s.destroyed, false, 'not destroyed before close')
  s.destroy() // fake socket destroy() emits 'close'
  assert.equal(s.destroyCount, 1, 'destroyed exactly once after close')
})

test('flushThenDestroy destroys immediately for an already dead socket', () => {
  const dead = fakeSocket({ destroyed: true })
  frames.flushThenDestroy(dead, 5000)
  assert.equal(dead.destroyCount, 1, 'dead socket is destroyed without end()')
  assert.equal(dead.ended, false)
  const closed = fakeSocket({ writable: false })
  frames.flushThenDestroy(closed, 5000)
  assert.equal(closed.destroyCount, 1, 'non-writable socket is destroyed too')
})

test('flushThenDestroy caps the wait: a stalled peer cannot hold the flow open', async () => {
  const s = fakeSocket()
  // Do not let the fake fire 'close'; the cap (30ms) must destroy anyway.
  s.destroy = () => { s.destroyCount++; s.destroyed = true } // no close emission
  frames.flushThenDestroy(s, 30)
  await new Promise(r => setTimeout(r, 120))
  assert.equal(s.destroyCount, 1, 'the cap destroyed the socket')
})

test('unwrapInbound passes pre-auth plaintext through', () => {
  const s = fakeSocket()
  const raw = { type: 'hello', salt: 'x' }
  assert.deepEqual(frames.unwrapInbound(s, conn({}), raw), raw)
  assert.equal(s.destroyCount, 0)
})

test('unwrapInbound severs an encrypted frame arriving before any key was established', () => {
  const s = fakeSocket()
  const frame = JSON.parse(cipher.encryptFrame(KEY, { type: 'sync-data' }, 0))
  const c = conn({}) // no sessionKey, no hsKey
  assert.equal(frames.unwrapInbound(s, c, frame), null)
  assert.equal(s.destroyCount, 1, 'connection destroyed')
})

test('unwrapInbound decrypts handshake-key frames without seq enforcement', () => {
  const s = fakeSocket()
  const c = conn({ hsKey: KEY, recvSeq: -1 })
  const frame1 = JSON.parse(cipher.encryptFrame(KEY, { type: 'pair-accept' }))
  assert.deepEqual(frames.unwrapInbound(s, c, frame1), { type: 'pair-accept' })
  // handshake frames have no seq field; the same shape twice must not sever
  assert.deepEqual(frames.unwrapInbound(s, c, frame1), { type: 'pair-accept' })
  assert.equal(s.destroyCount, 0)
})

test('unwrapInbound enforces strictly-increasing seq on session frames', () => {
  const s = fakeSocket()
  const c = conn({ sessionKey: KEY, recvSeq: -1 })
  const f0 = JSON.parse(cipher.encryptFrame(KEY, { type: 'sync-data', n: 1 }, 0))
  const f1 = JSON.parse(cipher.encryptFrame(KEY, { type: 'sync-data', n: 2 }, 1))
  assert.deepEqual(frames.unwrapInbound(s, c, f0), { type: 'sync-data', n: 1 })
  assert.equal(c.recvSeq, 0, 'recv watermark advanced')
  assert.deepEqual(frames.unwrapInbound(s, c, f1), { type: 'sync-data', n: 2 })
  assert.equal(c.recvSeq, 1)
  const replay = JSON.parse(cipher.encryptFrame(KEY, { type: 'sync-data', n: 2 }, 1))
  const s2 = fakeSocket()
  const c2 = conn({ sessionKey: KEY, recvSeq: 1 })
  assert.equal(frames.unwrapInbound(s2, c2, replay), null, 'a captured frame replayed is refused')
  assert.equal(s2.destroyCount, 1, 'replay severs the connection')
  const regressed = JSON.parse(cipher.encryptFrame(KEY, { type: 'x' }, 0))
  const s3 = fakeSocket()
  const c3 = conn({ sessionKey: KEY, recvSeq: 5 })
  assert.equal(frames.unwrapInbound(s3, c3, regressed), null, 'a seq regression severs the connection')
  assert.equal(s3.destroyCount, 1)
})

test('unwrapInbound severs on a tampered frame (GCM tag mismatch)', () => {
  const s = fakeSocket()
  const c = conn({ sessionKey: KEY })
  const frame = JSON.parse(cipher.encryptFrame(KEY, { type: 'sync-data' }, 3))
  frame.data = Buffer.from('tampered').toString('base64')
  assert.equal(frames.unwrapInbound(s, c, frame), null)
  assert.equal(s.destroyCount, 1, 'tampering severs')
})

test('unwrapInbound refuses unencrypted data traffic after auth but keeps ping/pong plaintext', () => {
  const c = conn({ authorized: true })
  const s = fakeSocket()
  assert.equal(frames.unwrapInbound(s, c, { type: 'sync-data' }), null, 'post-auth plaintext data is refused')
  assert.equal(s.destroyCount, 1)
  const s2 = fakeSocket()
  assert.deepEqual(frames.unwrapInbound(s2, c, { type: 'ping' }), { type: 'ping' }, 'ping stays plaintext both phases')
  assert.deepEqual(frames.unwrapInbound(s2, c, { type: 'pong' }), { type: 'pong' })
  assert.equal(s2.destroyCount, 0)
})

test('unwrapInbound returns non-object payloads untouched', () => {
  const s = fakeSocket()
  assert.equal(frames.unwrapInbound(s, conn({}), 'a raw text line'), 'a raw text line')
  assert.equal(frames.unwrapInbound(s, conn({}), null), null)
})
