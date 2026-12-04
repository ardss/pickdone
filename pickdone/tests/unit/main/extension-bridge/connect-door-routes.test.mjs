/**
 * [extension-connect] The one-click /connect surfaces on the capture door
 * (capture-endpoint/server.js) — 2026-12-04 loopback-handshake redesign.
 *
 * Pins the THREE routes against the REAL HTTP server (pure-Node driver):
 *   GET  /connect          → the self-contained handshake HTML (no auth, works even when the
 *                            door is disabled so it can EXPLAIN the disabled state; leaks no
 *                            key, no endpoint, no rows; embeds the FIXED extension id only)
 *   GET  /connect/status   → { enabled, port, lastAuthAt } — lastAuthAt advances the moment
 *                            ANY request passes the key handshake (423-locked still counts:
 *                            the client proved key possession)
 *   GET  /connect/token    → the endpoint+key payload, gated by (1) Sec-Fetch-Site
 *                            none|same-origin, (2) a single-use short-TTL nonce minted by
 *                            the handle (mintConnectNonce) and echoed in
 *                            X-PickDone-Connect-Nonce, (3) the kill switch. Answered
 *                            WITHOUT CORS allow headers so a web page can never read it
 *                            cross-origin; an OPTIONS preflight for it 404s.
 *
 * Run: node --test tests/unit/main/extension-bridge/connect-door-routes.test.mjs
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'

import { startCaptureServer } from '../../../../src/main/capture-endpoint/server.js'
import { generateKey, KEY_HEADER } from '../../../../src/main/capture-endpoint/secret.js'
import { EXTENSION_ID, TOKEN_NONCE_HEADER } from '../../../../src/main/capture-endpoint/connect-page.js'

function request (port, path, { method = 'GET', key, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const h = Object.assign({}, headers)
    if (key != null) h[KEY_HEADER] = key
    const payload = body == null ? null : JSON.stringify(body)
    if (payload != null) {
      h['Content-Type'] = 'application/json'
      h['Content-Length'] = Buffer.byteLength(payload)
    }
    const req = http.request({ host: '127.0.0.1', port, path, method, headers: h }, res => {
      const chunks = []
      res.resume()
      res.on('data', c => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end(payload)
  })
}

function boot (opts = {}) {
  const secret = generateKey()
  const handle = startCaptureServer(Object.assign({
    port: 0, attempts: 5, getSecret: () => secret, isEnabled: () => true
  }, opts))
  after(() => handle.close())
  return handle.ready.then(port => ({ port, secret, handle }))
}

const BROWSER_FETCH = { 'sec-fetch-site': 'same-origin' }

test('GET /connect serves the self-contained handshake page (even while the door is disabled)', async () => {
  const { port, secret } = await boot({ isEnabled: () => false })
  const r = await request(port, '/connect?n=abc')
  assert.equal(r.status, 200)
  assert.match(r.headers['content-type'], /text\/html/)
  // no secrets in the page payload: the key and the endpoint only live behind /connect/token
  assert.ok(!r.body.includes(secret), 'the access key never appears in the page payload')
  assert.ok(!/X-PickDone-Key/i.test(r.body), 'the key header name is not echoed into the page')
  assert.ok(!/http:\/\/127\.0\.0\.1:\d+\/capture/.test(r.body), 'no concrete endpoint URL in the page')
  assert.ok(r.body.includes(EXTENSION_ID), 'the FIXED extension id is embedded for sendMessage')
  assert.match(r.body, /pd-capture-connect/, 'the page sends the handshake message type')
  assert.match(r.body, /connect\/token/, 'the page fetches the nonce-gated token endpoint')
})

test('GET /connect/token: 403 without a nonce or with a WRONG nonce; MISSING Sec-Fetch-Site is allowed (P0-2)', async () => {
  const { port, handle } = await boot()
  const noNonce = await request(port, '/connect/token', { headers: BROWSER_FETCH })
  assert.equal(noNonce.status, 403)

  const wrongNonce = await request(port, '/connect/token', { headers: { ...BROWSER_FETCH, [TOKEN_NONCE_HEADER]: 'not-minted' } })
  assert.equal(wrongNonce.status, 403)

  // P0-2 fix: Safari and older Firefox omit Sec-Fetch-Site on same-origin fetches —
  // a MISSING header is now treated as allowed (the nonce is still the real gate).
  const nonce = handle.mintConnectNonce()
  const noFetchSite = await request(port, '/connect/token', { headers: { [TOKEN_NONCE_HEADER]: nonce } })
  assert.equal(noFetchSite.status, 200)
  assert.equal(JSON.parse(noFetchSite.body).ok, true)

  // an explicit cross-SITE / same-SITE fetch (different loopback port = same site) is refused
  const other = handle.mintConnectNonce()
  const crossSite = await request(port, '/connect/token', { headers: { 'sec-fetch-site': 'same-site', [TOKEN_NONCE_HEADER]: other } })
  assert.equal(crossSite.status, 403)
  const another = handle.mintConnectNonce()
  const explicitCross = await request(port, '/connect/token', { headers: { 'sec-fetch-site': 'cross-site', [TOKEN_NONCE_HEADER]: another } })
  assert.equal(explicitCross.status, 403)
})

test('GET /connect/token: 200 with the right nonce — endpoint + key, but NO CORS allow headers', async () => {
  const { port, secret, handle } = await boot()
  const nonce = handle.mintConnectNonce()
  const r = await request(port, '/connect/token', { headers: { 'sec-fetch-site': 'none', [TOKEN_NONCE_HEADER]: nonce } })
  assert.equal(r.status, 200)
  const tok = JSON.parse(r.body)
  assert.equal(tok.endpoint, 'http://127.0.0.1:' + port + '/capture')
  assert.equal(tok.port, port)
  assert.equal(tok.key, secret)
  assert.equal(tok.ok, true)
  assert.ok(!('access-control-allow-origin' in r.headers), 'no CORS allow-origin on the token answer')
  assert.match(r.headers['cache-control'], /no-store/)
})

test('connect nonce is SINGLE-USE: the second token read with the same nonce is 403', async () => {
  const { port, handle } = await boot()
  const nonce = handle.mintConnectNonce()
  const first = await request(port, '/connect/token', { headers: { ...BROWSER_FETCH, [TOKEN_NONCE_HEADER]: nonce } })
  assert.equal(first.status, 200)
  const second = await request(port, '/connect/token', { headers: { ...BROWSER_FETCH, [TOKEN_NONCE_HEADER]: nonce } })
  assert.equal(second.status, 403)
})

test('connect nonce has a short TTL: an expired nonce is 403', async () => {
  const { port, handle } = await boot({ connectNonceTtlMs: 1 })
  const { NONCE_TTL_MS } = await import('../../../../src/main/capture-endpoint/connect-page.js')
  assert.ok(NONCE_TTL_MS > 0 && NONCE_TTL_MS <= 10 * 60 * 1000, 'the default nonce TTL is short (minutes, not hours)')
  const nonce = handle.mintConnectNonce()
  assert.match(nonce, /^[0-9a-f]{32}$/, 'the nonce is high-entropy hex')
  await new Promise(resolve => setTimeout(resolve, 15))
  const r = await request(port, '/connect/token', { headers: { ...BROWSER_FETCH, [TOKEN_NONCE_HEADER]: nonce } })
  assert.equal(r.status, 403, 'a nonce past its TTL is refused even on the first use')
})

test('GET /connect/token: the kill switch answers 503 (a disabled door leaks no key)', async () => {
  const { port, handle } = await boot({ isEnabled: () => false })
  const nonce = handle.mintConnectNonce()
  const r = await request(port, '/connect/token', { headers: { ...BROWSER_FETCH, [TOKEN_NONCE_HEADER]: nonce } })
  assert.equal(r.status, 503)
  assert.ok(!JSON.parse(r.body).key)
})

test('a 503 kill-switch answer does NOT burn the nonce (P0-2: the same link works after enabling)', async () => {
  let enabled = false
  const { port, handle } = await boot({ isEnabled: () => enabled })
  const nonce = handle.mintConnectNonce()
  const off = await request(port, '/connect/token', { headers: { ...BROWSER_FETCH, [TOKEN_NONCE_HEADER]: nonce } })
  assert.equal(off.status, 503, 'while disabled the answer is 503')
  enabled = true // the desktop one-click button auto-enables; the SAME nonce must still work
  const on = await request(port, '/connect/token', { headers: { ...BROWSER_FETCH, [TOKEN_NONCE_HEADER]: nonce } })
  assert.equal(on.status, 200, 'the nonce was not consumed by the 503 answer')
  assert.equal(JSON.parse(on.body).ok, true)
})

test('GET /connect/token: OPTIONS preflight is NOT answered (404) — cross-origin reads can never complete', async () => {
  const { port } = await boot()
  const pre = await request(port, '/connect/token', {
    method: 'OPTIONS',
    headers: { 'origin': 'http://localhost:9999', 'access-control-request-headers': 'x-pickdone-connect-nonce' }
  })
  // a browser preflight only proceeds on a 2xx answer — 404 kills the cross-origin fetch
  // before the actual request (and the token answer itself carries no CORS headers anyway)
  assert.equal(pre.status, 404)
  assert.ok(!pre.headers['access-control-allow-headers'] || !/connect-nonce/i.test(pre.headers['access-control-allow-headers']), 'the nonce header is never preflight-allowed')
})

test('GET /connect/status exposes only the enabled flag, port and lastAuthAt (no secrets)', async () => {
  const { port, secret } = await boot()
  const r0 = await request(port, '/connect/status')
  assert.equal(r0.status, 200)
  const s0 = JSON.parse(r0.body)
  assert.equal(s0.enabled, true)
  assert.equal(s0.port, port)
  assert.equal(s0.lastAuthAt, 0, 'nothing authenticated yet')
  assert.ok(!('key' in s0), 'the status payload never carries the key')

  const authed = await request(port, '/tasks', { key: secret })
  assert.equal(authed.status, 503, 'read door unwired → 503, but the AUTH gate already passed')
  const s1 = JSON.parse((await request(port, '/connect/status')).body)
  assert.ok(s1.lastAuthAt > 0, 'any key-passing request stamps lastAuthAt (auth precedes the read door)')
})

test('unknown /connect/* subpaths stay 404 (no new unauthenticated surface beyond the three routes)', async () => {
  const { port } = await boot()
  const r = await request(port, '/connect/anything-else')
  assert.equal(r.status, 404)
  const gone = await request(port, '/connect/register-origin', { method: 'POST', body: { origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/' } })
  assert.equal(gone.status, 404, 'the removed register-origin route stays removed')
})

/* ---------- P1-1: browser navigation on /capture and / gets a friendly explainer page ---------- */

