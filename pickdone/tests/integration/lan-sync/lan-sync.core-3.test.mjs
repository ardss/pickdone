// Consolidated unit suite (lan-sync, 8 pure modules).
import { describe, test } from 'vitest'
import assert from "node:assert/strict"
import path from "node:path"
import { createRequire } from "node:module"
import { readFileSync as __u0_readFileSync } from "node:fs"
import { mergeBlobMetaValue as __u3_mergeBlobMetaValue, isUnionMergeMetaKey as __u3_isUnionMergeMetaKey } from "../../../shared/blob-union-merge.mjs"
import { EventEmitter as __u6_EventEmitter } from "node:events"

describe("status-payload-contract", () => {
  const readFileSync = __u0_readFileSync
  const ROOT = path.resolve(import.meta.dirname, '../../..')
  const require = createRequire(import.meta.url)
  const { createLanSyncNode } = require(path.join(ROOT, 'src/main/lan-sync/index.js'))

  const PAYLOAD_SRC = readFileSync(path.join(ROOT, 'src/main/lan-sync-bootstrap.js'), 'utf8')
  const TAB_SRC = readFileSync(path.join(ROOT, 'renderer/js/components/settings/SettingsSyncTab.vue'), 'utf8')
  const CLI_SRC = readFileSync(path.join(ROOT, 'cli/lib-sync.cjs'), 'utf8')

  /** Fields the payload contract must provide at the top level (renderer + CLI consumers). */
  const REQUIRED_FIELDS = [
    'enabled', 'deviceId', 'deviceName', 'hasPairingSecret', // getSettingsPayload spread (`...s`)
    'listening', 'port', 'self',
    'peers', 'discovered', 'recent', 'security', 'flushQuarantine', 'pendingPair',
    'lastRoundAt', 'lastError',
  ]

  test('contract: the node getStatus() provides the node-side fields the payload reassembles', () => {
    const node = createLanSyncNode({
      deviceId: 'contract-node', name: 'Contract', pairingSecret: 'contract-secret',
      port: 0, host: '127.0.0.1',
      discoverFn: { startAdvertising() {}, discover() {}, stop() {}, getPeers: () => [] },
      ingestSegment: () => {}, ingestSnapshot: () => {}, buildSegments: () => [],
    })
    const st = node.getStatus()
    for (const f of ['listening', 'port', 'self', 'peers', 'discovered', 'recent', 'security', 'lastRoundAt', 'lastError']) {
      assert.ok(f in st, `node.getStatus() must provide ${f} — the payload cannot reassemble what the node lacks`)
    }
  })

  test('contract: getStatusPayload provides every REQUIRED field (both node-less and node branches)', () => {
    // precise pins on the reassembly block: each payload field is EXPLICITLY carried
    for (const [field, literal] of [
      ['discovered', 'discovered: st.discovered || []'],
      ['peers', 'peers: (st.peers ||'],
      ['flushQuarantine', 'flushQuarantine,'],
      ['pendingPair', 'pendingPair,'],
      ['dbHealthy', 'dbHealthy,'],
      ['self', 'self: st.self'],
      ['listening', 'listening: st.listening'],
      ['lastRoundAt', 'lastRoundAt: st.lastRoundAt'],
      ['lastError', 'lastError: st.lastError'],
    ]) {
      assert.ok(PAYLOAD_SRC.includes(literal), `getStatusPayload must carry "${field}" (${literal}) — the field-by-field reassembly silently drops anything not spelled out (the 2026-10-09 discovered[] loss)`)
    }
    // node-less branch must not regress either: the empty-node return spells discovered too
    const nodeLess = PAYLOAD_SRC.slice(PAYLOAD_SRC.indexOf('if (!state.node)'), PAYLOAD_SRC.indexOf('const st = state.node.getStatus()'))
    assert.ok(nodeLess.includes('discovered: []'), 'the node-less branch must provide discovered: [] (UI opens the tab while sync is off)')
  })

  test('contract: every status.<field> the RENDERER reads is a provided payload field', () => {
    // collect the top-level status fields the tab actually reads
    const reads = new Set()
    for (const m of TAB_SRC.matchAll(/status && status\.(\w+)/g)) reads.add(m[1])
    for (const m of TAB_SRC.matchAll(/this\.status\.(\w+)/g)) reads.add(m[1])
    assert.ok(reads.size >= 5, 'sanity: the scan found the tab\'s real reads, got ' + [...reads].join(','))
    // computed shorthands route through `status && status.X` — anything else is a new read
    const unknown = [...reads].filter(f => !REQUIRED_FIELDS.includes(f))
    assert.deepEqual(unknown, [], `SettingsSyncTab reads status.${unknown[0]} but the payload contract does not provide it — either the payload dropped a field (fix the payload) or the read is stale (fix the tab)`)
  })

  test('contract: every st.<field> the CLI reads is a provided payload field', () => {
    const reads = new Set()
    for (const m of CLI_SRC.matchAll(/\bst\.(\w+)/g)) reads.add(m[1])
    // CLI also gets settings-level fields via the same payload (`...s` spread)
    const unknown = [...reads].filter(f => !REQUIRED_FIELDS.includes(f))
    assert.deepEqual(unknown, [], `cli/lib-sync.cjs reads st.${unknown[0]} but the payload contract does not provide it`)
  })
})

