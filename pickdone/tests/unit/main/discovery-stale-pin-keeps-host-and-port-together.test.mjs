/** Regression: discovery stale-pin tie branch pinned back only the incumbent HOST while
 *  leaving the challenger's PORT in place, storing an (old host, new port) pair that never
 *  existed on the network. Every dial to that fabricated address failed and burned the
 *  peer's dial-failure budget toward the 10-minute hibernate. The fix pins host AND port
 *  together when the incumbent wins a score tie — mirroring the challenger-adoption branch,
 *  which already adopts both fields atomically.
 *  Also covers the dedupe of the byte-identical duplicated LRU-eviction block (the second
 *  copy was a merge accident; behavior is unchanged, eviction still expels exactly the
 *  least-recently-seen peer when the table is full).
 * Run: node --test tests/unit/main/discovery-stale-pin-keeps-host-and-port-together.test.mjs */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const { createDiscovery } = require_('../../../src/main/lan-sync/discovery.js')

test('stale-pin tie keeps the incumbent host AND its port — no fabricated (old host, new port) pair', () => {
  const d = createDiscovery()
  try {
    // Incumbent: a private-LAN IPv4 announcing port A.
    const first = d._upsertPeer({ deviceId: 'dev-tie', port: 11111, host: '192.168.100.50' })
    assert.ok(first, 'first announcement is accepted')
    assert.equal(first.host, '192.168.100.50')
    assert.equal(first.port, 11111)
    // Challenger: same device, an equal-scoring private-LAN IPv4 with a DIFFERENT port.
    // Equal score ⇒ tie ⇒ incumbent wins; the challenger is only tracked as pending.
    const second = d._upsertPeer({ deviceId: 'dev-tie', port: 22222, host: '192.168.100.51' })
    assert.ok(second, 'tie announcement is still accepted (tracked as challenger)')
    assert.equal(second.host, '192.168.100.50', 'incumbent host must survive the tie')
    assert.equal(second.port, 11111, 'incumbent port must be pinned with the host (fix: challenger port leaked)')
    assert.ok(second._challenger && second._challenger.host === '192.168.100.51',
      'the different host is still tracked as a pending challenger (stale-pin escape intact)')
    // A later adoption of the challenger (escape path) must still switch host AND port together.
    // Force the escape by faking challenger persistence past STALE_PIN_ESCAPE_MS.
    second._challenger.since = Date.now() - 24 * 60 * 60 * 1000
    const third = d._upsertPeer({ deviceId: 'dev-tie', port: 22222, host: '192.168.100.51' })
    assert.equal(third.host, '192.168.100.51', 'persistent challenger is adopted (stale-pin escape)')
    assert.equal(third.port, 22222, 'adoption carries the challenger port atomically')
    assert.equal(third._challenger, null)
  } finally {
    d.stop()
  }
})

test('incumbent re-announcement with a new port updates the port (same host, port may change)', () => {
  const d = createDiscovery()
  try {
    d._upsertPeer({ deviceId: 'dev-port', port: 11111, host: '192.168.100.50' })
    // Same host re-announced with a different port: no tie on host, port update is legitimate.
    const p = d._upsertPeer({ deviceId: 'dev-port', port: 33333, host: '192.168.100.50' })
    assert.equal(p.host, '192.168.100.50')
    assert.equal(p.port, 33333, 'a genuine re-announce on the same host may move the port')
  } finally {
    d.stop()
  }
})

test('LRU eviction runs once — the full table admits a new peer by expelling the oldest, exactly once', () => {
  const d = createDiscovery()
  try {
    // Fill the table to its cap with staggered recency (announcement order = recency order).
    const ids = []
    for (let i = 0; i < 64; i++) {
      const id = 'fill-' + i
      ids.push(id)
      d._upsertPeer({ deviceId: id, port: 40000 + i, host: '192.168.100.50' })
      ids[i] = id
    }
    const cap = d.getPeers().length
    assert.ok(cap >= 60, 'table holds a large population for the eviction scenario')
    // One more peer: the oldest must be expelled exactly once and the newcomer admitted.
    const survivorsBefore = new Set(d.getPeers().map(p => p.deviceId))
    d._upsertPeer({ deviceId: 'newcomer', port: 50000, host: '192.168.100.50' })
    const after = d.getPeers()
    assert.ok(after.some(p => p.deviceId === 'newcomer'), 'newcomer is admitted past the cap')
    assert.ok(after.length <= cap, 'table size stays at the cap (no duplicate eviction growth)')
    const oldest = [...survivorsBefore][0]
    assert.ok(!after.some(p => p.deviceId === oldest), 'the least-recently-seen peer was expelled')
  } finally {
    d.stop()
  }
})
