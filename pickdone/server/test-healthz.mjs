import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createRelay, memoryStore, startRelayServer, main } from './sync-relay.mjs'

async function startTestServer(opts = {}) {
  const store = memoryStore()
  const relay = createRelay(store, opts)
  const server = await startRelayServer(relay, { port: 0, host: '127.0.0.1' })
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  return { server, baseUrl, relay, store }
}

function closeServer(server) {
  return new Promise(resolve => server.close(() => resolve()))
}

test('GET /v1/healthz returns 200 with minimal service payload and zero user data', async () => {
  const { server, baseUrl, relay } = await startTestServer()
  try {
    // Seed an account + device to confirm healthz never leaks account/device metadata
    relay.registerDevice('acct-secret', 'dev-1')

    const res = await fetch(`${baseUrl}/v1/healthz`)
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type') || '', /application\/json/)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    const body = await res.json()
    assert.deepEqual(Object.keys(body).sort(), ['ok', 'service', 'uptimeSec'])
    assert.equal(body.ok, true)
    assert.equal(body.service, 'pickdone-sync-relay')
    assert.equal(typeof body.uptimeSec, 'number')
    assert.ok(Number.isInteger(body.uptimeSec) && body.uptimeSec >= 0)
    assert.equal(JSON.stringify(body).includes('acct-secret'), false)

    // Query string probe still succeeds
    const probe = await fetch(`${baseUrl}/v1/healthz?probe=docker`)
    assert.equal(probe.status, 200)

    // Non-GET rejected with 405
    const postRes = await fetch(`${baseUrl}/v1/healthz`, { method: 'POST' })
    assert.equal(postRes.status, 405)
  } finally {
    await closeServer(server)
  }
})

test('protected sync routes still fail closed without valid bearer auth', async () => {
  const enrollment = 'enroll-secret-xyz'
  const { server, baseUrl } = await startTestServer({ enrollment })
  try {
    // Register without enrollment fails closed (403)
    const unauthReg = await fetch(`${baseUrl}/v1/device/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account: 'acct-1', device: 'dev-1' })
    })
    assert.equal(unauthReg.status, 403)

    // Register with valid enrollment mints bearer secret
    const regRes = await fetch(`${baseUrl}/v1/device/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-enrollment': enrollment },
      body: JSON.stringify({ account: 'acct-1', device: 'dev-1' })
    })
    assert.equal(regRes.status, 200)
    const regBody = await regRes.json()
    const secret = regBody.device.deviceSecret
    assert.ok(secret)

    // Every protected route fails closed with 401 when unauthenticated or given a bad token
    const protectedRequests = [
      ['/v1/sync/push', { account: 'acct-1', device: 'dev-1', items: [] }],
      ['/v1/sync/pull', { account: 'acct-1', device: 'dev-1', afterSeq: 0 }],
      ['/v1/sync/ack', { account: 'acct-1', device: 'dev-1', ackSeq: 0 }],
      ['/v1/device/state', { account: 'acct-1', device: 'dev-1', status: 'active' }],
      ['/v1/snapshot/put', { account: 'acct-1', snapshot: { generation: 1, coversSeq: 0, data: '{}' } }],
      ['/v1/snapshot/latest', { account: 'acct-1' }]
    ]

    for (const [path, payload] of protectedRequests) {
      const noAuth = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload)
      })
      assert.equal(noAuth.status, 401, `${path} must fail closed without Authorization header`)

      const wrongAuth = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer deadbeef' },
        body: JSON.stringify(payload)
      })
      assert.equal(wrongAuth.status, 401, `${path} must fail closed with invalid Bearer secret`)
    }

    // Valid Bearer secret is accepted
    const validPull = await fetch(`${baseUrl}/v1/sync/pull`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` },
      body: JSON.stringify({ account: 'acct-1', device: 'dev-1', afterSeq: 0 })
    })
    assert.equal(validPull.status, 200)
  } finally {
    await closeServer(server)
  }
})

test('CLI main() accepts --store file --data <dir> and serves /v1/healthz', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pickdone-relay-healthz-'))
  let server
  try {
    server = await main(['--store', 'file', '--data', dir, '--port', '0', '--host', '127.0.0.1'])
    const baseUrl = `http://127.0.0.1:${server.address().port}`
    const res = await fetch(`${baseUrl}/v1/healthz`)
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.ok, true)
    assert.equal(body.service, 'pickdone-sync-relay')
  } finally {
    if (server) await closeServer(server)
    rmSync(dir, { recursive: true, force: true })
  }
})
