import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'

import { CrossPlatformBridge } from '../../../src/main/cross-platform/http-bridge.mjs'
import bootstrap from '../../../src/main/cross-platform/bridge-bootstrap.js'
import { createDesktopRepo } from '../../../src/main/cross-platform/desktop-repo.js'
import { SCHEMA } from '../../../src/main/db-schema.js'
import {
  parsePairingInput,
  isAllowedSyncEndpoint,
  describeSyncError,
  createCrossPlatformClient
} from '../../../shared/cross-platform/client-sdk.mjs'

function tempDb () {
  const db = new DatabaseSync(':memory:')
  db.exec(SCHEMA)
  const stmts = {
    getById: db.prepare('SELECT * FROM todos WHERE id = ?'),
    getAll: db.prepare('SELECT * FROM todos'),
    upsert: db.prepare(`INSERT INTO todos (id, content, updatedAt, deleted, deletedAt) VALUES (@id, @content, @updatedAt, @deleted, @deletedAt)
      ON CONFLICT(id) DO UPDATE SET content=excluded.content, updatedAt=excluded.updatedAt, deleted=excluded.deleted, deletedAt=excluded.deletedAt`),
    allCategories: db.prepare('SELECT * FROM categories'),
    allEpisodes: db.prepare('SELECT * FROM work_episodes'),
    allSources: db.prepare('SELECT * FROM source_refs'),
    allLinks: db.prepare('SELECT * FROM task_source_links')
  }
  const ops = {
    getById: id => stmts.getById.get(String(id)) || null,
    getAll: () => stmts.getAll.all(),
    upsert: r => { stmts.upsert.run({ id: String(r.id), content: r.content ?? null, updatedAt: r.updatedAt || 0, deleted: r.deleted || 0, deletedAt: r.deletedAt || 0 }); return true },
    getAllCategories: () => stmts.allCategories.all(),
    upsertCategory: () => true,
    episodeAllRows: () => stmts.allEpisodes.all(),
    episodePut: () => true,
    episodeRemoveIds: () => [],
    sourceAllRows: () => stmts.allSources.all(),
    sourcePut: () => true,
    sourceRemoveByIds: () => [],
    taskSourceAllRows: () => stmts.allLinks.all(),
    taskSourcePut: () => true,
    taskSourceRemove: () => []
  }
  return createDesktopRepo((op, p) => ops[op](p))
}

function tempStores () {
  const state = {}
  const store = key => ({ load: () => state[key] ?? null, save: v => { state[key] = v } })
  return { pairingSecret: store('s'), sessionNonce: store('n'), revocations: store('r'), devices: store('d') }
}

test('parsePairingInput accepts compact pickdone://pair URI and JSON bundle (including markdown fences)', () => {
  const uri = 'pickdone://pair?e=http%3A%2F%2F192.168.1.50%3A52119&c=abc123&k=654321&d=d-phone1'
  const r1 = parsePairingInput(uri)
  assert.equal(r1.ok, true)
  assert.equal(r1.endpoint, 'http://192.168.1.50:52119')
  assert.equal(r1.challengeId, 'abc123')
  assert.equal(r1.code, '654321')
  assert.equal(r1.deviceId, 'd-phone1')

  const json = '```json\n{"endpoint":"http://10.0.0.8:52119/","challengeId":"ch9","code":112233,"deviceId":"d-web"}\n```'
  const r2 = parsePairingInput(json)
  assert.equal(r2.ok, true)
  assert.equal(r2.endpoint, 'http://10.0.0.8:52119')
  assert.equal(r2.code, '112233')

  assert.equal(parsePairingInput('not-valid').ok, false)
  assert.equal(parsePairingInput('{"challengeId":"x"}').ok, false)
})