describe("tomato-tombstone-snapshot-round-trip", () => {
  const require = createRequire(import.meta.url)
  const { __test } = require('../../../src/main/lan-sync-bootstrap.js')

  const LIVE_TOMATO = {
    tomatoId: 't1', endTime: 1700000000000, dateKey: '2023-11-14', focus: '', focusTaskId: 'task1',
    focusDuration: 25, rest: 5, restDuration: 5, succeed: true, manual: false, status: 'local', abandonReason: '', updatedAt: 1000,
  }

  function mockState (tables = {}, writeImpl = {}) {
    const calls = []
    const pendingWrites = { todos: [], settings: [], tomatoes: [], categories: [], plans: [], filters: [] }
    const db = {
      calls,
      call (op, params) {
        calls.push({ op, params })
        if (tables[op]) return tables[op](params)
        if (writeImpl[op]) return writeImpl[op](params)
        return null
      },
    }
    const state = {
      db, pendingWrites, applyCache: null, engine: null, node: null, timers: [],
      peerWatermarks: new Map(), pendingToSeq: 0, deviceId: 'dev-local',
      getWindowSenders: () => [],
    }
    __test.setState(state)
    return { state, calls, pendingWrites }
  }

  const EMPTY = {
    getAll: () => [], settingsRowsAll: () => [], tomatoAll: () => [], tomatoTombstones: () => [],
    categoriesAllRows: () => [], planTombstones: () => [], filterTombstones: () => [], planAll: () => [], filterList: () => [], listMetaKeys: () => [],
    getMeta: () => null, syncOplogSince: () => [],
  }

  test('egress: allRows carries tomato tombstones as deleted pointer rows (data:null)', () => {
    mockState({
      ...EMPTY,
      tomatoAll: () => [LIVE_TOMATO],
      tomatoTombstones: () => [{ tomatoId: 't2', updatedAt: 2000, deletedAt: 2000 }],
    })
    const rows = __test.allRows().filter(r => r.entity === 'tomato')
    const live = rows.find(r => r.id === 't1')
    const dead = rows.find(r => r.id === 't2')
    assert.ok(live && live.deleted === false && live.data && live.data.tomatoId === 't1', 'live record exports with payload')
    assert.ok(dead, 'tombstoned record MUST be part of snapshot rows (was the resurrection gap)')
    assert.equal(dead.deleted, true)
    assert.equal(dead.deletedAt, 2000)
    assert.equal(dead.data, null, 'tombstones export as pointers; sync-apply lands them via tomatoRemoveByIds')
  })

  test('ingress: peer stale LIVE row loses against local tombstone — no resurrect write', () => {
    const m = mockState({
      ...EMPTY,
      // Local record is deleted: tomatoAll (deleted=0) does not list it; only the tombstone read does.
      tomatoTombstones: () => [{ tomatoId: 't1', updatedAt: 2000, deletedAt: 2000 }],
    })
    void m
    const ok = __test.applyRow({
      entity: 'tomato', id: 't1', seq: 9, ts: 1000, updatedAt: 1000, deleted: false, deletedAt: 0,
      deviceId: 'peer', data: { ...LIVE_TOMATO },
    })
    assert.equal(ok, false, 'local tombstone stands (merge reports "local version wins")')
    assert.equal(m.pendingWrites.tomatoes.length, 0, 'stale live row must NOT land via tomatoAppendMany (deleted=0 upsert = resurrection)')
    assert.equal(m.calls.find(c => c.op === 'tomatoAppendMany'), undefined)
  })

  test('ingress: inbound tombstone pointer deletes a peer-stale live record (snapshot-to-fresh-B)', () => {
    const m = mockState({
      ...EMPTY,
      // Fresh B still has the record live (it missed the delete increment)
      tomatoAll: () => [LIVE_TOMATO],
    })
    const ok = __test.applyRow({
      entity: 'tomato', id: 't1', seq: 9, ts: 2000, updatedAt: 2000, deleted: true, deletedAt: 2000,
      deviceId: 'peer-A', data: null,
    })
    assert.equal(ok, true)
    assert.equal(m.pendingWrites.tomatoes.length, 0)
    const remove = m.calls.find(c => c.op === 'tomatoRemoveByIds')
    assert.ok(remove, 'tombstone pointer lands via tomatoRemoveByIds — record stays deleted on B')
    // D11 finding 2: the delete carries the winner's stamps (no local-now re-stamp)
    assert.deepEqual(remove.params, [{ tomatoId: 't1', deletedAt: 2000, updatedAt: 2000 }])
  })

  test('LWW preserved: a peer live row NEWER than the local tombstone legitimately wins', () => {
    const m = mockState({
      ...EMPTY,
      tomatoTombstones: () => [{ tomatoId: 't1', updatedAt: 1000, deletedAt: 1000 }],
    })
    const ok = __test.applyRow({
      entity: 'tomato', id: 't1', seq: 9, ts: 3000, updatedAt: 3000, deleted: false, deletedAt: 0,
      deviceId: 'peer', data: { ...LIVE_TOMATO, focusDuration: 50, updatedAt: 3000 },
    })
    assert.equal(ok, true)
    assert.equal(m.pendingWrites.tomatoes.length, 1, 'newer live edit beats the older tombstone (delete-wins is not delete-always)')
    assert.equal(m.pendingWrites.tomatoes[0].focusDuration, 50)
  })
})

