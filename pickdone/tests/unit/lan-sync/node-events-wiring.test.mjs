/*
 * Unit tests for src/main/lan-sync/node-events.js — the node event wiring and peer restore
 * extracted from lan-sync-bootstrap.js. Pins the renderer-facing event mapping (round-error,
 * server-error, snapshot feed, peer online/offline, pair accept/reject/throttle), the
 * paired-inbound handler (self/empty guard, the peer's real wire port over the legacy
 * fallback, live peer registration + onPairSuccess clearing), the peer-connected address
 * refresh (an invalid listenPort must NOT be substituted with our own port), the terminal
 * unauthorized event, and restart peer restore (manual + paired tables, self/host guards,
 * load failure degrade, per-peer isolation).
 * Run: node --test tests/unit/lan-sync/node-events-wiring.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'
const require = createRequire(import.meta.url)
const makeNodeEvents = require('../../../src/main/lan-sync/node-events.js')

const DEFAULT_PORT = 58471

function harness ({ deviceId = 'self-id', statusPort = DEFAULT_PORT } = {}) {
  const events = []
  const notifies = []
  const kicks = []
  const persists = []
  const addedPeers = []
  const securityPersists = []
  const warns = []
  const errors = []
  const node = new EventEmitter()
  node.getStatus = () => ({ port: statusPort })
  node.addPeer = p => addedPeers.push(p)
  node.onPairSuccess = id => addedPeers.push({ pairSuccess: id })
  const state = { deviceId, node }
  const deps = {
    getState: () => state,
    emitSyncEvent: (name, payload) => events.push([name, payload]),
    notifyRenderers: name => notifies.push(name),
    kickSyncRound: reason => kicks.push(reason),
    scheduleSecurityPersist: () => securityPersists.push(1),
    persistPairedPeer: rec => { persists.push(rec); return true },
    normalizeHost: h => (typeof h === 'string' && h.trim()) ? h.trim().toLowerCase() : '',
    loadPairedPeers: () => ({ 'p1': { deviceId: 'peer-1', name: 'Peer One', host: '198.51.100.2', port: 51000, secret: 's1' } }),
    manualPeers: () => [],
    DEFAULT_PORT,
    log: { warn: (...a) => warns.push(a.join(' ')), error: (...a) => errors.push(a.join(' ')), info: () => {} }
  }
  const ne = makeNodeEvents(deps)
  ne.wireNodeEvents()
  return { ne, node, events, notifies, kicks, persists, addedPeers, securityPersists, warns, errors, deps, state }
}

test('round/server errors surface as loud sync events plus renderer notifications', () => {
  const { node, events, notifies, errors, warns } = harness()
  node.emit('round-error', { peer: 'p9', error: new Error('dial failed') })
  assert.deepEqual(events[0], ['round-error', { deviceId: 'p9', detail: 'dial failed' }])
  assert.deepEqual(notifies, ['round-error'])
  node.emit('server-error', Object.assign(new Error('EADDRINUSE'), { code: 'EADDRINUSE' }))
  assert.equal(events[1][0], 'server-error')
  assert.equal(events[1][1].code, 'EADDRINUSE')
  assert.equal(notifies.length, 2, 'server errors notify renderers too (round-3 review)')
  assert.ok(errors.length === 1 && warns.length === 1)
})

test('snapshot feed, round-done, peer online/offline, pair throttle and security entries map 1:1', () => {
  const { node, events, kicks, securityPersists } = harness()
  node.emit('round-done', { peer: 'p1', applied: 4 })
  assert.deepEqual(events[0], ['round-done', { deviceId: 'p1', applied: 4 }])
  node.emit('snapshot-sync', { peer: 'p1', direction: 'sent', rows: 9 })
  assert.deepEqual(events[1], ['snapshot-sync', { deviceId: 'p1', direction: 'sent', rows: 9 }])
  node.emit('peer-online', { deviceId: 'p1', name: 'P1', host: '198.51.100.2' })
  assert.equal(events[2][0], 'peer-online')
  assert.deepEqual(kicks, ['peer-online'], 'a peer coming online kicks a sync round')
  node.emit('peer-offline', { deviceId: 'p1' })
  node.emit('pair-throttled', { ip: '198.51.100.9' })
  assert.equal(events[4][0], 'pair-throttled')
  node.emit('security-entry', {})
  assert.equal(securityPersists.length, 1, 'security-ring entries schedule a throttled persist')
  node.emit('pair-rejected', { host: 'h', port: 1, reason: 'code mismatch' })
  assert.equal(events[5][1].reason, 'code mismatch')
})

test('paired-inbound refuses empty and self deviceIds before announcing anything', () => {
  const { node, events, persists, addedPeers } = harness()
  node.emit('paired-inbound', null)
  node.emit('paired-inbound', { deviceId: '' })
  node.emit('paired-inbound', { deviceId: 'self-id', host: '198.51.100.3', port: 51001, secret: 'sec' })
  assert.equal(events.length, 0, 'W43 F2: no success announcement behind the guards')
  assert.equal(persists.length, 0)
  assert.equal(addedPeers.length, 0)
})

test('paired-inbound registers the peer under ITS wire port (not our own listen port)', () => {
  const { node, events, persists, addedPeers, kicks } = harness({ statusPort: 59999 })
  node.emit('paired-inbound', { deviceId: 'peer-9', deviceName: 'P9', host: '198.51.100.9', port: 51009, secret: 'sec9' })
  assert.equal(events[0][0], 'pair-accepted')
  assert.equal(events[0][1].deviceId, 'peer-9')
  assert.deepEqual(persists[0], { deviceId: 'peer-9', name: 'P9', host: '198.51.100.9', port: 51009, secret: 'sec9' }, 'the inbound side persists the peer from the actual TCP remote address')
  assert.deepEqual(addedPeers[0], { deviceId: 'peer-9', name: 'P9', host: '198.51.100.9', port: 51009, secret: 'sec9' })
  assert.deepEqual(addedPeers[1], { pairSuccess: 'peer-9' }, 'onPairSuccess clears hibernate/backoff queued against the peer')
  assert.deepEqual(kicks, ['paired-inbound'])
})

test('paired-inbound falls back to the node status port for legacy peers without a wire port', () => {
  const { node, persists } = harness({ statusPort: 59999 })
  node.emit('paired-inbound', { deviceId: 'legacy', host: '198.51.100.4', port: 0 }) // invalid port
  assert.equal(persists[0].port, 59999, 'legacy peer (no valid listenPort) falls back to OUR port as before per-instance ports')
  const h2 = harness({ statusPort: 59999 })
  h2.node.emit('paired-inbound', { deviceId: 'legacy2', host: 'h2', port: 70000 }) // out of range
  assert.equal(h2.persists[0].port, 59999)
})

test('paired-inbound persist failures are loud but never throw out of the handler', () => {
  const base = harness()
  const h = harness({}) // fresh module instance with a throwing persist door from the start
  h.deps.persistPairedPeer = () => { throw new Error('disk full') }
  const ne2 = makeNodeEvents(h.deps)
  ne2.wireNodeEvents()
  h.node.emit('paired-inbound', { deviceId: 'peer-x', host: 'h', port: 1 })
  assert.ok(h.warns.some(w => w.includes('paired-inbound persist failed')))
  void base
})

test('peer-connected refreshes the peer address; an invalid listenPort stays null (never our own port)', () => {
  const { node, persists, addedPeers } = harness()
  node.emit('peer-connected', { deviceId: 'peer-1', host: '198.51.100.7', listenPort: 51007 })
  assert.deepEqual(persists[0], { deviceId: 'peer-1', host: '198.51.100.7', port: 51007 })
  assert.deepEqual(addedPeers[0], { deviceId: 'peer-1', host: '198.51.100.7', port: 51007 }, 'a changed address re-registers the live entry')
  const h2 = harness()
  h2.node.emit('peer-connected', { deviceId: 'peer-1', host: '198.51.100.7' }) // legacy: no listenPort
  assert.equal(h2.persists[0].port, null, 'absent listenPort keeps the previous record port (split-port self-dial fix)')
  h2.node.emit('peer-connected', { deviceId: 'peer-1', host: '198.51.100.7', listenPort: -3 })
  assert.equal(h2.persists[1].port, null)
})

test('peer-connected skips self and empty ids and never throws when persist fails', () => {
  const { node, persists } = harness()
  node.emit('peer-connected', { deviceId: 'self-id', host: 'x' })
  node.emit('peer-connected', null)
  node.emit('peer-connected', { deviceId: '' })
  assert.equal(persists.length, 0)
  const h2 = harness({})
  h2.deps.persistPairedPeer = () => { throw new Error('boom') }
  const ne2 = makeNodeEvents(h2.deps)
  ne2.wireNodeEvents()
  h2.node.emit('peer-connected', { deviceId: 'peer-2', host: 'h', listenPort: 1 })
  assert.ok(h2.warns.some(w => w.includes('peer-connected persist failed')))
})

test('peer-unauthorized is terminal: the Device Center flips the peer to unpaired', () => {
  const { node, events } = harness()
  node.emit('peer-unauthorized', { deviceId: 'p3', host: 'h' })
  assert.deepEqual(events, [['peer-unauthorized', { deviceId: 'p3', host: 'h', terminal: true }]])
})

test('restorePeers re-adds manual and paired peers, skipping self, hostless and broken rows', () => {
  const deps = harness().deps
  deps.manualPeers = () => [{ host: '198.51.100.20', port: '51020' }, { host: '198.51.100.21', port: 'not-a-number' }]
  deps.loadPairedPeers = () => ({
    a: { deviceId: 'self-id', host: 'h', port: 1 },
    b: { deviceId: 'p-x', host: '', port: 2 },
    c: null,
    d: { deviceId: 'peer-ok', host: '198.51.100.30', port: 'junk', secret: 's' },
    p1: { deviceId: 'peer-1', name: 'Peer One', host: '198.51.100.2', port: 51000, secret: 's1' }
  })
  const h = harness({})
  h.deps.manualPeers = deps.manualPeers
  h.deps.loadPairedPeers = deps.loadPairedPeers
  const ne2 = makeNodeEvents(h.deps)
  ne2.restorePeers('self-id')
  assert.deepEqual(h.addedPeers[0], { deviceId: 'manual-198.51.100.20:51020', host: '198.51.100.20', port: 51020 })
  assert.ok(Number.isNaN(h.addedPeers[1].port), 'manual peers pass the port through verbatim (no default fallback in that branch)')
  const paired = h.addedPeers.filter(p => p.deviceId === 'peer-1')
  assert.equal(paired.length, 1, 'the paired peer table is restored after restart')
  assert.equal(paired[0].port, 51000)
  const ids = h.addedPeers.map(p => p.deviceId)
  assert.equal(ids.filter(x => x === 'peer-ok').length, 1, 'a junk paired port still restores (default port)')
  assert.equal(ids.includes('peer-1'), true)
  // self / hostless / null rows are skipped entirely
  assert.ok(!ids.includes('self-id') && !ids.includes('p-x'))
})

test('restorePeers degrades to an empty table when the paired load throws and isolates per-peer failures', () => {
  const deps = harness().deps
  deps.loadPairedPeers = () => { throw new Error('torn settings row') }
  const h1 = harness({})
  h1.deps.loadPairedPeers = deps.loadPairedPeers
  const ne1 = makeNodeEvents(h1.deps)
  ne1.restorePeers('self-id')
  assert.ok(h1.warns.some(w => w.includes('paired peer table load failed')), 'the load failure is logged, not thrown')
  assert.ok(Array.isArray(h1.addedPeers), 'restorePeers returned normally with an empty paired table')
  // per-peer isolation: one broken addPeer must not skip the rest
  const h = harness({})
  h.deps.loadPairedPeers = () => ({ p: { deviceId: 'bad', host: 'h', port: 1 }, q: { deviceId: 'good', host: 'g', port: 2 } })
  const originalAdd = h.node.addPeer
  h.node.addPeer = p => { if (p.deviceId === 'bad') throw new Error('peer table full'); return originalAdd(p) }
  const ne2 = makeNodeEvents(h.deps)
  ne2.restorePeers('self-id')
  assert.ok(h.addedPeers.some(p => p.deviceId === 'good'), 'one broken peer does not skip the others')
  assert.ok(h.warns.some(w => w.includes('paired peer restore failed')))
})
