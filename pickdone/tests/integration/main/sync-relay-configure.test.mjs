/**
 * Self-hosted relay configure→enable flow over the REAL bootstrap wiring (no mocks for the
 * app side): temp-dir db (TODO_DB_DIR red line), loopback relay server on 127.0.0.1, and the
 * ops the new syncRelay:* settings surface dispatches. Covers:
 *   - relayConfigure persists {endpoint, account, token} WITHOUT enabling (trailing slash trimmed)
 *   - the token is encrypted at rest through the OS-keyring door when a keyring exists
 *     (plain-node tests have none → the documented plaintext fallback keeps it readable)
 *   - relaySetEnabled(true) with NO explicit config enables from the SAVED config, live
 *   - the rebind guard refuses a different account/endpoint while a registration exists;
 *     forget() clears it and a fresh configure is accepted
 * Run: node --test tests/live/main/sync-relay-configure.test.mjs
 */
import { test, onTestFinished } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createRelay, startRelayServer, memoryStore } from '../../../server/sync-relay.mjs'

// Data-directory isolation red line: this test NEVER touches a real user db.
process.env.TODO_DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-relay-configure-'))
const require = createRequire(import.meta.url)
const db = require('../../../src/main/db')
db.init(process.env.TODO_DB_DIR)
const dbSyncOps = require('../../../src/main/db-sync-ops')
const relayBootstrap = require('../../../src/main/relay-sync-bootstrap')

const ACCOUNT = 'cfg-acc-1'
const ENROLLMENT = 'cfg-enrollment-tok-1'

async function withRelay (t, { enrollment = '' } = {}) {
  const relay = createRelay(memoryStore(), { enrollment })
  const server = await startRelayServer(relay, { port: 0 })
  onTestFinished(() => new Promise(r => server.close(r)))
  return { relay, baseUrl: `http://127.0.0.1:${server.address().port}` }
}

test('configure → status reflects the saved config without enabling; enable runs from the saved config', async t => {
  const { baseUrl } = await withRelay(t, { enrollment: ENROLLMENT })
  relayBootstrap.initRelaySync()

  // configure persists (trailing slash normalized) and stays OFF
  const cfg = await dbSyncOps.dispatch('relayConfigure', { endpoint: baseUrl + '/', account: ACCOUNT, token: ENROLLMENT })
  assert.equal(cfg.enabled, false, 'configure must not enable the transport')
  assert.equal(cfg.account, ACCOUNT)
  assert.equal(cfg.baseUrl, baseUrl, 'trailing slash trimmed')
  assert.equal(cfg.hasEnrollment, true)
  assert.equal(dbSyncOps.dispatch('relayGetStatus').polling, false, 'nothing is running before enable')

  // token at rest: encrypted when the OS keyring exists, plaintext fallback in bare node —
  // either way the raw meta row must never be anything but those two documented shapes
  const raw = db.call('getMeta', 'sync.relay.enrollment')
  assert.ok(raw === ENROLLMENT || String(raw).startsWith('enc1:'), 'token stored via the secret door (enc1: blob or documented plaintext fallback)')

  // enable from the SAVED config only (no account/baseUrl/token params) — a registration
  // against the enrollment-gated loopback relay proves the door decrypted the token
  const enabled = await dbSyncOps.dispatch('relaySetEnabled', { enabled: true })
  assert.equal(enabled.enabled, true, enabled.error || enabled.lastError || '')
  assert.equal(enabled.account, ACCOUNT)
  assert.equal(enabled.hasEnrollment, true)
  assert.equal(enabled.hasDeviceSecret, true, 'registered against the relay')
  assert.equal(enabled.polling, true, 'enable is LIVE: the poller starts in-process (no restart)')

  // one immediate round ran against the relay
  const round = await dbSyncOps.dispatch('relaySyncNow')
  assert.equal(round.ok, true, round.error || '')

  // rebind guard: same triple accepted, a DIFFERENT account/endpoint refused while registered
  // (relayConfigure is a sync op — assert.throws, not assert.rejects)
  dbSyncOps.dispatch('relayConfigure', { endpoint: baseUrl, account: ACCOUNT, token: '' })
  assert.throws(
    () => dbSyncOps.dispatch('relayConfigure', { endpoint: baseUrl, account: 'other-acc', token: '' }),
    /forget it before rebinding/
  )

  // disable → config + secrets retained, rounds skipped
  const off = await dbSyncOps.dispatch('relaySetEnabled', { enabled: false })
  assert.equal(off.enabled, false)
  const skipped = await dbSyncOps.dispatch('relaySyncNow')
  assert.equal(skipped.skipped, 'disabled')

  // forget wipes the identity → a fresh configure against another account is accepted
  const forgotten = await dbSyncOps.dispatch('relayForget')
  assert.equal(forgotten.account, null)
  assert.equal(forgotten.hasEnrollment, false)
  const reCfg = dbSyncOps.dispatch('relayConfigure', { endpoint: baseUrl, account: 'fresh-acc', token: '' })
  assert.equal(reCfg.account, 'fresh-acc')

  // validation: bad input persists nothing (fail BEFORE any write; sync op → assert.throws)
  assert.throws(() => dbSyncOps.dispatch('relayConfigure', { endpoint: baseUrl, account: 'bad account!', token: '' }), /account/)
  assert.throws(() => dbSyncOps.dispatch('relayConfigure', { endpoint: 'not-a-url', account: 'ok-acc', token: '' }), /URL/)
  assert.throws(() => dbSyncOps.dispatch('relayConfigure', { endpoint: 'http://u:p@127.0.0.1:9', account: 'ok-acc', token: '' }), /bare origin/)

  relayBootstrap.__test.reset()
})