test('isAllowedSyncEndpoint allows HTTPS anywhere and HTTP only on loopback / private LAN / .local', () => {
  assert.equal(isAllowedSyncEndpoint('https://sync.example.com:8443'), true)
  assert.equal(isAllowedSyncEndpoint('http://127.0.0.1:52119'), true)
  assert.equal(isAllowedSyncEndpoint('http://localhost:52119'), true)
  assert.equal(isAllowedSyncEndpoint('http://192.168.1.25:52119'), true)
  assert.equal(isAllowedSyncEndpoint('http://10.0.2.2:52119'), true)
  assert.equal(isAllowedSyncEndpoint('http://172.20.10.3:52119'), true)
  assert.equal(isAllowedSyncEndpoint('http://desktop.local:52119'), true)
  // Public hosts over cleartext HTTP must fail closed
  assert.equal(isAllowedSyncEndpoint('http://example.com:52119'), false)
  assert.equal(isAllowedSyncEndpoint('http://198.51.100.10:52119'), false)
  assert.equal(isAllowedSyncEndpoint('http://172.32.0.1:52119'), false)
  assert.equal(isAllowedSyncEndpoint('javascript:alert(1)'), false)
})

test('describeSyncError returns friendly localized zh-CN and en-US guidance', () => {
  assert.match(describeSyncError('app_locked', 'zh-CN'), /\u9501\u5c4f/)
  assert.match(describeSyncError('app_locked', 'en-US'), /locked/i)
  assert.match(describeSyncError('token_revoked', 'zh-CN'), /\u65ad\u5f00/)
  assert.match(describeSyncError('network_timeout', 'en-US'), /Wi-Fi/i)
})

