import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyDoorProbe, probeDoor } from '../shared/door-probe.js'

const ENDPOINT = 'http://127.0.0.1:7789/capture'
const DOOR_HEADERS = { 'X-PickDone-Door': '1', 'X-PickDone-Port': '7789' }

test('classifyDoorProbe identifies connected, locked (423), disabled (503), and auth-error (401)', () => {
  const ok = classifyDoorProbe({ endpoint: ENDPOINT, status: 200, headers: DOOR_HEADERS, hasKey: true })
  assert.equal(ok.state, 'ok')
  assert.equal(ok.bad, false)
  assert.equal(ok.port, 7789)
  assert.match(ok.message, /7789/)

  const locked = classifyDoorProbe({ endpoint: ENDPOINT, status: 423, headers: DOOR_HEADERS, hasKey: true })
  assert.equal(locked.state, 'locked')
  assert.equal(locked.bad, true)
  assert.equal(locked.status, 423)
  assert.match(locked.message, /unlock/i)

  const disabled = classifyDoorProbe({ endpoint: ENDPOINT, status: 503, headers: DOOR_HEADERS, hasKey: true })
  assert.equal(disabled.state, 'disabled')
  assert.equal(disabled.bad, true)
  assert.equal(disabled.status, 503)
  assert.match(disabled.message, /Settings -> Capture/)

  const missingKey = classifyDoorProbe({ endpoint: ENDPOINT, status: 401, headers: DOOR_HEADERS, hasKey: false })
  assert.equal(missingKey.state, 'auth-error')
  assert.equal(missingKey.bad, true)
  assert.match(missingKey.message, /Access key required/i)

  const badKey = classifyDoorProbe({ endpoint: ENDPOINT, status: 401, headers: DOOR_HEADERS, hasKey: true })
  assert.equal(badKey.state, 'auth-error')
  assert.equal(badKey.bad, true)
  assert.match(badKey.message, /Invalid access key/i)
})

test('classifyDoorProbe detects port-moved, foreign process, and unreachable states', () => {
  const moved = classifyDoorProbe({
    endpoint: ENDPOINT,
    status: 200,
    headers: { 'x-pickdone-door': '1', 'x-pickdone-port': '7791' }
  })
  assert.equal(moved.state, 'port-moved')
  assert.equal(moved.port, 7791)
  assert.match(moved.message, /7791/)

  const foreign = classifyDoorProbe({ endpoint: ENDPOINT, status: 200, headers: {} })
  assert.equal(foreign.state, 'foreign')
  assert.equal(foreign.bad, true)

  const offline = classifyDoorProbe({ endpoint: ENDPOINT, error: new Error('ECONNREFUSED') })
  assert.equal(offline.state, 'unreachable')
  assert.equal(offline.bad, true)
})

test('probeDoor verifies OPTIONS /capture identity before sending X-PickDone-Key and handles locked 423', async () => {
  const calls = []
  const mockFetch = async (url, init) => {
    calls.push({ url, init })
    if (init && init.method === 'OPTIONS') {
      return {
        status: 204,
        headers: new Map([
          ['X-PickDone-Door', '1'],
          ['X-PickDone-Port', '7789']
        ])
      }
    }
    return {
      status: 423,
      headers: new Map([
        ['X-PickDone-Door', '1'],
        ['X-PickDone-Port', '7789']
      ])
    }
  }

  const res = await probeDoor(ENDPOINT, { apiKey: 'my-key', fetchImpl: mockFetch })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].url, ENDPOINT)
  assert.equal(calls[0].init.method, 'OPTIONS')
  assert.equal(calls[0].init.headers, undefined)
  assert.equal(calls[1].url, 'http://127.0.0.1:7789/tasks')
  assert.equal(calls[1].init.headers['X-PickDone-Key'], 'my-key')
  assert.equal(res.state, 'locked')
  assert.equal(res.status, 423)
  assert.equal(res.port, 7789)
})

test('probeDoor refuses to send X-PickDone-Key to a foreign server lacking X-PickDone-Door header', async () => {
  const calls = []
  const mockFetch = async (url, init) => {
    calls.push({ url, init })
    return { status: 200, headers: new Map() }
  }

  const res = await probeDoor(ENDPOINT, { apiKey: 'secret-key', fetchImpl: mockFetch })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].init.method, 'OPTIONS')
  assert.equal(res.state, 'foreign')
  assert.equal(res.bad, true)
})