describe("tomb-copy", () => {
  const require = createRequire(import.meta.url)
  const syncApply = require('../../../src/main/sync-apply.js')

  function tombstoneState () {
    const state = {
      deviceId: 'local-device',
      localUserId: null,
      pendingWrites: { todos: [], settings: [], tomatoes: [], categories: [], plans: [], filters: [] },
      db: { call (op) { return op === 'getAll' ? [] : null } }
    }
    // The local row is a TOMBSTONE (delete:1) whose last content was 'Deleted while peer edited'
    const local = {
      taskId: 'tid_tomb_1', taskContent: 'Deleted while peer edited', updateTime: 1000,
      delete: 1, deletedAt: 1200, deleted: 1
    }
    const todoMap = new Map([['tid_tomb_1', local]])
    state.applyCache = { todo: id => todoMap.get(String(id)) }
    return state
  }

  const newerLive = {
    entity: 'todo',
    id: 'tid_tomb_1',
    seq: 9,
    ts: 5000,
    updatedAt: 5000,
    deleted: false,
    deletedAt: 0,
    data: { taskId: 'tid_tomb_1', taskContent: 'Peer edit wins', updateTime: 5000, delete: 0 }
  }

  test('inbound newer live row over a local tombstone: winner lands AND a tombstoned conflict copy of the old content is minted', () => {
    const state = tombstoneState()
    assert.equal(syncApply.applyRowSafe(state, newerLive), true, 'the strictly newer live row applies (LWW untouched)')
    const copy = state.pendingWrites.todos.find(t => String(t.taskId || '').includes('-conflict-'))
    assert.ok(copy, 'a conflict copy was minted')
    assert.equal(copy.taskContent, 'Deleted while peer edited', 'copy preserves the tombstone last content')
    assert.equal(copy.delete, 1, 'copy is tombstoned (recycle bin, delete-wins keeps it out of the live list)')
    assert.notEqual(copy.taskId, 'tid_tomb_1', 'copy id cannot clobber the winning row')
  })

  test('the resurrection conflict is counted in the applied round for the UI toast', () => {
    const state = tombstoneState()
    syncApply.applyRowSafe(state, newerLive)
    const round = syncApply.consumeAppliedRound(state)
    assert.ok(round, 'a round summary was produced')
    const conflict = (round.conflicts || []).find(c => c.entity === 'todo')
    assert.ok(conflict, 'round summary reports the todo conflict')
  })

  test('idempotent: re-applying the same inbound row mints no second copy', () => {
    const state = tombstoneState()
    syncApply.applyRowSafe(state, newerLive)
    state.pendingWrites.todos.splice(0).forEach(t => { state.dbCallFlushed = state.dbCallFlushed || []; state.dbCallFlushed.push(t) })
    const flushed = state.dbCallFlushed
    const origCall = state.db.call.bind(state.db)
    state.db.call = op => (op === 'getAll' ? flushed : origCall(op))
    syncApply.applyRowSafe(state, newerLive)
    const copies = state.pendingWrites.todos.filter(t => String(t.taskId || '').includes('-conflict-'))
    assert.equal(copies.length, 0, 'equivalent committed copy suppresses a second mint')
  })

  test('identical-content edge: an inbound live row byte-identical to the deleted content spawns no copy', () => {
    const state = tombstoneState()
    const sameContent = {
      ...newerLive,
      data: { taskId: 'tid_tomb_1', taskContent: 'Deleted while peer edited', updateTime: 5000, delete: 0 }
    }
    syncApply.applyRowSafe(state, sameContent)
    const copies = state.pendingWrites.todos.filter(t => String(t.taskId || '').includes('-conflict-'))
    assert.equal(copies.length, 0, 'nothing was lost, no copy')
  })

  /* ---------- plan/filter twin (2026-10-08): keep the tombstone when the delete is fresher ----------
   * plan/filter tombstones hydrate with data:null (no content to copy into a recycle-bin row), so
   * the todo-style conflict-copy bridge cannot apply. Without the guard, a peer live row that won
   * LWW against the tombstone's (possibly stale) updatedAt resurrected the deleted chip/filter via
   * planAddMany's `ON CONFLICT ... SET deleted=0` — the deletion was lost on BOTH ends. When the
   * local delete is FRESHER than the inbound live edit (deletedAt > updatedAt — the peer authored
   * its edit before our deletion and simply had not seen it), delete-wins keeps the tombstone. */

  function planTombstoneState (tombRow) {
    const state = {
      deviceId: 'local-device',
      localUserId: null,
      pendingWrites: { todos: [], settings: [], tomatoes: [], categories: [], plans: [], filters: [] },
      db: { call () { return null } }
    }
    const tombMap = new Map([['pl_tomb_1', tombRow]])
    state.applyCache = { plan: () => null, planTomb: id => tombMap.get(String(id)) }
    return state
  }

  test('plan chip: a live edit OLDER than the local delete does not resurrect the tombstone (delete-wins)', () => {
    // tombstone carries a stale updatedAt (legacy delete bumped deletedAt but not updatedAt):
    // plain LWW on updatedAt would hand the win to the inbound live row (1100 > 1000)
    const state = planTombstoneState({ id: 'pl_tomb_1', updatedAt: 1000, deletedAt: 1200 })
    const peerEdit = {
      entity: 'plan', id: 'pl_tomb_1', seq: 9, ts: 5000, updatedAt: 1100,
      deleted: false, deletedAt: 0, data: { id: 'pl_tomb_1', taskId: 't1', day: '2026-10-08', mm: 540, updatedAt: 1100 }
    }
    assert.equal(syncApply.applyRowSafe(state, peerEdit), false, 'the tombstone stands (deletion never silently lost)')
    assert.equal(state.pendingWrites.plans.length, 0, 'no resurrecting planAddMany row is buffered')
  })

  test('plan chip: a strictly NEWER peer live edit still applies (LWW untouched when the delete is older)', () => {
    const state = planTombstoneState({ id: 'pl_tomb_1', updatedAt: 1000, deletedAt: 1200 })
    const peerEdit = {
      entity: 'plan', id: 'pl_tomb_1', seq: 9, ts: 5000, updatedAt: 5000,
      deleted: false, deletedAt: 0, data: { id: 'pl_tomb_1', taskId: 't1', day: '2026-10-08', mm: 540, updatedAt: 5000 }
    }
    assert.equal(syncApply.applyRowSafe(state, peerEdit), true, 'a genuinely newer live edit wins over the older deletion')
    assert.equal(state.pendingWrites.plans.length, 1, 'the winner lands through the bulk buffer')
  })

  test('filter: same delete-wins shape over a live edit older than the local delete', () => {
    const state = planTombstoneState(null)
    const tombMap = new Map([['7', { id: 7, updatedAt: 1000, deletedAt: 1200 }]])
    state.applyCache = { filter: () => null, filterTomb: id => tombMap.get(String(id)) }
    const peerEdit = {
      entity: 'filter', id: '7', seq: 9, ts: 5000, updatedAt: 1100,
      deleted: false, deletedAt: 0, data: { id: 7, name: 'peer edit', updatedAt: 1100 }
    }
    assert.equal(syncApply.applyRowSafe(state, peerEdit), false, 'the filter tombstone stands')
    assert.equal(state.pendingWrites.filters.length, 0, 'no resurrecting filterPutMany row is buffered')
  })
})

