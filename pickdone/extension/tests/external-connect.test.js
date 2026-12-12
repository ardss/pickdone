import test from 'node:test'
import assert from 'node:assert/strict'
import { CONNECT_MESSAGE_TYPE, isLoopbackPageSender, parseConnectRequest, isValidAccessKey, handleExternalConnectMessage } from '../shared/external-connect.js'

const KEY = 'a'.repeat(48)
const ENDPOINT = 'http://127.0.0.1:7791/capture'
const PAGE_SENDER = { url: 'http://127.0.0.1:7791/connect?n=abc', origin: 'http://127.0.0.1:7791' }
const LOCALHOST_SENDER = { url: 'http://localhost:7791/connect' }

const OK_PROBE = async () => ({ state: 'ok', message: 'Connected to PickDone desktop on port 7791.' })

function storageStub () {
  const saved = []
  return { saved, set: async v => { saved.push(v) } }
}

test('message type constant: the handshake page and the worker agree on pd-capture-connect', () => {
  assert.equal(CONNECT_MESSAGE_TYPE, 'pd-capture-connect')
})

test('isLoopbackPageSender: loopback http pages pass, everything else fails closed', () => {
  for (const [label, sender, want] of [
    ['127.0.0.1 page', PAGE_SENDER, true],
    ['localhost page', LOCALHOST_SENDER, true],
    ['https loopback', { url: 'https://127.0.0.1:7791/connect' }, false],
    ['external host', { url: 'http://203.0.113.9:7791/connect' }, false],
    ['extension page', { url: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup.html' }, false],
    ['file url', { url: 'file:///C:/evil.html' }, false],
    ['no url', {}, false],
    ['null sender', null, false],
    ['origin mismatch', { url: 'http://127.0.0.1:7791/connect', origin: 'http://localhost:1' }, false]
  ]) {
    assert.equal(isLoopbackPageSender(sender), want, label)
  }
})

test('parseConnectRequest: a well-formed request passes with the normalized loopback endpoint', () => {
  const r = parseConnectRequest({ type: CONNECT_MESSAGE_TYPE, endpoint: ENDPOINT, key: KEY })
  assert.equal(r.ok, true)
  assert.equal(r.endpoint, ENDPOINT)
  assert.equal(r.key, KEY)
})

test('isValidAccessKey: exactly 48 lowercase hex chars (the popup manual field reuses this gate)', () => {
  assert.equal(isValidAccessKey(KEY), true)
  assert.equal(isValidAccessKey('a'.repeat(47)), false, 'truncated key refused')
  assert.equal(isValidAccessKey('a'.repeat(49)), false, 'overlong key refused')
  assert.equal(isValidAccessKey(KEY.toUpperCase()), false, 'uppercase refused')
  assert.equal(isValidAccessKey('z'.repeat(48)), false, 'non-hex refused')
  assert.equal(isValidAccessKey(''), false)
  assert.equal(isValidAccessKey(null), false)
  assert.equal(isValidAccessKey(123), false)
})

test('parseConnectRequest: fail-closed on every problem class (never accepts a bad pair)', () => {
  for (const [label, msg] of [
    ['null', null],
    ['wrong type', { type: 'pd-other', endpoint: ENDPOINT, key: KEY }],
    ['missing type', { endpoint: ENDPOINT, key: KEY }],
    ['bad key shape', { type: CONNECT_MESSAGE_TYPE, endpoint: ENDPOINT, key: 'zz' }],
    ['uppercase key', { type: CONNECT_MESSAGE_TYPE, endpoint: ENDPOINT, key: KEY.toUpperCase() }],
    ['missing key', { type: CONNECT_MESSAGE_TYPE, endpoint: ENDPOINT }],
    ['non-loopback endpoint', { type: CONNECT_MESSAGE_TYPE, endpoint: 'http://203.0.113.9:7789/capture', key: KEY }],
    ['wrong path', { type: CONNECT_MESSAGE_TYPE, endpoint: 'http://127.0.0.1:7789/other', key: KEY }],
    ['https endpoint', { type: CONNECT_MESSAGE_TYPE, endpoint: 'https://127.0.0.1:7789/capture', key: KEY }],
    ['junk endpoint', { type: CONNECT_MESSAGE_TYPE, endpoint: 'not a url', key: KEY }]
  ]) {
    const r = parseConnectRequest(msg)
    assert.equal(r.ok, false, label)
    assert.ok(r.error && r.error.length > 0, label + ' carries a user-facing error')
  }
})

test('handleExternalConnectMessage: valid + verified pair is stored under the exact manual-path keys', async () => {
  const storage = storageStub()
  const probed = []
  const r = await handleExternalConnectMessage(
    { type: CONNECT_MESSAGE_TYPE, endpoint: ENDPOINT, key: KEY },
    PAGE_SENDER,
    { storage, probeDoor: (ep, opts) => { probed.push([ep, opts]); return { state: 'ok' } } }
  )
  assert.equal(r.ok, true)
  assert.deepEqual(probed, [[ENDPOINT, { apiKey: KEY }]], 'the pair is verified with an authenticated request before storing')
  assert.deepEqual(storage.saved, [{ pdCaptureEndpoint: ENDPOINT, pdCaptureKey: KEY }])
})

test('handleExternalConnectMessage: a locked (423) answer still proves key possession and is accepted', async () => {
  const storage = storageStub()
  const r = await handleExternalConnectMessage(
    { type: CONNECT_MESSAGE_TYPE, endpoint: ENDPOINT, key: KEY },
    PAGE_SENDER,
    { storage, probeDoor: async () => ({ state: 'locked', message: 'locked' }) }
  )
  assert.equal(r.ok, true, 'the 401 gate precedes the 423 lock gate, so 423 proves the key')
  assert.deepEqual(storage.saved, [{ pdCaptureEndpoint: ENDPOINT, pdCaptureKey: KEY }])
})

test('handleExternalConnectMessage: localhost page sender works the same as 127.0.0.1', async () => {
  const storage = storageStub()
  const r = await handleExternalConnectMessage(
    { type: CONNECT_MESSAGE_TYPE, endpoint: 'http://localhost:7791/capture', key: KEY },
    LOCALHOST_SENDER,
    { storage, probeDoor: async () => ({ state: 'ok' }) }
  )
  assert.equal(r.ok, true)
  assert.equal(storage.saved[0].pdCaptureEndpoint, 'http://localhost:7791/capture')
})

test('handleExternalConnectMessage: NEVER stores on failure, and every rejection says why', async () => {
  const cases = [
    ['bad sender', { url: 'http://203.0.113.9/x' }, { type: CONNECT_MESSAGE_TYPE, endpoint: ENDPOINT, key: KEY }, null],
    ['malformed key', PAGE_SENDER, { type: CONNECT_MESSAGE_TYPE, endpoint: ENDPOINT, key: 'short' }, OK_PROBE],
    ['non-loopback endpoint', PAGE_SENDER, { type: CONNECT_MESSAGE_TYPE, endpoint: 'http://0.0.0.0:7789/capture', key: KEY }, OK_PROBE],
    ['wrong message type', PAGE_SENDER, { type: 'other', endpoint: ENDPOINT, key: KEY }, OK_PROBE],
    ['verification fails: auth-error', PAGE_SENDER, { type: CONNECT_MESSAGE_TYPE, endpoint: ENDPOINT, key: KEY }, async () => ({ state: 'auth-error', message: 'Invalid access key (HTTP 401).' })],
    ['verification fails: unreachable', PAGE_SENDER, { type: CONNECT_MESSAGE_TYPE, endpoint: ENDPOINT, key: KEY }, async () => ({ state: 'unreachable', message: 'not reachable' })],
    ['verification fails: foreign port', PAGE_SENDER, { type: CONNECT_MESSAGE_TYPE, endpoint: ENDPOINT, key: KEY }, async () => ({ state: 'foreign', message: 'occupied by another program' })],
    ['verification throws', PAGE_SENDER, { type: CONNECT_MESSAGE_TYPE, endpoint: ENDPOINT, key: KEY }, async () => { throw new Error('boom') }]
  ]
  for (const [label, sender, msg, probe] of cases) {
    const storage = storageStub()
    const r = await handleExternalConnectMessage(msg, sender, { storage, probeDoor: probe || OK_PROBE })
    assert.equal(r.ok, false, label)
    assert.ok(r.error && r.error.length > 0, label + ' carries an error message')
    assert.deepEqual(storage.saved, [], label + ' stores nothing')
  }
})

test('handleExternalConnectMessage: storage write failures surface as ok:false (the page does not lie)', async () => {
  const r = await handleExternalConnectMessage(
    { type: CONNECT_MESSAGE_TYPE, endpoint: ENDPOINT, key: KEY },
    PAGE_SENDER,
    { storage: { set: async () => { throw new Error('quota exceeded') } }, probeDoor: OK_PROBE }
  )
  assert.equal(r.ok, false)
  assert.match(r.error, /quota exceeded/)
})