test('GET /capture with Accept: text/html serves a styled explainer page (no secret, points at the desktop button)', async () => {
  const { port, secret } = await boot()
  const r = await request(port, '/capture', { headers: { accept: 'text/html,application/xhtml+xml' } })
  assert.equal(r.status, 200)
  assert.match(r.headers['content-type'], /text\/html/)
  assert.ok(!r.body.includes(secret), 'the explainer page never leaks the access key')
  assert.match(r.body, /Settings -&gt; Connections|Settings -> Connections|「设置 → 连接」|一键连接浏览器扩展/,
    'the page points users at the desktop one-click connect button')
  assert.match(r.body, /connect\/status/, 'the live enabled/disabled badge polls /connect/status')
})

test('GET / with Accept: text/html also serves the explainer; other methods stay JSON', async () => {
  const { port } = await boot()
  const root = await request(port, '/', { headers: { accept: 'text/html' } })
  assert.equal(root.status, 200)
  assert.match(root.headers['content-type'], /text\/html/)

  const post = await request(port, '/capture', { method: 'POST', headers: { accept: 'text/html' }, body: { content: 'x' } })
  assert.equal(post.status, 401, 'POST /capture keeps the auth gate regardless of Accept')
})

test('non-HTML clients keep the original JSON answers: GET /capture is 404, /connect/status is JSON', async () => {
  const { port, secret } = await boot()
  const plain = await request(port, '/capture')
  assert.equal(plain.status, 404, 'GET /capture without a browser Accept stays 404 JSON')
  assert.match(plain.headers['content-type'], /application\/json/)

  const star = await request(port, '/capture', { headers: { accept: '*/*' } })
  assert.equal(star.status, 404, "curl-style Accept */* does NOT flip to the HTML page")

  const authed = await request(port, '/capture', { key: secret, headers: { accept: 'text/html' } })
  assert.equal(authed.status, 200, 'browser navigation gets the explainer regardless of the key header')
  assert.ok(!authed.body.includes(secret), 'and still leaks no secret')
})
