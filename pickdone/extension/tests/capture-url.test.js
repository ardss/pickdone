import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeUrl, fingerprint } from '../shared/capture-url.js'

test('normalizeUrl strips tracking params, removes hash, and sorts query params', () => {
  const a = normalizeUrl('https://example.com/docs?b=2&utm_source=x&fbclid=123&a=1#section')
  const b = normalizeUrl('https://example.com/docs?a=1&gclid=999&b=2&ref_src=tw')
  assert.equal(a.canonicalUri, 'https://example.com/docs?a=1&b=2')
  assert.equal(b.canonicalUri, a.canonicalUri)
  assert.equal(a.videoId, null)
  assert.equal(a.tSeconds, null)
})

test('normalizeUrl canonicalizes YouTube watch and youtu.be URLs with timestamps', () => {
  const short = normalizeUrl('https://youtu.be/dQw4w9WgXcQ?t=1m30s&si_id=abc')
  assert.equal(short.canonicalUri, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90')
  assert.equal(short.videoId, 'dQw4w9WgXcQ')
  assert.equal(short.tSeconds, 90)

  const mobile = normalizeUrl('https://m.youtube.com/watch?v=dQw4w9WgXcQ&start=45&feature=share')
  assert.equal(mobile.canonicalUri, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=45')
  assert.equal(mobile.tSeconds, 45)

  const plain = normalizeUrl('https://www.youtube.com/watch?v=abc123')
  assert.equal(plain.canonicalUri, 'https://www.youtube.com/watch?v=abc123')
  assert.equal(plain.tSeconds, null)
})

test('normalizeUrl falls back safely on invalid URLs', () => {
  const res = normalizeUrl('not a url')
  assert.equal(res.canonicalUri, 'not a url')
  assert.equal(res.videoId, null)
})

test('fingerprint produces deterministic 64-char SHA-256 hex digest', async () => {
  const fp1 = await fingerprint('https://example.com/page')
  const fp2 = await fingerprint('https://example.com/page')
  const fp3 = await fingerprint('https://example.com/other')
  assert.match(fp1, /^[0-9a-f]{64}$/)
  assert.equal(fp1, fp2)
  assert.notEqual(fp1, fp3)
})