test('configure validation before any write: a torn config never half-persists', async t => {
  const { baseUrl } = await withRelay(t)
  relayBootstrap.initRelaySync()
  // clean state from the previous test's reset; this db still holds 'fresh-acc' config
  assert.equal(dbSyncOps.dispatch('relayGetStatus').account, 'fresh-acc')
  assert.throws(() => dbSyncOps.dispatch('relayConfigure', { endpoint: baseUrl, account: 'ok-acc', token: 'x'.repeat(513) }), /token too long/)
  assert.equal(dbSyncOps.dispatch('relayGetStatus').account, 'fresh-acc', 'rejected configure left the stored config untouched')
  relayBootstrap.__test.reset()
})

test('cleartext rule is enforced in the MAIN process (public http rejected, loopback/LAN/https accepted)', t => {
  // Found live 2026-12-03 in the real Electron host: a direct syncRelay:configure call with a
  // PUBLIC http endpoint was persisted — only the renderer helper had rejected it.
  const { isCleartextSafeBaseUrl } = require('../../../src/main/sync/relay-adapter')
  assert.equal(isCleartextSafeBaseUrl('https://relay.example.com'), true, 'https anywhere is fine')
  assert.equal(isCleartextSafeBaseUrl('http://127.0.0.1:58480'), true, 'loopback http (local self-host tests)')
  assert.equal(isCleartextSafeBaseUrl('http://192.168.1.20:58480'), true, 'private LAN http')
  assert.equal(isCleartextSafeBaseUrl('http://10.0.0.5:58480'), true, 'private LAN http (10/8)')
  assert.equal(isCleartextSafeBaseUrl('http://172.16.0.5:58480'), true, 'private LAN http (172.16/12)')
  assert.equal(isCleartextSafeBaseUrl('http://relay.internal.local:58480'), true, 'mDNS .local names are link-local')
  assert.equal(isCleartextSafeBaseUrl('http://relay.example.com'), false, 'PUBLIC cleartext: the bearer secret would cross the open web')
  assert.equal(isCleartextSafeBaseUrl('http://8.8.8.8:58480'), false, 'public IPv4 cleartext')
  assert.equal(isCleartextSafeBaseUrl('http://172.32.0.5:58480'), false, 'just outside 172.16/12 is public')
  assert.equal(isCleartextSafeBaseUrl('ftp://127.0.0.1'), false, 'non-http scheme')
  assert.equal(isCleartextSafeBaseUrl('not a url'), false)

  relayBootstrap.initRelaySync()
  const before = dbSyncOps.dispatch('relayGetStatus')
  assert.throws(
    () => dbSyncOps.dispatch('relayConfigure', { endpoint: 'http://relay.example.com', account: 'cleartext-acc', token: 'secret' }),
    /cleartext http is only allowed/
  )
  const after = dbSyncOps.dispatch('relayGetStatus')
  assert.equal(after.account, before.account, 'a rejected public-http configure persisted NOTHING (account untouched)')
  assert.equal(after.baseUrl, before.baseUrl, 'endpoint untouched')
  assert.equal(after.hasEnrollment, before.hasEnrollment, 'token untouched')
  relayBootstrap.__test.reset()
})