describe("tombstone-horizon-content-derived", () => {
  const mergeBlobMetaValue = __u3_mergeBlobMetaValue
  const isUnionMergeMetaKey = __u3_isUnionMergeMetaKey
  const KEY = 'projectDocs:cat-w89'
  const RETENTION = 30 * 24 * 3600 * 1000

  test('a tombstone older than the blob horizon is pruned once a fresher stamp rides the blob', () => {
    const now = Date.now()
    const blob = JSON.stringify([
      { id: 'd1', title: 'x', deleted: true, deletedAt: now - RETENTION - 3600 * 1000 },
      { id: 'd2', title: 'live', updatedAt: now }
    ])
    const merged = JSON.parse(mergeBlobMetaValue(KEY, blob, blob))
    assert.equal(merged.length, 1, 'stale tombstone pruned against the content horizon')
    assert.equal(merged[0].id, 'd2')
  })

  test('a tombstone within the horizon of the blob max stamp is kept', () => {
    const now = Date.now()
    const blob = JSON.stringify([
      { id: 'd1', title: 'x', deleted: true, deletedAt: now - RETENTION + 3600 * 1000 },
      { id: 'd2', title: 'live', updatedAt: now }
    ])
    assert.equal(JSON.parse(mergeBlobMetaValue(KEY, blob, blob)).length, 2, 'fresh-enough tombstone kept')
  })

  test('the prune decision is a function of the blob pair alone (day-shift invariant)', () => {
    // The exact failure mode: peers materializing the same pair on different days. The decision
    // must depend only on stamps carried IN the blob — prove it by shifting every stamp and
    // wall-clock equally: the merged output must be identical.
    const t0 = 1_700_000_000_000
    const blobAtT0 = JSON.stringify([
      { id: 'd1', title: 'x', deleted: true, deletedAt: t0 - RETENTION - 1000 },
      { id: 'd2', title: 'live', updatedAt: t0 }
    ])
    const shift = 3 * 24 * 3600 * 1000 // "three days later" on the peer
    const blobAtT3 = JSON.stringify([
      { id: 'd1', title: 'x', deleted: true, deletedAt: t0 + shift - RETENTION - 1000 },
      { id: 'd2', title: 'live', updatedAt: t0 + shift }
    ])
    const a = JSON.parse(mergeBlobMetaValue(KEY, blobAtT0, blobAtT0))
    const bRaw = JSON.parse(mergeBlobMetaValue(KEY, blobAtT3, blobAtT3))
    // Normalize the uniform wall-clock shift away, then compare content-wise.
    const b = JSON.parse(JSON.stringify(bRaw.map(m => {
      const out = { ...m }
      if (out.updatedAt != null) out.updatedAt -= shift
      if (out.deletedAt != null) out.deletedAt -= shift
      return out
    })))
    assert.equal(a.length, b.length, 'same relative ages → same prune decision regardless of absolute wall clock')
    assert.equal(a.length, 1)
    assert.deepEqual(a, b, 'outputs are content-identical (ids/stamps equal after the uniform shift)')
  })

  test('a blob holding only its own old tombstone keeps it (no fresher stamp to age it out)', () => {
    const old = Date.now() - 2 * RETENTION
    const blob = JSON.stringify([{ id: 'd1', title: 'x', deleted: true, deletedAt: old }])
    assert.equal(JSON.parse(mergeBlobMetaValue(KEY, blob, blob)).length, 1, 'kept until a demonstrably fresher stamp arrives')
  })

  test('argument-order independence still holds for tombstone pruning', () => {
    const now = Date.now()
    const local = JSON.stringify([{ id: 'd1', title: 'x', deleted: true, deletedAt: now - RETENTION - 1000 }])
    const incoming = JSON.stringify([{ id: 'd1', title: 'x', deleted: true, deletedAt: now - RETENTION - 1000 }, { id: 'd2', title: 'y', updatedAt: now }])
    assert.equal(mergeBlobMetaValue(KEY, local, incoming), mergeBlobMetaValue(KEY, incoming, local), 'merge(A,B) === merge(B,A) byte-identically')
    assert.ok(isUnionMergeMetaKey(KEY))
  })
})

