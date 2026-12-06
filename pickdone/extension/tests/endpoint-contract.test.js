import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_CAPTURE_ENDPOINT, validateCaptureEndpoint } from '../shared/endpoint-contract.js'

test('validateCaptureEndpoint accepts valid loopback addresses', () => {
  assert.equal(validateCaptureEndpoint(DEFAULT_CAPTURE_ENDPOINT), 'http://127.0.0.1:7789/capture')
  assert.equal(validateCaptureEndpoint('  http://localhost:7790/capture  '), 'http://localhost:7790/capture')
})

test('validateCaptureEndpoint rejects non-loopback, https, wrong path, or malformed URLs', () => {
  const invalid = [
    '',
    'not-a-url',
    'https://127.0.0.1:7789/capture',
    'http://198.51.100.5:7789/capture',
    'http://example.com:7789/capture',
    'http://127.0.0.1/capture',
    'http://127.0.0.1:7789/other',
    'http://127.0.0.1:7789/capture?foo=bar',
    'http://127.0.0.1:7789/capture#hash',
    'http://user:pass@127.0.0.1:7789/capture'
  ]
  for (const candidate of invalid) {
    assert.throws(() => validateCaptureEndpoint(candidate), `Expected throw for ${candidate}`)
  }
})
