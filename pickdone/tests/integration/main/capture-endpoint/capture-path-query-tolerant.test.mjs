// The /capture ingest route must match the query-stripped path.
//
// Every sibling route (reads, /handoff, /link-source) matches pathOnly (req.url split on '?'),
// but /capture must do the same, so a versioned query like `POST /capture?v=2` is routed to the
// ingest handler (201) exactly like the bare path. Query stripping must not widen the route set:
// an unknown path with a query still 404s.
//
// Harness: the real capture server driven by a pure-Node http client on a free loopback port.
// Run: node --test tests/unit/main/capture-endpoint/capture-path-query-tolerant.test.mjs
import { test, afterAll } from 'vitest'
import assert from 'node:assert/strict'
import http from 'node:http'

import { startCaptureServer } from '../../../../src/main/capture-endpoint/server.js'
import { ingestCapture } from '../../../../src/main/capture-endpoint/handlers.js'
import { generateKey, KEY_HEADER } from '../../../../src/main/capture-endpoint/secret.js'

function makeServer () {
  const ops = []
  const meta = new Map()
  const secret = generateKey()
  const handle = startCaptureServer({
    port: 0,
    attempts: 10,
    getMeta: k => (meta.has(k) ? meta.get(k) : null),
    getSecret: () => secret,
    isEnabled: () => true,
    ingest: (payload) => ingestCapture({
      bus: {
        commit (entity, verb, payload2) {
          ops.push([entity, verb])
          if (entity === 'capture' && verb === 'ingest') { for (const [k, v] of payload2) meta.set(String(k), String(v)) }
          return entity === 'todo' && verb === 'put' ? true : 'src_test_1'
        }
      },
      getMeta: k => (meta.has(k) ? meta.get(k) : null),
      payload
    })
  })
  return { handle, ops, secret }
}

function post (port, path, key) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ content: 'hello from a versioned client' })
    const req = http.request({
      host: '127.0.0.1', port, path, method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), [KEY_HEADER]: key }
    }, res => {
      let buf = ''
      res.on('data', c => { buf += c })
      res.on('end', () => { let j = null; try { j = JSON.parse(buf) } catch { /* non-json */ } resolve({ status: res.statusCode, json: j }) })
    })
    req.on('error', reject)
    req.end(body)
  })
}

test('POST /capture?v=2 (query string on the ingest path) routes to 201, not 404', async () => {
  const { handle, ops, secret } = makeServer()
  afterAll(() => handle.server.close())
  await handle.ready
  const r = await post(handle.actualPort, '/capture?v=2', secret)
  assert.equal(r.status, 201)
  assert.ok(ops.some(([e, v]) => e === 'todo' && v === 'put'), 'payload must land through the bus')
})

test('POST /capture (no query) still works — regression guard for the sibling behavior', async () => {
  const { handle, secret } = makeServer()
  afterAll(() => handle.server.close())
  await handle.ready
  const r = await post(handle.actualPort, '/capture', secret)
  assert.equal(r.status, 201)
})

test('POST /other?v=2 with a query still 404s (query stripping must not widen the route set)', async () => {
  const { handle, secret } = makeServer()
  afterAll(() => handle.server.close())
  await handle.ready
  const r = await post(handle.actualPort, '/other?v=2', secret)
  assert.equal(r.status, 404)
})