describe("transport-buffer-budget", () => {
  const require = createRequire(import.meta.url)
  const transport = require('../../../src/main/lan-sync/transport.js')
  const { createLanServer, connect, __setLineBufferBudget, LINE_BUFFER_BUDGET_BYTES } = transport
  const { deriveAuthCode } = require('../../../src/main/lan-sync/pairing.js')

  const SECRET = 'pairing-secret-alpha'
  const SERVER_DEVICE = 'device-server'

  async function listen (server) {
    await new Promise((resolve) => server.on('listening', resolve))
    return server.port
  }

  /** Dial + authenticate one client. Resolves once hello-ack ok (line cap raised to 32MB). */
  function authClient (port, deviceId) {
    return new Promise((resolve, reject) => {
      const client = connect('127.0.0.1', port, {
        deviceId,
        authCode: deriveAuthCode(SECRET, deviceId),
        pairingSecret: SECRET
      })
      client.on('ready', () => resolve(client))
      client.on('error', reject)
      client.on('rejected', (m) => reject(new Error('unexpected rejection: ' + JSON.stringify(m))))
    })
  }

  test('C4: the aggregate budget default is 64MB (2 legit 32MB rounds fit, 64x32MB does not)', () => {
    assert.equal(LINE_BUFFER_BUDGET_BYTES, 64 * 1024 * 1024)
  })

  test('C4: pushing the AGGREGATE past the cap closes the offending socket, not the innocent one', async () => {
    // Shrink the budget for the test (restored in finally): two authenticated readers, each
    // buffering 40KB of an unterminated line — the second one crosses the 64KB aggregate.
    const savedCap = 64 * 1024 * 1024
    __setLineBufferBudget(64 * 1024)
    const closed = []
    const drip = 'x'.repeat(40 * 1024)
    let firstReceivedBytes = 0
    let resolveFirstReceived
    const firstReceived = new Promise(resolve => { resolveFirstReceived = resolve })
    const server = createLanServer({
      port: 0,
      host: '127.0.0.1',
      deviceId: SERVER_DEVICE,
      pairingSecret: SECRET,
      getHandler: () => () => {},
      onPeer: (peer, socket) => {
        if (peer.deviceId === 'device-a') {
          socket.on('data', chunk => {
            firstReceivedBytes += chunk.length
            if (firstReceivedBytes >= drip.length) resolveFirstReceived()
          })
        }
        socket.on('close', () => closed.push(peer.deviceId))
      }
    })
    let first = null
    let second = null
    try {
      const port = await listen(server)
      first = await authClient(port, 'device-a')
      second = await authClient(port, 'device-b')
      // Each drip is unterminated (no '\n'), so the bytes stay buffered in the reader.
      // Wait until the server has actually buffered device-a's 40KB before device-b writes, so TCP
      // packet ordering cannot flip which socket crosses the 64KB aggregate cap.
      first.send({ type: 'ping' })
      first._socket.write(drip)
      await firstReceived
      second._socket.write(drip)
      // Give the second reader's feed a tick to trip the aggregate gate.
      // 10s window (was 2s): this waits FOR an event (close), so a wider window only adds
      // patience — a regression (aggregate gate never fires) still fails after the wait.
      // Under full-pool contention the loopback handshake + auth + drip + close propagation
      // crossed 2s (2026-10-23 03:37 acceptance pass 1 red).
      const secondClosed = await new Promise((resolve) => {
        const t = setTimeout(() => resolve(false), 10000)
        second._socket.once('close', () => { clearTimeout(t); resolve(true) })
      })
      assert.equal(secondClosed, true, 'red before the fix: no aggregate budget — both readers could buffer freely')
      // Settle window before the negative assertion (absence of a close): longer = STRONGER,
      // since it gives a hypothetical wrong late close more room to show up.
      // [load-budget 2026-10-31] poll, not a bare sleep — fail fast if the innocent reader is
      // killed mid-window; the pass path still burns the full window (absence needs it).
      for (let t0 = Date.now(); Date.now() - t0 < 500;) {
        if (first._socket.destroyed) break // final assert names it
        await new Promise((r) => setTimeout(r, 50))
      }
      assert.equal(first._socket.destroyed, false, 'the innocent reader (under the aggregate) is untouched')
      assert.deepEqual(closed.includes('device-b'), true)
    } finally {
      __setLineBufferBudget(savedCap)
      try { if (first) await first.close() } catch { /* already closed */ }
      try { if (second) await second.close() } catch { /* already closed */ }
      await server.close()
    }
  })

  test('C4: a single legitimate large buffer under the default budget is never closed', async () => {
    const server = createLanServer({
      port: 0, host: '127.0.0.1', deviceId: SERVER_DEVICE, pairingSecret: SECRET,
      getHandler: () => () => {}
    })
    let client = null
    try {
      const port = await listen(server)
      client = await authClient(port, 'device-solo')
      // 4MB buffered unterminated — far under the 64MB default aggregate.
      client._socket.write('y'.repeat(4 * 1024 * 1024))
      // Settle window before the negative assertion — see the 500ms rationale in the C4 test above.
      // [load-budget 2026-10-31] poll, not a bare sleep — fail fast on a wrong close, full window on pass.
      for (let t0 = Date.now(); Date.now() - t0 < 500;) {
        if (client._socket.destroyed) break // final assert names it
        await new Promise((r) => setTimeout(r, 50))
      }
      assert.equal(client._socket.destroyed, false, 'solo round buffering is business as usual')
    } finally {
      try { if (client) await client.close() } catch { /* already closed */ }
      await server.close()
    }
  })
})

