/**
 * Pure validation helpers for the self-hosted relay settings sub-block
 * (renderer/js/components/settings/syncRelayHelpers.js).
 * Run: node --test tests/unit/components/sync-relay-helpers.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const HELPERS = 'renderer/js/components/settings/syncRelayHelpers.js'

const helpers = await import(pathToFileURL(path.join(ROOT, HELPERS)))
const { normalizeRelayEndpoint, validateRelayEndpoint, validateRelayAccount, validateRelayToken, validateRelayForm, isLoopbackRelayHost, RELAY_ACCOUNT_RE, SELF_HOST_RELAY_DOCS_URL, RELAY_TOKEN_MAX } = helpers

test('normalizeRelayEndpoint trims whitespace and strips trailing slashes', () => {
  assert.equal(normalizeRelayEndpoint('  https://relay.example.com/  '), 'https://relay.example.com')
  assert.equal(normalizeRelayEndpoint('https://relay.example.com///'), 'https://relay.example.com')
  assert.equal(normalizeRelayEndpoint(''), '')
  assert.equal(normalizeRelayEndpoint(null), '')
})

test('endpoint rule: https is always allowed (public hosts included)', () => {
  for (const url of ['https://relay.example.com', 'https://sync.example.org:8443']) {
    const r = validateRelayEndpoint(url)
    assert.equal(r.ok, true, url)
    assert.equal(r.errorKey, '')
  }
})

test('endpoint rule: cleartext http allowed ONLY for loopback / private-LAN hosts', () => {
  // loopback (RFC 5737 docs use 198.51.100.x / 203.0.113.x as PUBLIC examples below)
  for (const url of ['http://127.0.0.1:8080', 'http://localhost:9999', 'http://[::1]:8080']) {
    assert.equal(validateRelayEndpoint(url).ok, true, url)
    assert.equal(isLoopbackRelayHost(url), true, url)
  }
  // private LAN ranges
  for (const url of ['http://192.168.1.20:58471', 'http://10.0.0.3:8080', 'http://172.16.5.5', 'http://myhost.local:9000']) {
    assert.equal(validateRelayEndpoint(url).ok, true, url)
  }
  // public hosts over cleartext http are rejected with the dedicated key
  for (const url of ['http://203.0.113.10:8080', 'http://198.51.100.7', 'http://relay.example.com']) {
    const r = validateRelayEndpoint(url)
    assert.equal(r.ok, false, url)
    assert.equal(r.errorKey, 'sync.relayErrHttpPublic', url)
  }
})

test('endpoint rule: garbage, wrong scheme, embedded credentials/query/hash rejected', () => {
  assert.equal(validateRelayEndpoint('').errorKey, 'sync.relayErrEndpoint')
  assert.equal(validateRelayEndpoint(null).errorKey, 'sync.relayErrEndpoint')
  assert.equal(validateRelayEndpoint('not-a-url').errorKey, 'sync.relayErrEndpoint')
  assert.equal(validateRelayEndpoint('ftp://127.0.0.1:9').errorKey, 'sync.relayErrEndpoint')
  assert.equal(validateRelayEndpoint('http://u:p@127.0.0.1:9').errorKey, 'sync.relayErrEndpoint')
  assert.equal(validateRelayEndpoint('https://relay.example.com/?x=1').errorKey, 'sync.relayErrEndpoint')
  assert.equal(validateRelayEndpoint('https://relay.example.com/#frag').errorKey, 'sync.relayErrEndpoint')
})

test('endpoint rule: loopbackOnly gate refuses non-loopback endpoints even over https', () => {
  const r = validateRelayEndpoint('https://relay.example.com', { loopbackOnly: true })
  assert.equal(r.ok, false)
  assert.equal(r.errorKey, 'sync.relayErrRemoteGate')
  // loopback still fine under the gate
  assert.equal(validateRelayEndpoint('http://127.0.0.1:8080', { loopbackOnly: true }).ok, true)
})

test('account rule mirrors the adapter charset (letters/digits/._-, <=128, alnum first)', () => {
  assert.equal(validateRelayAccount('acc-1').ok, true)
  assert.equal(validateRelayAccount('  a_b.c  ').ok, true)
  assert.equal(validateRelayAccount('1lead').ok, true)
  assert.equal(validateRelayAccount('').ok, false)
  assert.equal(validateRelayAccount('-lead').ok, false)
  assert.equal(validateRelayAccount('bad account!').errorKey, 'sync.relayErrAccount')
  assert.equal(validateRelayAccount('a'.repeat(129)).ok, false)
  assert.equal(validateRelayAccount('a'.repeat(128)).ok, true)
  assert.match(RELAY_ACCOUNT_RE.source, /A-Za-z0-9/)
})

test('token rule: optional, capped at 512 chars', () => {
  assert.equal(validateRelayToken('').ok, true)
  assert.equal(validateRelayToken(null).ok, true)
  assert.equal(validateRelayToken('enr-secret-01').ok, true)
  assert.equal(validateRelayToken('x'.repeat(513)).errorKey, 'sync.relayErrToken')
  assert.equal(validateRelayToken('x'.repeat(RELAY_TOKEN_MAX)).ok, true)
})

test('validateRelayForm reports the FIRST failing field in field order', () => {
  assert.deepEqual(validateRelayForm({}), { ok: false, errorKey: 'sync.relayErrEndpoint' })
  assert.equal(validateRelayForm({ endpoint: 'https://relay.example.com' }).errorKey, 'sync.relayErrAccount')
  assert.equal(
    validateRelayForm({ endpoint: 'https://relay.example.com', account: 'acc', token: 'x'.repeat(999) }).errorKey,
    'sync.relayErrToken'
  )
  const ok = validateRelayForm({ endpoint: 'http://127.0.0.1:8080/', account: 'acc', token: 'enr' })
  assert.equal(ok.ok, true)
})

test('docs link is an https URL on the project site', () => {
  assert.match(SELF_HOST_RELAY_DOCS_URL, /^https:\/\//)
})
