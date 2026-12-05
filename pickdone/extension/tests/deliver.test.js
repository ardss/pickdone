import test from 'node:test'
import assert from 'node:assert/strict'
import { createDeliver, KEY_HEADER, DELIVERY_CODES, classifyDeliveryStatus } from '../shared/deliver.js'

test('deliver posts JSON payload with X-PickDone-Key when configured', async () => {
  let captured = null
  const deliver = createDeliver({
    getEndpoint: async () => 'http://127.0.0.1:7789/capture',
    getKey: async () => 'secret-token',
    fetchImpl: async (url, init) => {
      captured = { url, init }
      return { ok: true, status: 201 }
    }
  })

  await deliver({ content: 'Read spec', sourceUrl: 'https://example.com' })
  assert.equal(captured.url, 'http://127.0.0.1:7789/capture')
  assert.equal(captured.init.method, 'POST')
  assert.equal(captured.init.headers['Content-Type'], 'application/json')
  assert.equal(captured.init.headers[KEY_HEADER], 'secret-token')
  assert.deepEqual(JSON.parse(captured.init.body), { content: 'Read spec', sourceUrl: 'https://example.com' })
})

test('deliver omits X-PickDone-Key when key is empty', async () => {
  let headers = null
  const deliver = createDeliver({
    getEndpoint: async () => 'http://127.0.0.1:7789/capture',
    getKey: async () => '',
    fetchImpl: async (_url, init) => {
      headers = init.headers
      return { ok: true, status: 200 }
    }
  })

  await deliver({ content: 'Ping' })
  assert.equal(KEY_HEADER in headers, false)
})

test('deliver throws structured LOCKED error on HTTP 423', async () => {
  const deliver = createDeliver({
    getEndpoint: async () => 'http://127.0.0.1:7789/capture',
    getKey: async () => 'secret-token',
    fetchImpl: async () => ({
      ok: false,
      status: 423,
      json: async () => ({ error: 'app is locked' })
    })
  })

  await assert.rejects(
    () => deliver({ content: 'Blocked while locked' }),
    (err) => {
      assert.equal(err.status, 423)
      assert.equal(err.code, DELIVERY_CODES.LOCKED)
      assert.equal(err.serverError, 'app is locked')
      assert.match(err.message, /423/)
      assert.match(err.message, /locked/i)
      return true
    }
  )
})

test('deliver classifies 503 disabled, 401 auth error, and 500 server error', async () => {
  assert.equal(classifyDeliveryStatus(423).code, DELIVERY_CODES.LOCKED)
  assert.equal(classifyDeliveryStatus(503).code, DELIVERY_CODES.DISABLED)
  assert.equal(classifyDeliveryStatus(401).code, DELIVERY_CODES.AUTH_ERROR)
  assert.equal(classifyDeliveryStatus(500).code, DELIVERY_CODES.HTTP_ERROR)

  for (const [status, code] of [[503, DELIVERY_CODES.DISABLED], [401, DELIVERY_CODES.AUTH_ERROR], [500, DELIVERY_CODES.HTTP_ERROR]]) {
    const deliver = createDeliver({
      getEndpoint: async () => 'http://127.0.0.1:7789/capture',
      getKey: async () => 'k',
      fetchImpl: async () => ({ ok: false, status })
    })
    await assert.rejects(
      () => deliver({ content: 'Test' }),
      (err) => err.status === status && err.code === code
    )
  }
})