describe("transport-client-error-guard", () => {
  const require_ = createRequire(import.meta.url)

  test('connect to a refused port WITHOUT an error listener → close, no uncaught error', async () => {
    const transport = require_('../../../src/main/lan-sync/transport.js')
    await new Promise((resolve, reject) => {
      const em = transport.connect('127.0.0.1', 1, { deviceId: 'd14c5', authCode: 'x', pairingSecret: 'y', timeoutMs: 3000 })
      const timer = setTimeout(() => reject(new Error('no close within 5s')), 5000)
      em.on('close', () => { clearTimeout(timer); resolve() })
      em.on('ready', () => { clearTimeout(timer); reject(new Error('unexpected ready')) })
      // NOTE: deliberately NO 'error' listener — an unguarded re-emit crashes the test process
    })
  })

  test('WITH an error listener the error event still fires (contract preserved)', async () => {
    const transport = require_('../../../src/main/lan-sync/transport.js')
    await new Promise((resolve, reject) => {
      const em = transport.connect('127.0.0.1', 1, { deviceId: 'd14c5b', authCode: 'x', pairingSecret: 'y', timeoutMs: 3000 })
      const timer = setTimeout(() => reject(new Error('no error within 5s')), 5000)
      em.on('error', () => { clearTimeout(timer); resolve() })
      em.on('close', () => { /* after the error; fine */ })
    })
  })
})

