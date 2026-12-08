/*
 * Unit tests for src/main/db/key-read.js — the bounded-backoff read of the database key
 * file. All IO and sleeping is injected, so the real contracts are pinned without
 * touching the file system or real delays: a missing key file is null (fresh install /
 * plaintext db), the value is trimmed, the backoff runs BETWEEN attempts and never before
 * the first, a transient failure recovers on a later attempt, and exhaustion throws the
 * DISTINCT coded DB_KEY_TRANSIENT_UNREADABLE error carrying the original cause.
 * Run: node --test tests/unit/main/db-key-read-retry.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { readDbKeyWithRetry, sleepSync, DB_KEY_TRANSIENT_UNREADABLE } = require('../../../src/main/db/key-read.js')

test('sleepSync returns after roughly the requested delay (Atomics.wait path)', () => {
  const t0 = Date.now()
  sleepSync(20)
  const elapsed = Date.now() - t0
  assert.ok(elapsed >= 15, `the delay is real (elapsed ${elapsed}ms)`)
  assert.ok(elapsed < 1000, 'the delay is bounded')
})

test('a missing key file reads as null without touching the reader', () => {
  let reads = 0
  const v = readDbKeyWithRetry('K:/no-such-dir/db.key', {
    exists: () => false,
    read: () => { reads++; return 'x' },
    sleep: () => {}
  })
  assert.equal(v, null, 'fresh install / plaintext db')
  assert.equal(reads, 0)
})

test('the key value is trimmed; the first attempt sleeps nothing', () => {
  const sleeps = []
  const v = readDbKeyWithRetry('k', {
    exists: () => true,
    read: () => '  hex-key \n',
    sleep: ms => sleeps.push(ms)
  })
  assert.equal(v, 'hex-key')
  assert.deepEqual(sleeps, [], 'a clean read never sleeps')
})

test('a transient failure recovers on a later attempt, with backoff between attempts', () => {
  const sleeps = []
  let attempt = 0
  const v = readDbKeyWithRetry('k', {
    exists: () => true,
    read: () => { attempt++; if (attempt < 3) throw new Error('EBUSY: resource temporarily unavailable'); return ' key\n' },
    attempts: 3,
    backoffMs: 25,
    sleep: ms => sleeps.push(ms)
  })
  assert.equal(v, 'key')
  assert.equal(attempt, 3, 'the third attempt succeeded')
  assert.deepEqual(sleeps, [25, 25], 'backoff before attempts 2 and 3 only')
})

test('exhaustion throws the coded DB_KEY_TRANSIENT_UNREADABLE error carrying the cause', () => {
  const sleeps = []
  let reads = 0
  try {
    readDbKeyWithRetry('k', {
      exists: () => true,
      read: () => { reads++; throw new Error('EPERM: operation not permitted') },
      attempts: 3,
      backoffMs: 1,
      sleep: ms => sleeps.push(ms)
    })
    assert.fail('must throw')
  } catch (e) {
    assert.equal(e.code, DB_KEY_TRANSIENT_UNREADABLE)
    assert.equal(reads, 3, 'every attempt was spent')
    assert.deepEqual(sleeps, [1, 1], 'backoff between, never after the last')
    assert.ok(e.message.includes('stayed unreadable for 3 attempts'), 'the message names the budget')
    assert.ok(e.message.includes('EPERM'), 'the original error text rides the message')
    assert.ok(e.cause && /EPERM/.test(e.cause.message), 'the cause is carried structurally')
  }
})

test('a zero-attempt budget still fails closed with the coded error (no sleeps at all)', () => {
  const sleeps = []
  try {
    readDbKeyWithRetry('k', { exists: () => true, read: () => { throw new Error('locked') }, attempts: 0, sleep: ms => sleeps.push(ms) })
    assert.fail('must throw')
  } catch (e) {
    assert.equal(e.code, DB_KEY_TRANSIENT_UNREADABLE)
    assert.deepEqual(sleeps, [])
  }
})