test('setDeviceScope downgrades WRITE -> READ immediately and upgrades READ -> WRITE on refresh', async () => {
  const bridge = new CrossPlatformBridge({
    repo: tempDb(),
    stores: tempStores(),
    allowedOrigins: ['http://localhost:5173'],
    bindAddress: '127.0.0.1'
  })
  const { port } = await bridge.start({ port: 0 })
  try {
    const ch = bridge.issuePairing('d-scope-1', { scope: 'WRITE', label: 'My Phone' })
    const pairRes = await fetch(`http://127.0.0.1:${port}/crossplatform/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challengeId: ch.challengeId, code: ch.code, deviceId: 'd-scope-1' })
    })
    assert.equal(pairRes.status, 200)
    const paired = await pairRes.json()
    assert.ok(paired.expiresInMs > 0)
    assert.ok(paired.serverNow > 0)

    // Downgrade to READ -> push must fail immediately with 401 token_bad_scope
    bridge.setDeviceScope('d-scope-1', 'READ')
    const blockedPush = await fetch(`http://127.0.0.1:${port}/crossplatform/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${paired.token}`,
        'X-PickDone-Request': paired.csrfHeader
      },
      body: JSON.stringify({
        deviceId: 'd-scope-1',
        messageId: 'scope-m1',
        payload: { ops: [{ entity: 'todos', rows: [{ taskId: 't1', title: 'nope', updatedAt: 10, deleted: 0, deletedAt: 0 }] }] }
      })
    })
    assert.equal(blockedPush.status, 401)
    assert.equal((await blockedPush.json()).error, 'token_bad_scope')

    // Refresh reflects READ scope; then upgrade back to WRITE -> refresh reflects WRITE
    const refRead = await fetch(`http://127.0.0.1:${port}/crossplatform/refresh`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${paired.token}`,
        'X-PickDone-Request': paired.csrfHeader
      },
      body: JSON.stringify({ deviceId: 'd-scope-1', messageId: 'scope-ref1' })
    })
    assert.equal(refRead.status, 200)
    assert.equal((await refRead.json()).scope, 'READ')

    bridge.setDeviceScope('d-scope-1', 'WRITE')
    const refWrite = await fetch(`http://127.0.0.1:${port}/crossplatform/refresh`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${paired.token}`,
        'X-PickDone-Request': paired.csrfHeader
      },
      body: JSON.stringify({ deviceId: 'd-scope-1', messageId: 'scope-ref2' })
    })
    assert.equal(refWrite.status, 200)
    const upgraded = await refWrite.json()
    assert.equal(upgraded.scope, 'WRITE')

    // R2 P0 #1: the SAME messageId ('scope-m1') that was rejected while downgraded MUST NOT be burned
    // in AuthGate.settled — replaying it after upgrading back to WRITE must succeed and persist!
    const retriedPush = await fetch(`http://127.0.0.1:${port}/crossplatform/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${upgraded.token}`,
        'X-PickDone-Request': upgraded.csrfHeader
      },
      body: JSON.stringify({
        deviceId: 'd-scope-1',
        messageId: 'scope-m1',
        payload: { ops: [{ entity: 'todos', rows: [{ taskId: 't1', title: 'persisted-after-upgrade', updatedAt: 20, deleted: 0, deletedAt: 0 }] }] }
      })
    })
    assert.equal(retriedPush.status, 200)
    const retriedData = await retriedPush.json()
    assert.equal(retriedData.ok, true)
    assert.notEqual(retriedData.replay, true)

    // R2 P0 #4: OPTIONS preflight with Access-Control-Request-Private-Network returns ACAPN: true
    const pnaRes = await fetch(`http://127.0.0.1:${port}/crossplatform/pull`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:5173',
        'Access-Control-Request-Private-Network': 'true'
      }
    })
    assert.equal(pnaRes.status, 204)
    assert.equal(pnaRes.headers.get('access-control-allow-private-network'), 'true')

    // R2 P0 #1: 6-digit code pairing works even when challengeId/deviceId are omitted
    const ch2 = bridge.issuePairing('d-sixdigit', { scope: 'WRITE', label: 'Six Digit Phone' })
    const sixPair = await fetch(`http://127.0.0.1:${port}/crossplatform/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: ch2.code })
    })
    assert.equal(sixPair.status, 200)
    const sixData = await sixPair.json()
    assert.equal(sixData.deviceId, 'd-sixdigit')

    // R2 P1 #8: setDeviceLabel renames a paired device in place
    bridge.setDeviceLabel('d-sixdigit', 'Work Pixel 9')
    assert.equal(bridge.status().devices.find(d => d.deviceId === 'd-sixdigit').label, 'Work Pixel 9')
  } finally {
    await bridge.close()
  }
})

test('client-sdk uses server expiresInMs to stay immune to client clock skew', async () => {
  const skewedClientClock = () => 1_700_000_000_000 + 3 * 60 * 60 * 1000 // +3h ahead of server
  const sdk = createCrossPlatformClient({
    now: skewedClientClock,
    postJson: async () => ({
      status: 200,
      ok: true,
      data: {
        ok: true,
        token: 'tok',
        csrfHeader: 'csrf',
        deviceId: 'd1',
        scope: 'WRITE',
        expiresAt: 1_700_000_000_000 + 60 * 60 * 1000, // would look expired under skewed clock!
        expiresInMs: 60 * 60 * 1000
      }
    })
  })
  const res = await sdk.pair({ endpoint: 'http://127.0.0.1:52119', challengeId: 'c1', code: '123456', deviceId: 'd1' })
  assert.equal(res.ok, true)
  assert.equal(res.session.expiresAt, skewedClientClock() + 60 * 60 * 1000)
})

test('stopped-bridge DB fallback supports setDeviceScope, setDeviceLabel, and revokeDevice without throwing', () => {
  const meta = {
    'crossplatform.devices': JSON.stringify([{ deviceId: 'd-off-1', label: 'Old', scope: 'WRITE', pairedAt: 1, lastSeenAt: null, revokedAt: null }]),
    'crossplatform.revocations': '[]'
  }
  const dbCall = (op, p) => {
    if (op === 'getMeta') return meta[p] ?? null
    if (op === 'setMeta') { meta[p[0]] = String(p[1]); return true }
    return null
  }
  bootstrap.setDeviceScope('d-off-1', 'READ', dbCall)
  bootstrap.setDeviceLabel('d-off-1', 'Renamed Phone', dbCall)
  bootstrap.revokeDevice('d-off-1', dbCall)
  const devices = JSON.parse(meta['crossplatform.devices'])
  assert.equal(devices[0].scope, 'READ')
  assert.equal(devices[0].label, 'Renamed Phone')
  assert.ok(devices[0].revokedAt > 0)
  assert.ok(JSON.parse(meta['crossplatform.revocations']).includes('device:d-off-1'))
})

after(async () => { await new Promise(r => setTimeout(r, 300)) })