describe("transport-frames-wire", () => {
  const EventEmitter = __u6_EventEmitter
  const require = createRequire(import.meta.url)
  const frames = require('../../../src/main/lan-sync/transport-frames.js')
  const cipher = require('../../../src/main/lan-sync/cipher.js')

  const KEY = cipher.deriveSessionKey('pair-secret-1', cipher.randomToken(16))

  /** In-memory socket: records written lines, supports the end/once/destroy surface the
   *  helpers use. emitClose() simulates the peer-side close event. */
  function fakeSocket ({ destroyed = false, writable = true, writeResult = true, throwOnWrite = false } = {}) {
    const lines = []
    const emitter = new EventEmitter()
    const socket = new EventEmitter()
    socket.destroyed = destroyed
    socket.writable = writable
    socket._lanKey = null
    socket._lanSendSeq = 0
    socket.ended = false
    socket.destroyCount = 0
    socket.write = line => {
      if (throwOnWrite) throw new Error('EPIPE from fake socket')
      lines.push(line)
      return writeResult
    }
    socket.end = cb => { socket.ended = true; if (typeof cb === 'function') cb() }
    socket.destroy = () => { socket.destroyCount++; socket.destroyed = true; emitter.emit('close') }
    socket.lines = lines
    return socket
  }

  const conn = overrides => Object.assign({ sessionKey: null, hsKey: null, authorized: false, recvSeq: -1 }, overrides)

  test('send refuses dead or non-writable sockets without writing', () => {
    const msg = { type: 'hello' }
    assert.equal(frames.send(null, msg), false)
    const dead = fakeSocket({ destroyed: true })
    assert.equal(frames.send(dead, msg), false)
    assert.equal(dead.lines.length, 0, 'destroyed socket is never written to')
    const readonly = fakeSocket({ writable: false })
    assert.equal(frames.send(readonly, msg), false)
    assert.equal(readonly.lines.length, 0)
  })

  test('send without a session key writes one plaintext JSON line with a trailing newline', () => {
    const s = fakeSocket()
    assert.equal(frames.send(s, { type: 'hello', salt: 'abc' }), true)
    assert.equal(s.lines.length, 1, 'exactly one concat write per frame')
    assert.ok(s.lines[0].endsWith('\n'), 'newline-terminated line')
    assert.deepEqual(JSON.parse(s.lines[0]), { type: 'hello', salt: 'abc' })
  })

  test('send under a session key encrypts the frame and bumps the per-connection send seq', () => {
    const s = fakeSocket()
    s._lanKey = KEY
    assert.equal(frames.send(s, { type: 'sync-data', n: 1 }), true)
    assert.equal(frames.send(s, { type: 'sync-data', n: 2 }), true)
    assert.equal(s.lines.length, 2)
    const f1 = JSON.parse(s.lines[0])
    const f2 = JSON.parse(s.lines[1])
    assert.equal(cipher.isEncFrame(f1), true, 'the written line is an encrypted frame')
    assert.equal(f1.seq, 0, 'send seq starts at 0 per connection')
    assert.equal(f2.seq, 1, 'each frame carries the next seq')
    assert.deepEqual(cipher.decryptFrame(KEY, f1), { type: 'sync-data', n: 1 }, 'the peer with the same key reads the payload back')
  })

  test('send reports failure when the kernel rejects or throws on the write', () => {
    const rejecting = fakeSocket({ writeResult: false })
    assert.equal(frames.send(rejecting, { type: 'x' }), false, 'a false kernel write is reported')
    const throwing = fakeSocket({ throwOnWrite: true })
    assert.equal(frames.send(throwing, { type: 'x' }), false, 'a throwing write is swallowed into a false')
    assert.equal(throwing.lines.length, 0)
  })

  test('sendEnc writes an encrypted frame under an explicit handshake key and refuses dead sockets', () => {
    const s = fakeSocket()
    assert.equal(frames.sendEnc(s, KEY, { type: 'pair-accept', secret: 's3cret' }), true)
    assert.equal(s.lines.length, 1)
    const frame = JSON.parse(s.lines[0])
    assert.deepEqual(cipher.decryptFrame(KEY, frame), { type: 'pair-accept', secret: 's3cret' })
    assert.equal(frame.seq, undefined, 'handshake frames carry no seq')
    const dead = fakeSocket({ destroyed: true })
    assert.equal(frames.sendEnc(dead, KEY, { type: 'pair-accept' }), false, 'dead socket reports false (D17 P1)')
    assert.equal(frames.sendEnc(null, KEY, {}), false)
  })

  test('flushThenDestroy ends first and destroys on the close event', () => {
    const s = fakeSocket()
    frames.flushThenDestroy(s, 5000)
    assert.equal(s.ended, true, 'end() is called so buffered frames flush')
    assert.equal(s.destroyed, false, 'not destroyed before close')
    s.destroy() // fake socket destroy() emits 'close'
    assert.equal(s.destroyCount, 1, 'destroyed exactly once after close')
  })

  test('flushThenDestroy destroys immediately for an already dead socket', () => {
    const dead = fakeSocket({ destroyed: true })
    frames.flushThenDestroy(dead, 5000)
    assert.equal(dead.destroyCount, 1, 'dead socket is destroyed without end()')
    assert.equal(dead.ended, false)
    const closed = fakeSocket({ writable: false })
    frames.flushThenDestroy(closed, 5000)
    assert.equal(closed.destroyCount, 1, 'non-writable socket is destroyed too')
  })

  test('flushThenDestroy caps the wait: a stalled peer cannot hold the flow open', async () => {
    const s = fakeSocket()
    // Do not let the fake fire 'close'; the cap (30ms) must destroy anyway.
    s.destroy = () => { s.destroyCount++; s.destroyed = true } // no close emission
    frames.flushThenDestroy(s, 30)
    await new Promise(r => setTimeout(r, 120))
    assert.equal(s.destroyCount, 1, 'the cap destroyed the socket')
  })

  test('unwrapInbound passes pre-auth plaintext through', () => {
    const s = fakeSocket()
    const raw = { type: 'hello', salt: 'x' }
    assert.deepEqual(frames.unwrapInbound(s, conn({}), raw), raw)
    assert.equal(s.destroyCount, 0)
  })

  test('unwrapInbound severs an encrypted frame arriving before any key was established', () => {
    const s = fakeSocket()
    const frame = JSON.parse(cipher.encryptFrame(KEY, { type: 'sync-data' }, 0))
    const c = conn({}) // no sessionKey, no hsKey
    assert.equal(frames.unwrapInbound(s, c, frame), null)
    assert.equal(s.destroyCount, 1, 'connection destroyed')
  })

  test('unwrapInbound decrypts handshake-key frames without seq enforcement', () => {
    const s = fakeSocket()
    const c = conn({ hsKey: KEY, recvSeq: -1 })
    const frame1 = JSON.parse(cipher.encryptFrame(KEY, { type: 'pair-accept' }))
    assert.deepEqual(frames.unwrapInbound(s, c, frame1), { type: 'pair-accept' })
    // handshake frames have no seq field; the same shape twice must not sever
    assert.deepEqual(frames.unwrapInbound(s, c, frame1), { type: 'pair-accept' })
    assert.equal(s.destroyCount, 0)
  })

  test('unwrapInbound enforces strictly-increasing seq on session frames', () => {
    const s = fakeSocket()
    const c = conn({ sessionKey: KEY, recvSeq: -1 })
    const f0 = JSON.parse(cipher.encryptFrame(KEY, { type: 'sync-data', n: 1 }, 0))
    const f1 = JSON.parse(cipher.encryptFrame(KEY, { type: 'sync-data', n: 2 }, 1))
    assert.deepEqual(frames.unwrapInbound(s, c, f0), { type: 'sync-data', n: 1 })
    assert.equal(c.recvSeq, 0, 'recv watermark advanced')
    assert.deepEqual(frames.unwrapInbound(s, c, f1), { type: 'sync-data', n: 2 })
    assert.equal(c.recvSeq, 1)
    const replay = JSON.parse(cipher.encryptFrame(KEY, { type: 'sync-data', n: 2 }, 1))
    const s2 = fakeSocket()
    const c2 = conn({ sessionKey: KEY, recvSeq: 1 })
    assert.equal(frames.unwrapInbound(s2, c2, replay), null, 'a captured frame replayed is refused')
    assert.equal(s2.destroyCount, 1, 'replay severs the connection')
    const regressed = JSON.parse(cipher.encryptFrame(KEY, { type: 'x' }, 0))
    const s3 = fakeSocket()
    const c3 = conn({ sessionKey: KEY, recvSeq: 5 })
    assert.equal(frames.unwrapInbound(s3, c3, regressed), null, 'a seq regression severs the connection')
    assert.equal(s3.destroyCount, 1)
  })

  test('unwrapInbound severs on a tampered frame (GCM tag mismatch)', () => {
    const s = fakeSocket()
    const c = conn({ sessionKey: KEY })
    const frame = JSON.parse(cipher.encryptFrame(KEY, { type: 'sync-data' }, 3))
    frame.data = Buffer.from('tampered').toString('base64')
    assert.equal(frames.unwrapInbound(s, c, frame), null)
    assert.equal(s.destroyCount, 1, 'tampering severs')
  })

  test('unwrapInbound refuses unencrypted data traffic after auth but keeps ping/pong plaintext', () => {
    const c = conn({ authorized: true })
    const s = fakeSocket()
    assert.equal(frames.unwrapInbound(s, c, { type: 'sync-data' }), null, 'post-auth plaintext data is refused')
    assert.equal(s.destroyCount, 1)
    const s2 = fakeSocket()
    assert.deepEqual(frames.unwrapInbound(s2, c, { type: 'ping' }), { type: 'ping' }, 'ping stays plaintext both phases')
    assert.deepEqual(frames.unwrapInbound(s2, c, { type: 'pong' }), { type: 'pong' })
    assert.equal(s2.destroyCount, 0)
  })

  test('unwrapInbound returns non-object payloads untouched', () => {
    const s = fakeSocket()
    assert.equal(frames.unwrapInbound(s, conn({}), 'a raw text line'), 'a raw text line')
    assert.equal(frames.unwrapInbound(s, conn({}), null), null)
  })
})

