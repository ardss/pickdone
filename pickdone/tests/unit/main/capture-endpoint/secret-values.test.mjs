/**
 * [capture-endpoint] The pure secret-at-rest helpers exported by capture-endpoint/index.js:
 * resolveSafeStorage / encryptSecretValue / decryptSecretValue / migrateSecret.
 *
 * The integration wiring (tests/integration/main/capture-endpoint/door-wiring.test.mjs)
 * drives them through the real door, but only the happy encrypted path. Here every branch
 * is pinned with an injected keyring stub (no electron): the plaintext fallback when the
 * OS keyring is missing or unavailable, the 'enc1:' round trip, the fail-closed reads
 * (encrypted blob with no keyring, corrupt blob, non-string input), and the one-shot boot
 * migration including its swallowed-write retry contract.
 *
 * Importing index.js pulls src/main/db.js, which only opens a connection on init() — no
 * SQLite driver loads, nothing touches disk: unit-safe.
 *
 * Run: node node_modules/vitest/vitest.mjs run tests/unit/main/capture-endpoint/secret-values.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'

import {
  SECRET_ENC_PREFIX,
  resolveSafeStorage,
  encryptSecretValue,
  decryptSecretValue,
  migrateSecret,
} from '../../../../src/main/capture-endpoint/index.js'

/** A fake OS keyring: a reversible wrapper so stored blobs stay recognizable in assertions. */
const fakeKeyring = {
  isEncryptionAvailable: () => true,
  encryptString: plain => Buffer.from('wrapped[' + plain + ']'),
  decryptString: blob => {
    const m = String(blob).match(/^wrapped\[(.*)\]$/)
    if (!m) throw new Error('corrupt blob')
    return m[1]
  },
}
const deadKeyring = {
  isEncryptionAvailable: () => false,
  encryptString: () => Buffer.from('x'),
  decryptString: () => { throw new Error('never called') },
}
const KEY = 'a'.repeat(48)

test('resolveSafeStorage: an injected storage wins; no electron main → null (plaintext fallback)', () => {
  assert.equal(resolveSafeStorage(fakeKeyring), fakeKeyring, 'the injected storage is returned as is')
  assert.equal(resolveSafeStorage(null), null, 'an explicit null stays null — the caller chose plaintext')
  assert.equal(resolveSafeStorage(), null, 'plain node has no electron safeStorage → null, never a throw')
})

test('encryptSecretValue: a usable keyring wraps the key; missing/unavailable keyring → plaintext fallback', () => {
  const enc = encryptSecretValue(KEY, fakeKeyring)
  assert.ok(enc.startsWith(SECRET_ENC_PREFIX), 'the stored form carries the enc1: marker')
  assert.ok(!enc.includes(KEY), 'the raw key never appears in the stored form')
  assert.equal(encryptSecretValue(KEY, null), KEY, 'no keyring → plaintext fallback')
  assert.equal(encryptSecretValue(KEY, deadKeyring), KEY, 'a keyring reporting unavailable → plaintext fallback')
})

test('decryptSecretValue: round trip + plaintext passthrough + fail-closed reads', () => {
  const enc = encryptSecretValue(KEY, fakeKeyring)
  assert.equal(decryptSecretValue(enc, fakeKeyring), KEY, 'the blob decrypts to the exact key')
  assert.equal(decryptSecretValue(KEY, fakeKeyring), KEY, 'a legacy plaintext value passes through untouched')
  assert.equal(decryptSecretValue(enc, null), null, 'encrypted at rest but no keyring NOW → fail closed')
  assert.equal(decryptSecretValue('enc1:!!!junk', fakeKeyring), null, 'a corrupt blob never comes back as a key')
  assert.equal(
    decryptSecretValue(SECRET_ENC_PREFIX + Buffer.from('wrapped[truncated').toString('base64'), fakeKeyring),
    null,
    'a truncated blob fails closed',
  )
  assert.equal(decryptSecretValue('', fakeKeyring), null, 'an empty row reads null')
  assert.equal(decryptSecretValue(undefined, fakeKeyring), null, 'a missing row reads null')
})

test('migrateSecret: a plaintext row + a usable keyring is rewritten encrypted; everything else stays untouched', () => {
  const written = []
  // the happy migration: the write receives the encrypted form of the same key
  migrateSecret({ read: () => KEY, write: v => written.push(v), safeStorage: fakeKeyring })
  assert.equal(written.length, 1)
  assert.ok(written[0].startsWith(SECRET_ENC_PREFIX), 'the migrated row is marked encrypted')
  assert.equal(decryptSecretValue(written[0], fakeKeyring), KEY, 'the migrated row decrypts to the original key')
  // idempotent boot: an already-encrypted row is never rewritten
  migrateSecret({ read: () => written[0], write: v => written.push(v), safeStorage: fakeKeyring })
  // a keyring that vanished between boots leaves the readable plaintext alone
  migrateSecret({ read: () => KEY, write: v => written.push(v), safeStorage: null })
  // an empty meta row is nothing to migrate
  migrateSecret({ read: () => null, write: v => written.push(v), safeStorage: fakeKeyring })
  assert.equal(written.length, 1, 'no further writes happened in any of the three skip cases')
})

test('migrateSecret: a keyring hiccup during the write is swallowed — plaintext survives for the next boot', () => {
  let result = 'unset'
  assert.doesNotThrow(() => {
    result = migrateSecret({ read: () => KEY, write: () => { throw new Error('keyring hiccup') }, safeStorage: fakeKeyring })
  }, 'the migration is fire-and-forget: a throwing write never breaks boot')
  assert.equal(result, undefined, 'there is no result to act on — the next boot retries')
})
