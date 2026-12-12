/**
 * [lan-sync-bootstrap] The bootstrap's init-time op registration and its identity/settings
 * payload, driven through the REAL module with an in-memory db facade and the REAL db-sync-ops
 * registry:
 *   - initLanSync registers every sync.* op (dispatch never reports 'unavailable') and, with
 *     sync disabled by default, creates no node (the quit round is a no-op);
 *   - the settings payload mints an opaque device identity once and persists it, advertises the
 *     PickDone-<id4> name (never the hostname), reports hasPairingSecret honestly and creates no
 *     pairing secret until sync is enabled;
 *   - syncSetEnabled(false) answers the disabled status without starting anything.
 * No socket is opened: only the disabled side of the toggle is driven here.
 * Run: node node_modules/vitest/vitest.mjs run tests/unit/main/lan-sync-bootstrap-init.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

const boot = require('../../../src/main/lan-sync-bootstrap.js')
const syncOps = require('../../../src/main/db-sync-ops.js')

/** In-memory db facade: settings rows + meta, answering the ops the bootstrap reads. */
function makeDb () {
  const settings = new Map()
  const meta = new Map()
  return {
    settings, meta,
    call (op, p) {
      switch (op) {
        case 'getMeta': return meta.has(p) ? meta.get(p) : null
        case 'setMeta': meta.set(p[0], p[1]); return true
        case 'settingsRowsAll': return [...settings.entries()].map(([key, value]) => ({ key, value, deleted: 0 }))
        case 'settingsRowPut': settings.set(p.key, p.value); return true
        case 'settingsRowDelete': settings.delete(p.key); return true
        case 'syncOplogSince': return []
        case 'listMetaKeys': return [...meta.keys()]
        default: return null
      }
    },
  }
}

function init (db) {
  boot.initLanSync({ db, getWindowSenders: () => [] })
  return db
}

test('initLanSync registers every sync.* op; the disabled default creates no node', async () => {
  const db = init(makeDb())
  try {
    // the pairing ops validate their input inside their registered handlers, so an empty
    // payload surfaces each op's OWN usage error — never 'op unavailable'
    const usage = {
      syncPairWithCode: /6-digit code required/,
      syncPairRequest: /host is required/,
      syncUnpairPeer: /deviceId is required/,
      syncForgetPeer: /deviceId is required/,
      syncSetName: /name is required/,
      syncSetPeerAlias: /deviceId is required/,
    }
    for (const [op, re] of Object.entries(usage)) {
      // dispatch may throw synchronously OR return a rejected promise: settle either way
      await assert.rejects(async () => syncOps.dispatch(op, {}), re, op + ' is registered (it validates, not "op unavailable")')
    }
    for (const op of ['syncGetStatus', 'syncGetSettings', 'syncSetEnabled', 'syncGetPairingCode', 'syncPairRespond', 'seedSyncOplog']) {
      assert.doesNotThrow(() => syncOps.dispatch(op, {}), op + ' has a registered handler')
    }
    assert.equal(syncOps.dispatch('syncGetStatus').enabled, false, 'sync is disabled by default after init')
    assert.equal(db.settings.get('sync.enabled'), undefined, 'init alone writes no enabled flag')
    assert.equal(boot.shipQuitRound(), false, 'no node was created → the quit round is a no-op')
  } finally { syncOps.reset() }
})

test('settings payload: identity minted once and persisted; opaque PickDone-<id4> name; no secret until enabled', () => {
  const db = init(makeDb())
  try {
    const first = syncOps.dispatch('syncGetSettings')
    assert.match(first.deviceId, /^[0-9a-f-]{36}$/, 'a UUID device identity was minted')
    assert.equal(first.deviceName, 'PickDone-' + first.deviceId.slice(0, 4), 'the advertised name is the opaque PickDone-<id4> form, never the hostname')
    assert.equal(db.settings.get('sync.deviceId'), first.deviceId, 'the identity is persisted')
    assert.equal(db.settings.get('sync.deviceName'), first.deviceName)
    assert.equal(first.hasPairingSecret, false, 'no pairing secret exists before sync is ever enabled')
    assert.equal(first.enabled, false)
    const second = syncOps.dispatch('syncGetSettings')
    assert.equal(second.deviceId, first.deviceId, 'a second read reuses the persisted identity (no re-mint)')
    assert.equal(db.settings.get('sync.pairingSecret'), undefined, 'reading settings never mints a secret')
  } finally { syncOps.reset() }
})

test('syncSetEnabled(false) answers the disabled status without starting a node', async () => {
  init(makeDb())
  try {
    const res = await syncOps.dispatch('syncSetEnabled', { enabled: false })
    assert.equal(res && res.enabled, false, 'disabling answers the disabled status')
    assert.equal(syncOps.dispatch('syncGetStatus').enabled, false)
    assert.equal(boot.shipQuitRound(), false, 'still no node')
  } finally { syncOps.reset() }
})