describe("watermark-store-revoked-stays-deleted", () => {
  const require = createRequire(import.meta.url)
  const createPeerWatermarkStore = require('../../../src/main/lan-sync/watermark-store.js')
  const createJsonSettingStore = require('../../../src/main/lan-sync/settings-map-store.js')
  const bootstrap = require('../../../src/main/lan-sync-bootstrap.js')

  function makeDb () {
    const rows = new Map()
    return {
      rows,
      settingGet: key => rows.has(key) ? rows.get(key) : null,
      settingPut: (key, value) => { rows.set(key, value) },
    }
  }

  test('revoke survives restart; the ack advance path cannot re-insert; only reinstate re-opens', () => {
    const { settingGet, settingPut, rows } = makeDb()
    const store = createJsonSettingStore({ settingGet, settingPut, log: console, key: 'sync.peerWatermarks.v2', name: 'peer watermarks', defaultValue: '{}' })
    const wm = createPeerWatermarkStore({ settingGet, settingPut, log: console, key: 'sync.peerWatermarks.v2', store })
    rows.set('sync.peerWatermarks.v2', JSON.stringify({ 'p1': 5, 'p2': 9 }))

    // Unpair p1: revoke + persist (what pair-ops does now).
    const tracked = wm.createTracked()
    assert.equal(tracked.get('p1'), 5)
    tracked.revoke('p1')
    wm.persist(tracked)
    assert.ok(!JSON.parse(rows.get('sync.peerWatermarks.v2'))['p1'], 'the unpaired watermark is gone from the durable row')

    // "Restart": reload from settings. Then the in-flight ack lands (peerProgress.set).
    const tracked2 = wm.createTracked()
    assert.equal(tracked2.get('p1'), undefined, 'the revoked watermark must not survive a restart')
    assert.equal(tracked2.get('p2'), 9, 'unrelated watermarks survive')
    tracked2.set('p1', 42) // the ack advance path (client-round) — MUST be filtered
    wm.persist(tracked2)
    const durable = JSON.parse(rows.get('sync.peerWatermarks.v2'))
    assert.equal(durable['p1'], undefined, 'the whole-map persist cannot resurrect the deleted watermark')
    assert.ok(Array.isArray(durable.__revoked) && durable.__revoked.includes('p1'), 'the revocation itself persists across restarts')

    // Re-pair: persistPairedPeer success -> reinstate -> the id works again.
    tracked2.reinstate('p1')
    tracked2.set('p1', 42)
    const afterReinstate = JSON.parse(rows.get(wm.persist(tracked2) && 'sync.peerWatermarks.v2'))
    assert.equal(afterReinstate['p1'], 42, 'a real pairing event re-opens the watermark')
    assert.equal(afterReinstate.__revoked, undefined, 'the revocation list is cleared once empty')
  })

  test('invalidate clears live watermarks but KEEPS revocations', () => {
    const { settingGet, settingPut, rows } = makeDb()
    const store = createJsonSettingStore({ settingGet, settingPut, log: console, key: 'k', name: 'wm', defaultValue: '{}' })
    const wm = createPeerWatermarkStore({ settingGet, settingPut, log: console, key: 'k', store })
    rows.set('k', JSON.stringify({ a: 1, b: 2, __revoked: ['b'] }))
    const tracked = wm.createTracked()
    wm.invalidate(tracked)
    const durable = JSON.parse(rows.get('k'))
    assert.equal(durable.a, undefined, 'recovery clears every live watermark (full re-push)')
    assert.deepEqual(durable.__revoked, ['b'], 'a revoked pairing must not resurrect via recovery either')
  })

  test('wiring: bootstrap persist skips after a failed boot read — durable row never overwritten', () => {
    const { rows } = makeDb()
    const CORRUPT = '{"peer-x": 42,,,' // undecodable durable value
    rows.set('sync.peerWatermarks.v2', CORRUPT)
    const settingsMap = new Map(rows)
    const db = {
      call (op, p) {
        if (op === 'settingsRowPut') { settingsMap.set(p.key, p.value); return null }
        if (op === 'settingsRowsAll') return [...settingsMap.entries()].map(([key, value]) => ({ key, value, deleted: false }))
        return null
      },
    }
    const { wm, store } = bootstrap.__test.makeWatermarkStoresForDb(db)
    const degraded = wm.createTracked()
    assert.equal(degraded.size, 0, 'a failed read seeds nothing')
    degraded.set('peer-y', 7) // a round "confirmed" an ack
    const persisted = wm.persist(degraded)
    assert.equal(persisted, false, 'the whole-map persist must be skipped while degraded (S6)')
    assert.equal(store.canPersist(), false, 'the store latches degraded')
    assert.equal(settingsMap.get('sync.peerWatermarks.v2'), CORRUPT, 'the durable row is byte-identical — no write derived from a failed read')
  })
})
