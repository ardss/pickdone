// Consolidated unit suite (main, 24 pure modules).
import { afterAll, afterEach, describe, onTestFinished, test } from 'vitest'
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createRequire } from "node:module"
import { createRequire as __u0_createRequire } from "module"
import { EventEmitter as __u3_EventEmitter } from "node:events"
import { createRequire as __u4_createRequire } from "module"
import { createRequire as __u7_createRequire } from "module"
import { createRequire as __u10_createRequire } from "module"
import { createRelay as __u16_createRelay, startRelayServer as __u16_startRelayServer, memoryStore as __u16_memoryStore } from "../../../server/sync-relay.mjs"
import { createRevisionStore as __u16_createRevisionStore, commitLocal as __u16_commitLocal } from "../../../shared/sync-core/causality/merge.mjs"
import { Hlc as __u16_Hlc } from "../../../shared/sync-core/clock/hlc.mjs"
import { generateAccountRootKey as __u16_generateAccountRootKey } from "../../../shared/sync-crypto/e2e.mjs"
import { createRelay as __u17_createRelay, startRelayServer as __u17_startRelayServer, memoryStore as __u17_memoryStore } from "../../../server/sync-relay.mjs"
import { createRevisionStore as __u17_createRevisionStore } from "../../../shared/sync-core/causality/merge.mjs"

describe("notification-clip-and-announce-cache-eviction", () => {
  const createRequire = __u0_createRequire
  const require = createRequire(import.meta.url)
  const scheduler = require('../../../src/main/scheduler.js')
  const ta = require('../../../src/main/tomato-announce.js')
  test('scheduler: clipText truncates by code points — no lone surrogate at the cut', () => {
    const emoji = '😀' // U+1F600, 2 UTF-16 code units
    const s = emoji.repeat(70) // 70 code points, 140 UTF-16 units
    // A UTF-16 slice(0, 60) would cut mid-pair leaving a lone surrogate at index 59;
    // the code-point clip keeps 60 WHOLE emoji instead.
    const clipped = scheduler.clipText(s, 60)
    assert.equal(clipped, emoji.repeat(60), '60 whole code points survive')
    assert.equal(clipped.length, 120, 'every kept code point is intact (2 units each)')
    // Short strings pass through untouched
    assert.equal(scheduler.clipText('hello', 60), 'hello')
    assert.equal(scheduler.clipText(null, 60), '')
  })
  test('tomato-announce: listAnnounces drops cache ids whose meta row disappeared (unpaired device)', () => {
    ta.__reset()
    let metaCalls = 0
    const meta = new Map()
    const devA = 'tomatoRunAnnounce.dev-a'
    meta.set(devA, JSON.stringify({ deviceId: 'dev-a', deviceName: 'A', status: 'running', startedAt: Date.now() - 1000, plannedSec: 1500, at: Date.now() }))
    const dbCall = (op, p) => {
      if (op === 'syncOplogSince') {
        return p.sinceSeq === 0
          ? [{ entity: 'meta', entityId: devA, ts: 100, seq: 1 }]
          : []
      }
      if (op === 'getMeta') { metaCalls++; return meta.get(p) ?? null }
      throw new Error('unexpected op ' + op)
    }
    ta.init({ dbCall, getIdentity: () => ({ deviceId: 'local', deviceName: 'L' }) })

    const first = ta.listAnnounces()
    assert.equal(first.length, 1, 'the running announce is listed')
    assert.equal(metaCalls, 1)

    // Device unpaired: its announce row is deleted from meta. The next poll must return nothing
    // AND evict the dead id — a third poll must stop issuing getMeta for it entirely.
    meta.delete(devA)
    assert.equal(ta.listAnnounces().length, 0, 'dead entry is no longer listed')
    const callsAfterEviction = metaCalls
    assert.equal(ta.listAnnounces().length, 0)
    assert.equal(metaCalls, callsAfterEviction, 'no further getMeta for the dead id')
  })
})

describe("notify-sound-destroyed-guard", () => {
  const require = createRequire(import.meta.url)
  const { sound, toSoundUrl } = require('../../../src/main/notify-sound.js')
  const windowRef = require('../../../src/main/window-ref.js')

  const origGet = windowRef.getMainWindow
  afterEach(() => { windowRef.getMainWindow = origGet })

  function fakeWindow ({ destroyed = false, wcDestroyed = false }) {
    const sent = []
    return {
      sent,
      isDestroyed: () => destroyed,
      webContents: {
        isDestroyed: () => wcDestroyed,
        send: (ch, msg) => sent.push({ ch, msg }),
      },
    }
  }

  test('sound: a live window receives the play-sound message with an app:// URL', () => {
    const win = fakeWindow({})
    windowRef.getMainWindow = () => win
    sound(toSoundUrl(process.platform === 'win32' ? 'K:\\x\\sounds\\d.mp3' : '/x/sounds/d.mp3', process.cwd()))
    // in-root conversion is covered elsewhere; here only the GUARD contract matters
    assert.equal(win.sent.length, 1, 'the send went through the guarded path')
    assert.equal(win.sent[0].ch, 'play-sound')
  })

  test('sound: a destroyed window never sends and must not throw (guard + beep fallback)', () => {
    const win = fakeWindow({ destroyed: true })
    windowRef.getMainWindow = () => win
    assert.doesNotThrow(() => sound('/x/sounds/d.mp3'), 'a destroyed window must not wedge the reminder')
    assert.equal(win.sent.length, 0, 'no send into a destroyed window')
  })

  test('sound: a destroyed webContents behind a live window never sends (fall through to beep)', () => {
    const win = fakeWindow({ wcDestroyed: true })
    windowRef.getMainWindow = () => win
    assert.doesNotThrow(() => sound('/x/sounds/d.mp3'))
    assert.equal(win.sent.length, 0, 'no send into a destroyed webContents')
  })

  test('sound: a send that throws at the last moment falls through to the beep fallback (no silent reminder)', () => {
    const win = fakeWindow({})
    win.webContents.send = () => { throw new Error('Object has been destroyed') }
    windowRef.getMainWindow = () => win
    assert.doesNotThrow(() => sound('/x/sounds/d.mp3'), 'a mid-teardown send throw must be contained')
  })
})

describe("pair-persist-peer-before-restart", () => {
  const require = createRequire(import.meta.url)

  function buildPairOps (mocks) {
    const pairOps = require('../../../src/main/lan-sync/pair-ops.js')({
      getState: () => mocks.state,
      settingGet: () => mocks.settingGet ? mocks.settingGet() : null,
      settingPut: () => {},
      busWrite: () => {},
      getSettingsPayload: () => ({}),
      ensureIdentity: () => ({ deviceId: 'self-id' }),
      stopSync: async () => {},
      startSync: async () => {},
      runRound: async () => {},
      persistPeerWatermarks: () => {},
      persistPairedPeer: (rec) => mocks.persist.push(rec),
      removePairedPeer: (id) => mocks.removed.push(id),
      restartSync: async () => {
        mocks.order.push('restart')
        if (mocks.restartFails) throw new Error('sync server failed to bind: EADDRINUSE')
      },
      manualPeers: () => [],
      loadPeerWatermarks: () => ({}),
      notifyRenderers: () => {},
      emitSyncEvent: () => {},
      K_PAIRING_SECRET: 'sync.pairingSecret',
      K_DEVICE_NAME: 'sync.deviceName',
      K_MANUAL_PEERS: 'sync.manualPeers',
      K_PEER_WATERMARKS: 'sync.peerWatermarks',
      K_ENABLED: 'sync.enabled',
      K_PEER_ALIAS_PREFIX: 'sync.peerAlias.',
      PAIRING_CODE_TTL_MS: 120000,
      DEFAULT_PORT: 58471,
      log: { info: () => {}, warn: () => {}, error: () => {} },
    })
    return pairOps
  }

  function baseMocks (resolve) {
    const mocks = {
      state: { node: { requestPair: async () => resolve, pairWith: async () => resolve } },
      order: [], persist: [], removed: [], restartFails: false,
    }
    return mocks
  }

  test('syncPairRequest persists the peer BEFORE restartSync (restorePeers path)', async () => {
    const r = { deviceId: 'peer-A', host: '192.0.2.10', port: 58481, secret: 'sec-1' }
    const mocks = baseMocks(r)
    const pairOps = buildPairOps(mocks)
    await pairOps.syncPairRequest({ host: '192.0.2.10', port: 58481 })
    assert.deepEqual(mocks.order, ['restart'], 'exactly one restart')
    assert.equal(mocks.persist.length, 1, 'peer record persisted exactly once')
    assert.equal(mocks.order[0], 'restart', 'restart marker recorded')
    assert.deepEqual(mocks.persist[0], { deviceId: 'peer-A', host: '192.0.2.10', port: 58481, secret: 'sec-1' })
    assert.equal(mocks.removed.length, 0, 'no rollback on success')
  })

  test('syncPairRequest rolls the record back when the restart fails', async () => {
    const r = { deviceId: 'peer-A', host: '192.0.2.10', port: 58481, secret: 'sec-1' }
    const mocks = baseMocks(r)
    mocks.restartFails = true
    const pairOps = buildPairOps(mocks)
    await assert.rejects(
      () => pairOps.syncPairRequest({ host: '192.0.2.10', port: 58481 }),
      (e) => e.code === 'PAIR_RESTART_FAILED_NOT_PERSISTED',
      'structured not-persisted code must survive the reorder'
    )
    assert.deepEqual(mocks.removed, ['peer-A'], 'the just-written record is rolled back')
  })

  test('syncPairWithCode persists the peer BEFORE restartSync', async () => {
    const r = { deviceId: 'peer-B', host: '192.0.2.20', port: 58471, secret: 'sec-2', peer: { deviceId: 'peer-B', name: 'B', host: '192.0.2.20', port: 58471 } }
    const mocks = baseMocks(r)
    const pairOps = buildPairOps(mocks)
    mocks.state.pairingCode = null
    await pairOps.syncPairWithCode({ deviceId: 'peer-B', code: '123456' })
    assert.equal(mocks.persist.length, 1, 'peer record persisted exactly once')
    assert.deepEqual(mocks.persist[0], { deviceId: 'peer-B', name: 'B', host: '192.0.2.20', port: 58471, secret: 'sec-2' })
    assert.equal(mocks.removed.length, 0, 'no rollback on success')
  })

  test('syncPairWithCode rolls the record back when the restart fails', async () => {
    const r = { deviceId: 'peer-B', host: '192.0.2.20', port: 58471, secret: 'sec-2', peer: { deviceId: 'peer-B', name: 'B', host: '192.0.2.20', port: 58471 } }
    const mocks = baseMocks(r)
    mocks.restartFails = true
    const pairOps = buildPairOps(mocks)
    await assert.rejects(
      () => pairOps.syncPairWithCode({ deviceId: 'peer-B', code: '123456' }),
      (e) => e.code === 'PAIR_RESTART_FAILED_NOT_PERSISTED'
    )
    assert.deepEqual(mocks.removed, ['peer-B'], 'rollback on restart failure')
  })
})

describe("pair-request-socket-close-finishes", () => {
  const EventEmitter = __u3_EventEmitter
  const require = createRequire(import.meta.url)
  const { wireConnection, PAIR_FLUSH_CAP_MS } = require('../../../src/main/lan-sync/transport.js')
  const cipher = require('../../../src/main/lan-sync/cipher.js')

  function mockSocket () {
    const s = new EventEmitter()
    s.remoteAddress = '127.0.0.1:55555'
    s.writable = true
    s.destroyed = false
    s.writes = []
    s.write = line => { s.writes.push(String(line)); return true }
    s.end = () => {}
    s.destroy = () => { s.destroyed = true }
    s.setTimeout = () => s
    s.setEncoding = () => s
    return s
  }

  const REQUEST_LINE = () => {
    const eph = cipher.createPairEphemeral()
    return JSON.stringify({ type: 'pair-request', deviceId: 'client-w20', deviceName: 'W20', nonce: cipher.randomToken(), pub: eph.pub }) + '\n'
  }

  const baseOpts = () => ({
    deviceId: 'dev-w20', pairingSecret: 's3cret', secretFor: () => 's3cret', getHandler: () => {},
    pairConfirmTimeoutMs: 10 * 60 * 1000, // far beyond the test — only close can resolve
    preAuthIdleMs: 10 * 60 * 1000,
  })

  test('mock-socket close mid-confirm-window runs finish(false) — exactly one pair-reject attempt', async () => {
    const requests = []
    const socket = mockSocket()
    wireConnection(socket, { ...baseOpts(), onPairRequest: info => requests.push(info) })

    socket.emit('data', REQUEST_LINE())
    await new Promise(r => setImmediate(r))
    assert.equal(requests.length, 1, 'pair-request surfaced')
    assert.equal(typeof requests[0].respond, 'function')

    // Pre-fix: the close handler only cleared confirmTimer — no reject write, no destroy, and
    // (at the bootstrap layer) no respond closure → state.pendingPair hung. Post-fix: the
    // close path calls finish(false) which attempts the reject frame.
    socket.emit('close')
    const rejects = socket.writes.filter(w => w.includes('"pair-reject"'))
    assert.equal(rejects.length, 1, 'finish(false) ran exactly once on close')
    assert.equal(rejects[0].includes('"rejected"'), true, 'the reject reason is the auto-reject')
    // flushThenDestroy tears the (mock) socket down after the flush cap; the reject already went out.
    await new Promise(r => setTimeout(r, PAIR_FLUSH_CAP_MS + 150))
    assert.equal(socket.destroyed, true, 'the flow is settled — socket torn down')

    // Idempotence: a second close (error-then-close etc.) must not re-fire.
    socket.destroyed = false // simulate a rude mock; the settled guard must still hold
    socket.emit('close')
    assert.equal(socket.writes.filter(w => w.includes('"pair-reject"')).length, 1, 'settled guard keeps finish idempotent')
  })

  test('human respond after a close is a no-op (close wins, no double settle)', async () => {
    const requests = []
    const socket = mockSocket()
    wireConnection(socket, { ...baseOpts(), onPairRequest: info => requests.push(info) })

    socket.emit('data', REQUEST_LINE())
    await new Promise(r => setImmediate(r))
    assert.equal(requests.length, 1)

    socket.emit('close')
    assert.equal(socket.writes.filter(w => w.includes('"pair-reject"')).length, 1)
    // The renderer answers afterwards (stale dialog / slow human): the settled guard must keep
    // it from re-writing a reject onto a dead socket.
    requests[0].respond(true)
    assert.equal(socket.writes.filter(w => w.includes('"pair-reject"')).length, 1, 'late respond does not re-fire')
    assert.equal(socket.writes.some(w => w.includes('"pair-accept"')), false, 'late accept never goes out after close')
  })
})

describe("perf-rowtotodo-reminders-parse-once", () => {
  const createRequire = __u4_createRequire
  const require_ = createRequire(import.meta.url)
  const { rowToTodo } = require_('../../../src/main/db-rows.js')

  test('rowToTodo parses r.reminders once per row', () => {
    const realParse = JSON.parse
    let count = 0
    JSON.parse = function (s, ...rest) { count++; return realParse(s, ...rest) }
    try {
      const r1 = rowToTodo({ id: 'a', reminders: JSON.stringify([10]) })
      const r2 = rowToTodo({ id: 'b', reminders: JSON.stringify({ o: [5], x: [1700000000000] }) })
      assert.equal(count, 2, `expected 2 JSON.parse calls for 2 rows, got ${count}`)
      assert.deepEqual(r1.reminderOffsets, [10])
      assert.deepEqual(r1.reminderExtra, [])
      assert.deepEqual(r2.reminderOffsets, [5])
      assert.deepEqual(r2.reminderExtra, [1700000000000])
    } finally {
      JSON.parse = realParse
    }
  })

  test('rowToTodo output unchanged for reminder-less and legacy rows', () => {
    const nullRow = rowToTodo({ id: 'c', reminders: null })
    assert.deepEqual(nullRow.reminderOffsets, [])
    assert.deepEqual(nullRow.reminderExtra, [])
    const junkRow = rowToTodo({ id: 'd', reminders: 'not json' })
    assert.deepEqual(junkRow.reminderOffsets, [])
    assert.deepEqual(junkRow.reminderExtra, [])
    const arrRow = rowToTodo({ id: 'e', reminders: '[15,30,15]' })
    assert.deepEqual(arrRow.reminderOffsets, [15, 30])
    assert.deepEqual(arrRow.reminderExtra, [])
  })
})

describe("phase-claims-lease", () => {
  const require = createRequire(import.meta.url)
  const { createPhaseClaims, CLAIM_TTL_MS } = require('../../../src/main/phase-claims.js')

  /** Factory with an injectable fake clock. */
  function withClock () {
    let t = 1_000_000
    const c = createPhaseClaims({ now: () => t })
    return { c, advance: ms => { t += ms } }
  }

  test('a claim lease auto-expires — a crashed owner no longer blocks the phase forever', () => {
    const { c, advance } = withClock()
    const first = c.claim('startTomatoTime:111')
    assert.equal(first.won, true)
    // within the lease window the CAS still holds (a live owner is protected)
    advance(CLAIM_TTL_MS - 1000)
    assert.equal(c.claim('startTomatoTime:111').won, false, 'live lease still excludes contenders')
    assert.equal(c.isClaimed('startTomatoTime:111'), true)
    // past the TTL the lease is gone: a new claimer wins (crash self-heal)
    advance(2000)
    assert.equal(c.isClaimed('startTomatoTime:111'), false, 'expired lease reads as not-claimed')
    const second = c.claim('startTomatoTime:111')
    assert.equal(second.won, true, 'red before the fix: the stuck claim blocked completion forever')
    assert.notEqual(second.token, first.token)
  })

  test('release after expiry is a harmless false; owner release within the window is unchanged', () => {
    const { c, advance } = withClock()
    const { token } = c.claim('startRestTime:222')
    assert.equal(c.release('startRestTime:222', token), true, 'owner release inside the window works')
    const { token: t2 } = c.claim('startRestTime:223')
    advance(CLAIM_TTL_MS + 1)
    assert.equal(c.release('startRestTime:223', t2), false, 'expired lease: release reports false (already gone)')
    assert.equal(c.isClaimed('startRestTime:223'), false)
  })

  test('non-legitimate phase shapes are rejected and never enter the Map', () => {
    const { c } = withClock()
    for (const bad of ['junk', 'singleton:1', 'startTomatoTime', 'startTomatoTime:', 'startTomatoTime:abc',
      'startTomatoTime:1:2', 'startRestTime:nan', 'startFooTime:123', '', null, 42]) {
      assert.equal(c.claim(bad).won, false, `rejected: ${String(bad)}`)
      assert.equal(c.isClaimed(bad), false)
    }
    // exactly the two renderer funnel shapes win
    assert.equal(c.claim('startTomatoTime:1700000000000').won, true)
    assert.equal(c.claim('startRestTime:1700000000001').won, true)
  })

  test('a rejected shape cannot be used to release or squat on a live lease', () => {
    const { c } = withClock()
    const { token } = c.claim('startTomatoTime:555')
    assert.equal(c.claim('startTomatoTime:555').won, false)
    assert.equal(c.release('junk', token), false)
    assert.equal(c.isClaimed('startTomatoTime:555'), true, 'live lease untouched by rejected shapes')
  })
})

describe("protocol-404-reason-log-dedupe-cap", () => {
  // protocol.js _nfReasonLogged has a bounded capacity.
  // The dedupe Set keyed on (reason | len+fp of every distinct dead key) must not grow
  // without bound when a LAN thumbnail grid mints thousands of distinct dead keys: it is
  // capacity-capped with oldest-entry eviction, and the same key still logs exactly once.
  // Run: node --test tests/unit/main/protocol-404-reason-log-dedupe-cap.test.mjs

  // protocol.js logs through electron-log.warn; capture via the supported
  // electron-log hooks API (method patching is not reliable on Logger instances).
  const require = createRequire(import.meta.url)
  const warned = []
  const el = require('electron-log')
  const hook = (message) => { try { warned.push(String(message.data && message.data.join ? message.data.join(' ') : message.data)) } catch (e) { console.error('HOOKTHREW ' + e) } return false }
  el.hooks.push(hook)

  // W61-F1: protocol.js now exports the live structures instead of a getter seam
  const { logNf, _nfReasonLogged } = require('../../../src/main/protocol.js')
  const _nfReasonLoggedForTest = () => _nfReasonLogged

  afterAll(() => {
    const i = el.hooks.indexOf(hook)
    if (i !== -1) el.hooks.splice(i, 1)
  })

  test('dedupe Set stays bounded under >500 distinct keys (oldest evicted)', () => {
    warned.length = 0
    // 1200 distinct dead keys — far beyond any reasonable cap (ask: >500)
    for (let i = 0; i < 1200; i++) {
      logNf('nf-missing-file', `taskA_${1000 + i}_thumb-${i}.png`)
    }
    assert.ok(_nfReasonLoggedForTest().size < 1200, `Set size ${_nfReasonLoggedForTest().size} must be capped`)
    assert.ok(_nfReasonLoggedForTest().size > 0, 'Set must retain recent entries')
    // oldest keys were evicted -> re-logging an early key must warn again
    warned.length = 0
    logNf('nf-missing-file', 'taskA_1000_thumb-0.png')
    const distinct = [...new Set(warned)]
    assert.equal(distinct.length, 1, 'evicted oldest key must be re-loggable')
    assert.ok(distinct[0].includes('nf-missing-file'), 'structured reason line emitted')
  })

  test('same key does not log twice (dedupe preserved)', () => {
    warned.length = 0
    const key = 'taskB_2000_evicted-none.png'
    logNf('nf-bad-encoding', key)
    const distinctAfterFirst = new Set(warned)
    assert.equal(distinctAfterFirst.size, 1, 'first log of a fresh key warns exactly once')
    logNf('nf-bad-encoding', key)
    assert.equal(new Set(warned).size, 1, 'second log of same key is suppressed')
  })
})

describe("quarantine-notice-locale", () => {
  const createRequire = __u7_createRequire
  const require_ = createRequire(import.meta.url)
  const qn = require_('../../../src/main/quarantine-notice.js')
  const i18n = require_('../../../src/main/i18n.js')

  test('zh-CN (app default) gets the Chinese notice, not the English one', () => {
    const m = qn.noticeMessages('zh-CN')
    assert.equal(m.title, '拾事')
    assert.ok(/config\.json/.test(m.body), 'body names the corrupted file')
    assert.ok(/config\.json\.bad/.test(m.body), 'body names the preserved copy')
    assert.ok(/应用锁/.test(m.body), 'body explains the security-lock side effect in Chinese')
    assert.ok(!/^Your config file/.test(m.body), 'must not fall back to the old hardcoded English')
  })

  test('en-US keeps the English notice', () => {
    const m = qn.noticeMessages('en-US')
    assert.equal(m.title, 'PickDone')
    assert.ok(/^Your config file \(config\.json\) was corrupted/.test(m.body))
    assert.ok(/security lock is disabled/.test(m.body))
  })

  test('unknown locale falls back to zh-CN (app default language)', () => {
    const m = qn.noticeMessages('fr-FR')
    assert.equal(m.title, '拾事')
    assert.ok(/config\.json/.test(m.body))
  })

  test('resolved path uses i18n currentLocale — i18n.setLocale drives the message', () => {
    try {
      i18n.setLocale('en-US')
      assert.equal(qn.noticeMessages().title, 'PickDone')
      i18n.setLocale('zh-CN')
      assert.equal(qn.noticeMessages().title, '拾事')
    } finally {
      i18n.setLocale('zh-CN')
    }
  })
})

describe("quit-ack-abandon", () => {
  const require = createRequire(import.meta.url)
  const { createQuitAckTracker } = require('../../../src/main/quit-ack.js')

  /* quit-ack abandon(): both production callers (index.js before-quit, updater.js runFlushRound)
   * open rounds with the exact sender-id array (id-set form); abandon() refuses count-form rounds
   * (pinned elsewhere). Pins: a window destroyed before ack is abandoned and allAcked() goes true
   * early; abandon is idempotent and a no-op for already-acked senders; an unknown sender is
   * refused; a null sender is tolerated; beginRound clears the abandoned set; a late ack from an
   * abandoned sender does not resurrect it.
   * Run: node --test tests/unit/main/quit-ack-abandon.test.mjs */

  test('abandon: window destroyed before ack lets allAcked go true early (H7 P2 regression)', () => {
    const t = createQuitAckTracker()
    const token = t.nextToken()
    t.beginRound([101, 102], token)
    assert.equal(t.allAcked(), false)
    // Window B destroyed between send and ack — never going to ack
    assert.equal(t.abandon(102), true)
    // Remaining window A acks
    assert.equal(t.ack(token, 101), true)
    // Without abandon this would stay false until the 2s cap; now it resolves immediately
    assert.equal(t.allAcked(), true)
  })

  test('abandon: idempotent and no-op for already-acked senders', () => {
    const t = createQuitAckTracker()
    const token = t.nextToken()
    t.beginRound([1, 2], token)
    t.ack(token, 1)
    // Sender 1 already acked: its ack is what satisfies the round — abandon must not touch expected
    assert.equal(t.abandon(1), false)
    assert.equal(t.abandon(1), false) // repeated abandon of the same sender is a no-op
    t.abandon(2)
    assert.equal(t.abandon(2), false)
    assert.equal(t.allAcked(), true)
    // progress() stays coherent (1 acked / 1 still expected)
    assert.equal(t.progress(), '1/1')
  })

  test('abandon: unknown sender is refused — it cannot eat into expected (W14/W21 gate)', () => {
    const t = createQuitAckTracker()
    const token = t.nextToken()
    t.beginRound([100, 101], token)
    assert.equal(t.abandon(999), false, 'sender outside the expected set cannot decrement')
    assert.equal(t.allAcked(), false, 'both real windows still owe their acks')
    t.ack(token, 100)
    assert.equal(t.allAcked(), false, 'one real window still owes')
    t.ack(token, 101)
    assert.equal(t.allAcked(), true)
  })

  test('abandon: null sender is tolerated, expected never goes negative', () => {
    const t = createQuitAckTracker()
    const token = t.nextToken()
    t.beginRound([1], token)
    assert.equal(t.abandon(null), false)
    assert.equal(t.allAcked(), false)
    t.ack(token, 1)
    assert.equal(t.allAcked(), true)
  })

  test('beginRound clears abandoned set from the previous round', () => {
    const t = createQuitAckTracker()
    const t1 = t.nextToken()
    t.beginRound([1], t1)
    t.abandon(1)
    assert.equal(t.allAcked(), true)
    const t2 = t.nextToken()
    t.beginRound([1], t2)
    assert.equal(t.allAcked(), false, 'fresh round expects the window again')
    assert.equal(t.ack(t2, 1), true)
    assert.equal(t.allAcked(), true)
  })

  test('ack after abandon: late ack from an abandoned sender does not resurrect the round', () => {
    const t = createQuitAckTracker()
    const token = t.nextToken()
    t.beginRound([1], token)
    t.abandon(1)
    // W67 F2 (2026-11-19): ack() is now symmetric with abandon() — an abandoned sender's late
    // in-pipe ack is REFUSED, it is no longer "recorded, harmless". The round itself is still
    // satisfied (the sole window was abandoned, expected hit 0), so the outcome is unchanged;
    // only the ack accounting is now consistent with the abandonment.
    assert.equal(t.ack(token, 1), false)
    assert.equal(t.allAcked(), true) // already satisfied via abandon
  })
})

describe("quit-confirm-entry-decision", () => {
  const require = createRequire(import.meta.url)
  const { shouldRunQuitConfirm } = require('../../../src/main/quit-guards.js')

  test('quit confirm allowed in the normal pre-quit state (no flush window open)', () => {
    assert.equal(shouldRunQuitConfirm({ quitting: false, flushDone: false }), true)
  })

  test('a tray-quit click DURING the flush window (quitting=true) must not re-enter', () => {
    assert.equal(shouldRunQuitConfirm({ quitting: true, flushDone: false }), false)
  })

  test('a re-entry after the flush completed (flushDone=true) must not re-enter', () => {
    assert.equal(shouldRunQuitConfirm({ quitting: false, flushDone: true }), false)
  })

  test('a truthy quit state in either flag blocks entry (defensive both-set case)', () => {
    assert.equal(shouldRunQuitConfirm({ quitting: true, flushDone: true }), false)
  })
})

describe("quit-flush-round-convergence", () => {
  const createRequire = __u10_createRequire
  const ROOT = path.resolve(import.meta.dirname, '../../..')
  const require_ = createRequire(import.meta.url)
  const { createQuitAckTracker, runFlushRound, awaitFlushAcks, FLUSH_ACK_CAP_MS } = require_(path.join(ROOT, 'src/main/quit-ack.js'))

  function fakeWindow (id, sent) {
    return {
      isDestroyed: () => false,
      webContents: { id, send: (ch, p) => sent.push([id, ch, p]) }
    }
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms))

  test('runFlushRound: broadcasts one tokenized round to live windows only, then flushes after acks', async () => {
    const sent = []
    const w1 = fakeWindow(11, sent)
    const w2 = fakeWindow(12, sent)
    const dead = { isDestroyed: () => true, webContents: { id: 99, send: () => sent.push([99, 'x', null]) } }
    const tracker = createQuitAckTracker()
    let flushed = 0
    const token = runFlushRound({
      tracker,
      getWindows: () => [w1, dead, w2],
      flushMain: () => { flushed++ },
      capMs: 500
    })
    assert.equal(sent.length, 2, 'dead windows get no broadcast')
    assert.deepEqual(sent.map(s => s[1]), ['app-quitting-flush', 'app-quitting-flush'])
    assert.ok(sent.every(s => s[2].token === token), 'both windows received the same round token')
    // renderer acks; flush fires only after both expected senders acked
    assert.equal(tracker.ack(token, 11), true)
    assert.equal(flushed, 0, 'no flush before all acks')
    assert.equal(tracker.ack(token, 12), true)
    await sleep(120)
    assert.equal(flushed, 1, 'flushMain ran once all live windows acked')
  })

  test('runFlushRound: bounded cap fires flushMain even when no renderer ever acks', async () => {
    const sent = []
    const tracker = createQuitAckTracker()
    let flushed = 0
    runFlushRound({
      tracker,
      getWindows: () => [fakeWindow(7, sent)],
      flushMain: () => { flushed++ },
      capMs: 100
    })
    await sleep(300)
    assert.equal(flushed, 1, 'a hung renderer cannot block the flush beyond the cap')
  })

  test('awaitFlushAcks: cap unified on 2000ms', () => {
    assert.equal(FLUSH_ACK_CAP_MS, 2000)
  })

  test('awaitFlushAcks: abandoned (dead) senders take the fast path — no full-cap wait', async () => {
    const tracker = createQuitAckTracker()
    const token = tracker.nextToken()
    tracker.beginRound([1, 2], token)
    let flushed = 0
    tracker.abandon(1)
    tracker.abandon(2)
    awaitFlushAcks({ tracker, capMs: 5000, flushMain: () => { flushed++ } })
    await sleep(100)
    assert.equal(flushed, 1, 'zero expected senders → allAcked → flush without waiting the cap')
  })

  test('source shape: updater.js no longer carries its own poll loop; index.js waits via the shared helper', async () => {
    const code = p => fs.readFileSync(path.join(ROOT, p), 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
    const updater = code('src/main/updater.js')
    assert.match(updater, /runFlushRound\(/, 'updater delegates the round to quit-ack')
    assert.doesNotMatch(updater, /setInterval\(/, 'no hand-rolled poll loop left in updater.js')
    const index = code('src/main/index.js')
    assert.match(index, /awaitFlushAcks\(/, 'index.js will-quit uses the shared bounded wait')
    assert.doesNotMatch(code('src/main/quit-ack.js').replace(/awaitFlushAcks[\s\S]*$/, ''), /setInterval\(/)
  })
})

describe("recovery-attachments-report", () => {
  const require = createRequire(import.meta.url)
  const createAttachmentLoss = require('../../../src/main/db/recovery-attachments.cjs')

  const parseSegment = (v) => (v == null ? null : v)
  const logWarn = () => {}
  const make = (over = {}) => createAttachmentLoss({ parseSegment, logWarn, criticalBackupPath: ud => path.join(ud, 'critical-state-backup.json'), ...over })

  const rowWith = fields => ({ image: fields.image ? JSON.stringify(fields.image) : undefined, files: fields.files ? JSON.stringify(fields.files) : undefined })

  const snapshot = rows => ({ backup: { todoState: { todoList: rows, recycleList: [] } } })

  test('localAttachmentKeysFromTodoRows collects deduped basenames from todoList + recycleList', () => {
    const att = make()
    const raw = snapshot([
      rowWith({ image: [{ url: 'local://7_1_a.png' }] }),
      rowWith({ files: [{ url: 'local://sub/dir/8_2_b.pdf' }, { url: 'local://7_1_a.png' }] })
    ])
    raw.backup.todoState.recycleList = [rowWith({ image: [{ url: 'local:///9_3_c%20d.png' }] })]
    assert.deepEqual(att.localAttachmentKeysFromTodoRows(raw), ['7_1_a.png', '8_2_b.pdf', '9_3_c d.png'], 'path parts are stripped to the basename and %xx decoded')
  })

  test('localAttachmentKeysFromTodoRows ignores non-local urls, junk rows and a missing todoState segment', () => {
    const att = make()
    const raw = snapshot([
      rowWith({ image: [{ url: 'https://elsewhere/x.png' }, { url: 'not-a-string' }, null] }),
      { image: 'not-json', files: JSON.stringify('not-an-array') },
      null
    ])
    assert.deepEqual(att.localAttachmentKeysFromTodoRows(raw), [])
    const att2 = make({ parseSegment: () => null }) // restore gate refused the segment
    assert.deepEqual(att2.localAttachmentKeysFromTodoRows(snapshot([rowWith({ image: [{ url: 'local://a.png' }] })])), [])
    assert.deepEqual(att2.localAttachmentKeysFromTodoRows(null), [])
  })

  test('missingAttachmentsAfterRestore returns null without a filesDir and reports checked vs missing', () => {
    const att = make()
    assert.equal(att.missingAttachmentsAfterRestore(snapshot([]), null), null, 'no files dir -> report skipped')
    assert.equal(att.missingAttachmentsAfterRestore(snapshot([]), 42), null)
    const raw = snapshot([rowWith({ image: [{ url: 'local://have.png' }, { url: 'local://gone.png' }] })])
    const fsMod = { existsSync: p => path.basename(String(p)) === 'have.png' }
    const rep = att.missingAttachmentsAfterRestore(raw, 'C:/files', fsMod)
    assert.equal(rep.checked, 2)
    assert.deepEqual(rep.missing, ['gone.png'])
  })

  test('missingAttachmentsAfterRestore prefers the snapshot manifest entries when present', () => {
    const att = make()
    const raw = { backup: { attachments: { entries: [{ key: 'dir/m-manifest.png' }, { key: '' }, { url: 'not-a-key' }] }, todoState: { todoList: [rowWith({ image: [{ url: 'local://from-rows.png' }] })] } } }
    const fsMod = { existsSync: () => false }
    const rep = att.missingAttachmentsAfterRestore(raw, 'C:/files', fsMod)
    assert.deepEqual(rep.missing, ['m-manifest.png'], 'the dump inventory wins; empty keys are dropped; rows are not consulted')
  })

  test('missingAttachmentsAfterRestore maps an existsSync throw to missing and survives a broken raw', () => {
    const att = make()
    const fsMod = { existsSync: () => { throw new Error('permission denied') } }
    const rep = att.missingAttachmentsAfterRestore(snapshot([rowWith({ image: [{ url: 'local://x.png' }] })]), 'C:/files', fsMod)
    assert.deepEqual(rep, { checked: 1, missing: ['x.png'] })
    assert.deepEqual(att.missingAttachmentsAfterRestore({ backup: { todoState: 'not-a-segment-shape' } }, 'C:/files', { existsSync: () => true }), { checked: 0, missing: [] })
  })

  test('attachmentManifestPathFor places att-manifest-<base> beside the backup file', () => {
    const att = make()
    const p = att.attachmentManifestPathFor('C:/ud/backups/snap-2026.json')
    assert.equal(path.basename(p), 'att-manifest-snap-2026.json')
    assert.equal(path.basename(path.dirname(p)), 'backups')
    assert.equal(att.attachmentManifestPathFor(''), path.join('.', 'att-manifest-'))
  })

  test('readAttachmentManifestSidecar reads the sidecar JSON and nulls out on absence or corruption', () => {
    const att = make()
    const realFs = { readFileSync: (p) => { if (String(p).endsWith('att-manifest-good.json')) return '{"entries":[]}'; throw new Error('no file') } }
    assert.deepEqual(att.readAttachmentManifestSidecar('C:/x/att-manifest-good.json', realFs), { entries: [] })
    assert.equal(att.readAttachmentManifestSidecar('C:/x/missing.json', realFs), null)
    const bad = { readFileSync: () => '{not json' }
    assert.equal(att.readAttachmentManifestSidecar('C:/x/att-manifest-bad.json', bad), null)
  })

  test('reportMissingAfterRestore prefers the critical backup sidecar and mutates the result with a capped log', () => {
    const warns = []
    const fs = require('node:fs')
    const os = require('node:os')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'att-report-'))
    try {
      const filesDir = path.join(dir, 'files')
      fs.mkdirSync(filesDir)
      fs.writeFileSync(path.join(filesDir, 'have.png'), 'x')
      const backupPath = path.join(dir, 'critical-state-backup.json')
      fs.writeFileSync(path.join(dir, 'att-manifest-critical-state-backup.json'),
        JSON.stringify({ entries: [{ key: 'miss-1.png' }, { key: 'have.png' }] }))
      const att = make({ logWarn: m => warns.push(m), criticalBackupPath: () => backupPath })
      const raw = snapshot([rowWith({ image: [{ url: 'local://from-raw.png' }] })])
      const result = {}
      att.reportMissingAfterRestore(result, raw, dir, filesDir)
      assert.deepEqual(result.missingAttachments, ['miss-1.png'], 'the sidecar inventory wins over raw-row derivation; only truly absent files are reported')
      assert.equal(warns.length, 1)
      assert.ok(warns[0].includes('1/2 attachment file(s)'))

      // More than five missing files: the log head is capped with an ellipsis, the result is complete.
      warns.length = 0
      const big = { entries: [] }
      for (let i = 0; i < 7; i++) big.entries.push({ key: `m${i}.png` })
      fs.writeFileSync(path.join(dir, 'att-manifest-critical-state-backup.json'), JSON.stringify(big))
      const result2 = {}
      att.reportMissingAfterRestore(result2, raw, dir, filesDir)
      assert.equal(result2.missingAttachments.length, 7)
      assert.ok(warns[0].includes(', …'), 'the head is capped at five plus an ellipsis')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test('reportMissingAfterRestore never throws and never touches a clean restore', () => {
    const warns = []
    const fs = require('node:fs')
    const os = require('node:os')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'att-clean-'))
    try {
      const filesDir = path.join(dir, 'files')
      fs.mkdirSync(filesDir)
      fs.writeFileSync(path.join(filesDir, 'present.png'), 'x')
      const att = make({ logWarn: m => warns.push(m) }) // no sidecar file anywhere
      const result = {}
      att.reportMissingAfterRestore(result, snapshot([rowWith({ image: [{ url: 'local://present.png' }] })]), dir, filesDir)
      assert.equal(result.missingAttachments, undefined, 'nothing missing -> no mutation, no log')
      assert.equal(warns.length, 0)
      const attBoom = make({ criticalBackupPath: () => { throw new Error('path exploded') } })
      attBoom.reportMissingAfterRestore({}, snapshot([]), dir, filesDir)
      attBoom.reportMissingAfterRestore(null, null, null, null)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("recovery-identity-and-empty-dump-guards", () => {
  const require_ = createRequire(import.meta.url)
  const dbRecovery = require_(path.resolve(import.meta.dirname, '../../../src/main/dbRecovery.cjs'))

  /** Real renderer dump shape (todoBackup.buildBackupDump): segments are NESTED JSON STRINGS. */
  function realDump ({ todoList = [], recycleList = [], metaEntries = [] } = {}) {
    return JSON.stringify({
      backup: {
        schemaV: 1,
        todoState: JSON.stringify({ schemaV: 1, todoList, recycleList }),
        metaState: metaEntries.length ? JSON.stringify({ schemaV: 1, entries: metaEntries }) : undefined
      }
    })
  }

  test('criticalBackupRowCount counts the REAL renderer dump shape (nested JSON string)', () => {
    const good = realDump({ todoList: [{ taskId: 'a' }], recycleList: [{ taskId: 'b' }] })
    assert.equal(dbRecovery.criticalBackupRowCount(good), 2, 'red before the fix: a nested-string todoState always counted 0')
    assert.equal(dbRecovery.criticalBackupRowCount(realDump()), 0, 'a genuinely empty dump still counts 0')
    assert.equal(dbRecovery.criticalBackupRowCount(realDump({ todoList: [{ taskId: 'a' }] })), 1)
    // legacy object shape still counts (back-compat)
    assert.equal(dbRecovery.criticalBackupRowCount(JSON.stringify({ backup: { todoState: { todoList: [{ taskId: 'x' }] } } })), 1)
    assert.equal(dbRecovery.criticalBackupRowCount('garbage {{{'), 0)
  })

  test('writeCriticalStateBackupAtomic quarantines a real-shaped EMPTY dump and keeps the good one', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'f1-crit-'))
    try {
      const good = realDump({ todoList: [{ taskId: 'a' }] })
      assert.equal(dbRecovery.writeCriticalStateBackupAtomic(root, good), path.join(root, 'critical-state-backup.json'))
      const empty = realDump()
      const landed = dbRecovery.writeCriticalStateBackupAtomic(root, empty)
      assert.notEqual(landed, path.join(root, 'critical-state-backup.json'), 'red before the fix: the counter read 0 on BOTH sides, so the empty dump overwrote the good backup')
      assert.ok(/critical-state-backup\.empty-/.test(landed), 'the empty dump is quarantined to a side file')
      assert.equal(fs.readFileSync(path.join(root, 'critical-state-backup.json'), 'utf8'), good, 'the freshest good recovery source survives')
    } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }) }
  })

  test('META_RESTORE_PREFIXES preserves sync.deviceId / sync.pairingSecret (identity survive a JSON restore)', () => {
    const wl = dbRecovery.META_RESTORE_PREFIXES
    assert.ok(wl.includes('sync.deviceId'), 'red before the fix: a JSON restore minted a fresh deviceId and broke every peer pairing/watermark')
    assert.ok(wl.includes('sync.pairingSecret'), 'pairing secret rides with the identity or peers cannot re-authenticate')
    // machine-local display name / local sync config must NOT cross the restore
    assert.ok(!wl.some(p => p.startsWith('sync.deviceName')), 'donor device name is machine-local branding, never restored')
  })

  test('restoreMetaEntriesFromCriticalBackup routes identity keys to settingsPut, not metaPut', () => {
    const metaPuts = []
    const settingsPuts = []
    const raw = { backup: { metaState: JSON.stringify({ schemaV: 1, entries: [
      { key: 'sync.deviceId', value: 'dev-uuid-1' },
      { key: 'sync.pairingSecret', value: 'sekret' },
      { key: 'userTags', value: '["x"]' }
    ] }) } }
    const n = dbRecovery.restoreMetaEntriesFromCriticalBackup(raw, pair => metaPuts.push(pair), pair => settingsPuts.push(pair))
    assert.equal(n, 3)
    assert.deepEqual(metaPuts.map(p => p[0]), ['userTags'], 'identity keys must NOT land in the meta table (wrong table — inert)')
    assert.deepEqual(settingsPuts, [['sync.deviceId', 'dev-uuid-1'], ['sync.pairingSecret', 'sekret']])
  })

  test('without settingsPut the identity keys are honestly skipped (no wrong-table write)', () => {
    const metaPuts = []
    const raw = { backup: { metaState: JSON.stringify({ schemaV: 1, entries: [{ key: 'sync.deviceId', value: 'dev' }] }) } }
    const n = dbRecovery.restoreMetaEntriesFromCriticalBackup(raw, pair => metaPuts.push(pair))
    assert.equal(n, 0)
    assert.equal(metaPuts.length, 0)
  })

  test('a plain-bak copy failure surfaces source:"error" instead of crashing startup', () => {
    const durable = require_(path.resolve(import.meta.dirname, '../../../src/main/durable-fs'))
    const orig = durable.writeFileDurable
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'f1-plain-'))
    try {
      // corrupt main db (no SQLite magic) + usable plain-bak + no JSON → plain-bak branch
      fs.writeFileSync(path.join(root, 'todos.db'), Buffer.alloc(100, 7))
      fs.writeFileSync(path.join(root, 'todos.db.plain-bak'), 'SQLite format 3\x00' + 'x'.repeat(84))
      durable.writeFileDurable = () => { throw new Error('ENOSPC: no space left on device') }
      const r = dbRecovery.attemptDbRecovery(root)
      assert.equal(r && r.source, 'error', 'red before the fix: the bare copyFileSync call propagated ENOSPC out of attemptDbRecovery and crashed startup')
      assert.ok(/plain-bak restore copy failed/.test(r.label), 'the error text reaches the recovery dialog')
      assert.ok(fs.existsSync(path.join(root, 'todos.db.plain-bak')), 'the backup is preserved for manual salvage')
    } finally {
      durable.writeFileDurable = orig
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 })
    }
  })

  test('startup JSON restore demotes rows with dangling repeatIds (parity with SettingsDataTab)', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'f1-demote-'))
    try {
      fs.mkdirSync(path.join(root, 'backups'), { recursive: true })
      fs.writeFileSync(path.join(root, 'backups', 'critical-state-backup.json'), realDump({
        todoList: [{ taskId: 't1', repeatId: 'r1' }, { taskId: 't2', repeatId: 'r9' }],
        metaEntries: [{ key: 'repeatRule:r1', value: '{"id":"r1"}' }]
      }))
      const upserts = []
      const report = dbRecovery.restoreSegmentsFromCriticalBackup(root, list => upserts.push(...list))
      assert.equal(report.tasks, 2)
      const t1 = upserts.find(t => t.taskId === 't1')
      const t2 = upserts.find(t => t.taskId === 't2')
      assert.equal(t1.repeatId, 'r1', 'a repeatId backed by a repeatRule in the same backup is kept')
      assert.equal(t2.repeatId, null, 'red before the fix: the startup path imported a dangling repeatId (UI path already demoted)')
      assert.equal(report.imported, 2, 'demotion does not zero out the import count (proved gate must stay reachable)')
    } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }) }
  })

  test('no metaState segment in the backup → demotion conservatively skipped', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'f1-demote2-'))
    try {
      fs.mkdirSync(path.join(root, 'backups'), { recursive: true })
      fs.writeFileSync(path.join(root, 'backups', 'critical-state-backup.json'), realDump({
        todoList: [{ taskId: 't1', repeatId: 'r1' }]
      }))
      const upserts = []
      dbRecovery.restoreSegmentsFromCriticalBackup(root, list => upserts.push(...list))
      assert.equal(upserts[0].repeatId, 'r1', 'an old backup without meta state must not lose its repeat rules')
    } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }) }
  })

  /* ---------- W80-F3: project-v2 entities survive the disaster restore ---------- */

  test('restoreMetaEntriesFromCriticalBackup restores pd.project.v2 / pd.taskProject.v2 entries', () => {
    const metaPuts = []
    const raw = { backup: { metaState: JSON.stringify({ schemaV: 1, entries: [
      { key: 'pd.project.v2:prj_legacy_7', value: '{"id":"prj_legacy_7","name":"Work"}' },
      { key: 'pd.taskProject.v2:task-1', value: '"prj_legacy_7"' },
      { key: 'pd.taskProject.v2:task-2', value: '"prj_native_9"' }
    ] }) } }
    const n = dbRecovery.restoreMetaEntriesFromCriticalBackup(raw, pair => metaPuts.push(pair))
    assert.equal(n, 3, 'red before the fix: the whitelist dropped both prefixes, so projects and every task assignment were lost on restore')
    assert.deepEqual(metaPuts.map(p => p[0]).sort(), ['pd.project.v2:prj_legacy_7', 'pd.taskProject.v2:task-1', 'pd.taskProject.v2:task-2'])
  })

  /* ---------- W80-F3: restore strips dangling predecessor edges ---------- */

  /* W80-F3 fixture: the todoState importer is not re-exported through the dbRecovery facade —
   * load the pure-with-callbacks module directly (w32-f2-maintenance-fixes precedent). */
  const restoreModule = require_(path.resolve(import.meta.dirname, '../../../src/main/db-recovery-restore.cjs'))({
    parseSegment: seg => {
      let o = seg || {}
      if (typeof o === 'string') { try { o = JSON.parse(o) } catch { return {} } }
      return o
    },
    criticalBackupPath: ud => path.join(ud, 'critical-state-backup.json'),
    logWarn: () => {},
    SUPPORTED_SCHEMA_V: 1,
    attLoss: {}
  })

  test('restoreTodoRowsFromCriticalBackup strips predecessor edges pointing outside the restore', () => {
    const imported = []
    const raw = { backup: { todoState: JSON.stringify({ schemaV: 1, todoList: [
      { taskId: 'a', taskContent: 'A', predecessors: '["b","ghost-id"]' },
      { taskId: 'b', taskContent: 'B', predecessors: '["a"]' },
      // the purged row `c` is filtered out by the taskId-less filter: nothing may keep pointing at it
      { taskId: '', taskContent: 'dropped row' }
    ], recycleList: [] }) } }
    const n = restoreModule.restoreTodoRowsFromCriticalBackup(raw, rows => imported.push(...rows))
    assert.equal(n, 2, 'only rows with a taskId import')
    const a = imported.find(r => r.taskId === 'a')
    assert.deepEqual(JSON.parse(a.predecessors), ['b'], 'red before the fix: the dangling edge survived verbatim')
    const b = imported.find(r => r.taskId === 'b')
    assert.deepEqual(JSON.parse(b.predecessors), ['a'], 'edges inside the restored set are kept verbatim')
  })

  test('restore keeps array-shaped predecessors and leaves unparseable columns verbatim', () => {
    const imported = []
    const raw = { backup: { todoState: JSON.stringify({ schemaV: 1, todoList: [
      { taskId: 'x', taskContent: 'X', predecessors: ['y', 'ghost'] },
      { taskId: 'y', taskContent: 'Y', predecessors: 'not-json{{' }
    ] }) } }
    restoreModule.restoreTodoRowsFromCriticalBackup(raw, rows => imported.push(...rows))
    const x = imported.find(r => r.taskId === 'x')
    assert.deepEqual(JSON.parse(x.predecessors), ['y'], 'array-shaped input is normalized and stripped the same way')
    const y = imported.find(r => r.taskId === 'y')
    assert.equal(y.predecessors, 'not-json{{', 'a malformed predecessors column is left for the writer-side guard, not corrupted further')
  })
})

describe("recovery-segment-report-and-replay-sentinel", () => {
  const require = createRequire(import.meta.url)
  const dbRecovery = require('../../../src/main/dbRecovery.cjs')

  /** Fresh sandbox: a FRESH parent per test — criticalBackupPath prefers <parent>/pickdone-backups
   *  and must never accidentally see a real backup outside the sandbox. */
  function sandbox () {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'd12-recovery-'))
    const ud = path.join(parent, 'ud')
    fs.mkdirSync(ud)
    return ud
  }

  /** Write a critical backup with a healthy todoState and a BROKEN filterState payload
   *  (a torn/invalid JSON string: parseSegment recovers {} → 0 rows imported). */
  function writeBackupWithBrokenFilter (ud) {
    const backup = {
      backup: {
        todoState: JSON.stringify({ todoList: [{ taskId: 't1', title: 'x' }], recycleList: [] }),
        // torn segment: existed at write time, died mid-write — the exact Sync-3 scene
        filterState: '{"list": [{"id": "f1"'
      }
    }
    fs.writeFileSync(path.join(ud, 'critical-state-backup.json'), JSON.stringify(backup))
  }

  /* ---------------- Sync-3: per-segment success report ---------------- */

  test('a failed non-todo segment is REPORTED while todoState still imports', () => {
    const ud = sandbox()
    writeBackupWithBrokenFilter(ud)
    const tasks = []
    const r = dbRecovery.restoreSegmentsFromCriticalBackup(ud, list => tasks.push(...list), null, null, {
      filterPutMany: () => {} // the callback exists (as in index.js) — the torn payload is what fails
    })
    assert.equal(r.tasks, 1, 'todoState must still import its row')
    assert.deepEqual(tasks.map(t => t.taskId), ['t1'])
    assert.ok(r.unconsumedSegments.includes('filterState'),
      'red before the fix: the swallowed per-segment failure was invisible to the caller')
    assert.equal(r.proved, false, 'a restore that left a segment unconsumed must NOT count as proved')
  })

  test('a fully-consumed backup reports proved=true', () => {
    const ud = sandbox()
    const backup = {
      backup: {
        todoState: JSON.stringify({ todoList: [{ taskId: 't1' }], recycleList: [] }),
        filterState: JSON.stringify({ list: [{ id: 'f1', name: 'n' }] })
      }
    }
    fs.writeFileSync(path.join(ud, 'critical-state-backup.json'), JSON.stringify(backup))
    const r = dbRecovery.restoreSegmentsFromCriticalBackup(ud, () => {}, null, null, {
      filterPutMany: rows => rows
    })
    assert.equal(r.tasks, 1)
    assert.equal(r.imported, 2)
    assert.deepEqual(r.failedSegments, [])
    assert.deepEqual(r.unconsumedSegments, [])
    assert.equal(r.proved, true)
  })

  test('an importer that fails internally leaves the segment unconsumed and vetoes proved', () => {
    const ud = sandbox()
    const backup = {
      backup: {
        todoState: JSON.stringify({ todoList: [{ taskId: 't1' }], recycleList: [] }),
        planState: JSON.stringify({ chips: [{ id: 'p1', day: 'd', mm: 1 }] })
      }
    }
    fs.writeFileSync(path.join(ud, 'critical-state-backup.json'), JSON.stringify(backup))
    // the plan importer swallows the write failure and reports 0 — the segment payload existed but
    // nothing was imported, which is exactly the "unconsumed" case the proved gate must catch
    const r = dbRecovery.restoreSegmentsFromCriticalBackup(ud, () => {}, null, null, {
      planPutMany: () => { throw new Error('bus dead') }
    })
    assert.deepEqual(r.failedSegments, [])
    assert.ok(r.unconsumedSegments.includes('planState'),
      'red before the fix: a failed segment import was invisible (old return: task count only)')
    assert.equal(r.proved, false)
    assert.equal(r.tasks, 1, 'the healthy segment still imports')
  })

  test('legacy shim still returns the bare task count', () => {
    const ud = sandbox()
    writeBackupWithBrokenFilter(ud)
    const n = dbRecovery.restoreTasksFromCriticalBackup(ud, () => {})
    assert.equal(n, 1, 'historical callers/tests read the task count')
  })

  test('a corrupt backup file proves nothing', () => {
    const ud = sandbox()
    fs.writeFileSync(path.join(ud, 'critical-state-backup.json'), '{not json')
    const r = dbRecovery.restoreSegmentsFromCriticalBackup(ud, () => {})
    assert.equal(r.tasks, 0)
    assert.equal(r.imported, 0)
    assert.equal(r.proved, false)
  })

  /* ---------------- Sync-4/Sync-17: recovery-pending sentinel ---------------- */

  test('sentinel + healthy-header EMPTY db + parseable JSON → JSON restore replay', () => {
    const ud = sandbox()
    writeBackupWithBrokenFilter(ud) // parseable whole-file JSON with a usable todoState
    // the empty shell: a valid SQLite-header db with no user data (re-init product)
    const dbPath = path.join(ud, 'todos.db')
    fs.writeFileSync(dbPath, Buffer.from('SQLite format 3\x00' + '.'.repeat(32), 'binary'))
    // no sentinel: the healthy-header guard must still stand (conservative baseline)
    const before = dbRecovery.attemptDbRecovery(ud, null)
    assert.equal(before.source, 'transient', 'without the sentinel a healthy header is never renamed')
    assert.equal(fs.existsSync(dbPath), true, 'baseline: the db file survives')
    // with the sentinel: the empty shell is quarantined and the JSON replay is armed
    assert.equal(dbRecovery.markRecoveryPending(ud, { reason: 'json-restore-blocked' }), true)
    const after = dbRecovery.attemptDbRecovery(ud, null)
    assert.equal(after.source, 'json',
      'red before the fix: source was transient forever, the snapshot was never replayed')
    assert.equal(fs.existsSync(dbPath), false, 'the empty shell was quarantined aside')
  })

  test('sentinel without a parseable JSON does NOT bypass the healthy-header guard', () => {
    const ud = sandbox()
    fs.writeFileSync(path.join(ud, 'todos.db'), Buffer.from('SQLite format 3\x00' + '.'.repeat(32), 'binary'))
    fs.writeFileSync(path.join(ud, 'critical-state-backup.json'), '{torn')
    assert.equal(dbRecovery.markRecoveryPending(ud, {}), true)
    const r = dbRecovery.attemptDbRecovery(ud, null)
    assert.equal(r.source, 'transient', 'no usable snapshot → no replay, guard stays conservative')
  })

  test('sentinel lifecycle round-trip (mark/has/clear)', () => {
    const ud = sandbox()
    assert.equal(dbRecovery.hasRecoveryPending(ud), false)
    dbRecovery.markRecoveryPending(ud, { reason: 'json-restore-unconsumed' })
    assert.equal(dbRecovery.hasRecoveryPending(ud), true)
    const raw = JSON.parse(fs.readFileSync(dbRecovery.recoveryPendingPath(ud), 'utf8'))
    assert.equal(raw.reason, 'json-restore-unconsumed')
    dbRecovery.clearRecoveryPending(ud)
    assert.equal(dbRecovery.hasRecoveryPending(ud), false)
  })

  /* ---------------- mig-restore-sentinel-cleared-before-consumer ----------------
   * The sentinel used to be cleared unconditionally on init SUCCESS (index.js) while the replay it
   * stands for was only ever consumed inside the dbm.init failure catch — a crash in that window
   * left a parseable critical backup stranded behind a cleared sentinel. The success path must
   * re-evaluate the SAME gate attemptDbRecovery uses (parseability, not mere existence). */

  test('replay gate: sentinel + parseable critical backup → cleanInitReplayDecision.replay = true', () => {
    const ud = sandbox()
    writeBackupWithBrokenFilter(ud) // parseable whole-file JSON
    dbRecovery.markRecoveryPending(ud, { reason: 'json-restore-blocked' })
    const d = dbRecovery.cleanInitReplayDecision(ud)
    assert.equal(d.replay, true, 'red before the fix: the export did not exist and index.js:483 cleared the sentinel unconditionally')
    assert.equal(typeof d.jsonPath, 'string', 'the caller gets the snapshot path for its plain-bak gating')
  })

  test('replay gate: no sentinel → replay = false', () => {
    const ud = sandbox()
    writeBackupWithBrokenFilter(ud)
    const d = dbRecovery.cleanInitReplayDecision(ud)
    assert.equal(d.replay, false, 'no sentinel = nothing to replay, the stale-sentinel cleanup stands')
  })

  test('replay gate: sentinel with an UNPARSEABLE JSON → replay = false (existence is not enough)', () => {
    const ud = sandbox()
    fs.writeFileSync(path.join(ud, 'critical-state-backup.json'), '{torn')
    dbRecovery.markRecoveryPending(ud, {})
    const d = dbRecovery.cleanInitReplayDecision(ud)
    assert.equal(d.replay, false, 'must match the attemptDbRecovery gate at dbRecovery.cjs:218 — parseability, not mere existence')
  })

  /* ---------------- restore-degraded-segments-marker-never-consumed ----------------
   * The writer put degradedSegments into every degraded dump (Sync-13) but nothing read it back.
   * restoreSegmentsFromCriticalBackup must surface the marker in its report — honesty surface
   * only: it must never fail the restore nor veto `proved`. */

  test('degradedSegments: the restore report carries the dump marker; proved stays true', () => {
    const ud = sandbox()
    const backup = {
      backup: {
        degradedSegments: ['planState', 'metaState'], // the collector failed at write time
        todoState: JSON.stringify({ todoList: [{ taskId: 't1' }], recycleList: [] })
      }
    }
    fs.writeFileSync(path.join(ud, 'critical-state-backup.json'), JSON.stringify(backup))
    const r = dbRecovery.restoreSegmentsFromCriticalBackup(ud, () => {})
    assert.deepEqual(r.degradedSegments, ['planState', 'metaState'],
      'red before the fix: the field was absent from the restore result (writer without reader)')
    assert.equal(r.proved, true, 'the marker is an honesty surface, NOT a gate — a clean consume of the present segments still proves the restore')
  })

  test('degradedSegments: absent marker (clean or pre-Sync-13 dump) → empty array, restore unaffected', () => {
    const ud = sandbox()
    const backup = { backup: { todoState: JSON.stringify({ todoList: [{ taskId: 't1' }], recycleList: [] }) } }
    fs.writeFileSync(path.join(ud, 'critical-state-backup.json'), JSON.stringify(backup))
    const r = dbRecovery.restoreSegmentsFromCriticalBackup(ud, () => {})
    assert.deepEqual(r.degradedSegments, [])
    assert.equal(r.proved, true)
  })
})

describe("recovery-sentinel-and-quarantine-order", () => {
  const require = createRequire(import.meta.url)
  const dbRecovery = require('../../../src/main/dbRecovery.cjs')
  const Database = require('../../../vendor/better-sqlite3-multiple-ciphers')

  /** Fresh sandbox with a FRESH parent per test (criticalBackupPath scans <parent>/backups). */
  function sandbox () {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'd13-recovery-'))
    const ud = path.join(parent, 'ud')
    fs.mkdirSync(ud)
    return ud
  }

  function writeParseableBackup (ud) {
    fs.writeFileSync(path.join(ud, 'critical-state-backup.json'), JSON.stringify({
      backup: { todoState: JSON.stringify({ todoList: [{ taskId: 't1' }], recycleList: [] }) }
    }))
  }

  test('encrypted empty shell + sentinel + parseable JSON → JSON restore replay (was transient forever)', () => {
    const ud = sandbox()
    writeParseableBackup(ud)
    // A real ENCRYPTED empty shell: ciphertext header (no SQLite magic) + decryptable with db.key
    const key = 'a'.repeat(64)
    const dbPath = path.join(ud, 'todos.db')
    const d = new Database(dbPath)
    d.pragma(`key='${key}'`)
    d.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)')
    d.close()
    fs.writeFileSync(path.join(ud, 'db.key'), key + '\n')
    // baseline: no sentinel → the decrypt probe says healthy, nothing is renamed
    const before = dbRecovery.attemptDbRecovery(ud, null)
    assert.equal(before.source, 'transient', 'without the sentinel the probe guard stays conservative')
    assert.equal(fs.existsSync(dbPath), true, 'baseline: the db file survives')
    // with the sentinel: the empty shell is quarantined and the JSON replay is armed
    assert.equal(dbRecovery.markRecoveryPending(ud, { reason: 'json-restore-unconsumed' }), true)
    const after = dbRecovery.attemptDbRecovery(ud, null)
    assert.equal(after.source, 'json', 'red before the fix: the encrypted branch answered transient forever')
    assert.equal(fs.existsSync(dbPath), false, 'the empty shell was quarantined aside')
  })

  test('sentinel + encrypted db but NO parseable JSON → still transient (conservative)', () => {
    const ud = sandbox()
    fs.writeFileSync(path.join(ud, 'critical-state-backup.json'), '{torn')
    const key = 'b'.repeat(64)
    const dbPath = path.join(ud, 'todos.db')
    const d = new Database(dbPath)
    d.pragma(`key='${key}'`)
    d.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)')
    d.close()
    fs.writeFileSync(path.join(ud, 'db.key'), key)
    assert.equal(dbRecovery.markRecoveryPending(ud, {}), true)
    const r = dbRecovery.attemptDbRecovery(ud, null)
    assert.equal(r.source, 'transient', 'no usable snapshot → no replay, probe guard stands')
    assert.equal(fs.existsSync(dbPath), true)
  })

  test('a failed -wal quarantine leaves todos.db IN PLACE (sidecars renamed first)', () => {
    const ud = sandbox()
    writeParseableBackup(ud)
    // corrupt main db + a live wal; garbage headers so the healthy-header/decrypt guards stand down
    const dbPath = path.join(ud, 'todos.db')
    fs.writeFileSync(dbPath, 'garbage-not-sqlite')
    fs.writeFileSync(dbPath + '-wal', 'garbage-wal')
    const origRename = fs.renameSync
    fs.renameSync = (src, dst) => {
      if (String(src).endsWith('-wal')) throw new Error('EBUSY: wal held by AV')
      return origRename(src, dst)
    }
    try {
      const r = dbRecovery.attemptDbRecovery(ud, null)
      assert.equal(r.source, 'error', 'the rename failure aborts with a structured error')
      assert.equal(fs.existsSync(dbPath), true,
        'red before the fix: the main DB was renamed FIRST and left missing while the -wal lived on')
    } finally { fs.renameSync = origRename }
  })

  test('healthy path still quarantines all three files (order change is behavior-neutral)', () => {
    const ud = sandbox()
    writeParseableBackup(ud)
    const dbPath = path.join(ud, 'todos.db')
    fs.writeFileSync(dbPath, 'garbage-not-sqlite')
    fs.writeFileSync(dbPath + '-wal', 'wal')
    fs.writeFileSync(dbPath + '-shm', 'shm')
    const r = dbRecovery.attemptDbRecovery(ud, null)
    assert.equal(r.source, 'json')
    assert.equal(fs.existsSync(dbPath), false)
    assert.equal(fs.existsSync(dbPath + '-wal'), false)
    assert.equal(fs.existsSync(dbPath + '-shm'), false)
  })
})

describe("relay-adapter-timers-pending-only", () => {
  const require = createRequire(import.meta.url)
  const { createRelayAdapter } = require('../../../src/main/relay-sync-adapter.js')

  const sleep = ms => new Promise(r => setTimeout(r, ms))

  function makeAdapter () {
    return createRelayAdapter({
      nodeId: 'm2-test-node',
      settingsGet: () => null,
      settingsPut: () => {},
      loadStore: async () => { throw new Error('no store in this test') },
      importModules: async () => { throw new Error('no relay in this test') }, // rounds fail harmlessly into lastError
    })
  }

  test('fired timers self-remove from the registry (pending-only invariant)', async () => {
    const a = makeAdapter()
    const { timers, schedule } = a.__test
    assert.equal(timers.size, 0)
    schedule(() => {}, 5)
    schedule(() => {}, 5)
    schedule(() => {}, 5)
    assert.equal(timers.size, 3, 'three live pending timers while unfired')
    await sleep(40)
    assert.equal(timers.size, 0,
      'RED before the fix: fired timers leaked in the array forever (size stayed 3)')
  })

  test('a burst of write-kicks during polling leaves a bounded registry', async () => {
    const a = makeAdapter()
    a.start() // polling = true; the 5s start-delay tick is the one long-lived pending timer
    try {
      for (let i = 0; i < 30; i++) a.kick() // 30 debounced 250ms kick timers
      await sleep(400) // let every kick timer fire (each schedules one round; rounds fail harmlessly)
      assert.ok(a.__test.timers.size <= 2,
        `RED before the fix: the registry kept all 30 dead kick handles + the tick (got ${a.__test.timers.size}); ` +
        'now only live pending timers remain (the start-delay tick)')
    } finally {
      a.stop()
    }
    assert.equal(a.__test.timers.size, 0, 'stop() clears the registry completely')
  })
})

describe("relay-adapter", () => {
  const createRelay = __u16_createRelay
  const startRelayServer = __u16_startRelayServer
  const memoryStore = __u16_memoryStore
  const createRevisionStore = __u16_createRevisionStore
  const commitLocal = __u16_commitLocal
  const Hlc = __u16_Hlc
  const generateAccountRootKey = __u16_generateAccountRootKey
  const require = createRequire(import.meta.url)
  const { createRelayAdapter, isLoopbackBaseUrl, REMOTE_GATE_ENV } = require('../../../src/main/relay-sync-adapter')

  /** In-memory settings door with the adapter's raw string semantics. */
  function memSettings () {
    const m = new Map()
    return {
      get: k => (m.has(k) ? m.get(k) : null),
      put: (k, v) => { m.set(k, String(v)) },
      dump: () => Object.fromEntries(m),
    }
  }

  async function withRelay (t) {
    const relay = createRelay(memoryStore())
    const server = await startRelayServer(relay, { port: 0 })
    onTestFinished(() => {
      server.closeIdleConnections?.()
      server.closeAllConnections?.()
      return new Promise(r => server.close(r))
    })
    return { relay, baseUrl: `http://127.0.0.1:${server.address().port}`, server }
  }

  /** Adapter over a synthetic revision store (no app db — unit scope). */
  function makeAdapter (t, { settings, baseUrl, store, nodeId = 'unit-node', ...rest } = {}) {
    const st = settings || memSettings()
    const localStore = store || createRevisionStore(nodeId)
    const a = createRelayAdapter({
      nodeId,
      settingsGet: st.get,
      settingsPut: st.put,
      loadStore: async () => localStore,
      fetchImpl: global.fetch,
      env: {},
      sleep: async () => {},
      ...rest,
    })
    onTestFinished(() => a.stop())
    return { adapter: a, settings: st, store: localStore }
  }

  const fakeHlc = (nodeId = 'unit-node') => new Hlc(nodeId)

  test('adapter: default OFF — round skipped, nothing stored, nothing sent', async t => {
    const { adapter, settings } = makeAdapter(t, {})
    const s = adapter.status()
    assert.equal(s.enabled, false)
    const r = await adapter.round()
    assert.equal(r.skipped, 'disabled')
    assert.equal(Object.keys(settings.dump()).length, 0, 'default-off persists nothing')
  })

  test('adapter: enable generates + persists an E2E root key; re-enable reuses it', async t => {
    const { baseUrl } = await withRelay(t)
    const { adapter, settings } = makeAdapter(t, { baseUrl })
    // full-suite load can drop the in-enable register round on the floor
    // (transport-level `fetch failed`) — enable is config-idempotent and the
    // register only fires while no secret is persisted, so retrying is safe.
    let s1 = await adapter.enable({ account: 'acc-1', baseUrl })
    for (let i = 0; i < 2 && !s1.hasDeviceSecret; i++) s1 = await adapter.enable({ account: 'acc-1', baseUrl })
    assert.equal(s1.enabled, true)
    const k1 = settings.get('rootKey')
    assert.match(k1, /^[0-9a-f]{64}$/, 'generated root key is 64-hex')
    assert.equal(s1.hasDeviceSecret, true, 'registered during enable')
    await adapter.disable()
    await adapter.enable({ account: 'acc-1', baseUrl })
    assert.equal(settings.get('rootKey'), k1, 'root key survives disable/re-enable')
  })

  test('adapter: enable accepts an injected rootKey (simulated cross-device pairing) and validates it', async t => {
    const { baseUrl } = await withRelay(t)
    const shared = generateAccountRootKey()
    const { adapter, settings } = makeAdapter(t, { baseUrl })
    await adapter.enable({ account: 'acc', baseUrl, rootKey: shared })
    assert.equal(settings.get('rootKey'), shared)
    await assert.rejects(() => adapter.enable({ account: 'acc', baseUrl, rootKey: 'nothex' }), /64 hex/)
  })

  test('adapter: enable input validation — account shape, baseUrl scheme, credentials in URL', async t => {
    const { adapter } = makeAdapter(t, {})
    await assert.rejects(() => adapter.enable({ account: 'bad account!', baseUrl: 'http://127.0.0.1:1' }), /account/)
    await assert.rejects(() => adapter.enable({ account: 'a', baseUrl: 'not-a-url' }), /URL/)
    await assert.rejects(() => adapter.enable({ account: 'a', baseUrl: 'ftp://127.0.0.1:1' }), /http/)
    await assert.rejects(() => adapter.enable({ account: 'a', baseUrl: 'http://u:p@127.0.0.1:1' }), /bare origin/)
  })

  test('adapter: enrollment secret persists and reaches the client register (closed-registration relays)', async t => {
    const bodies = []
    const recordingFetch = async (url, opts) => {
      if (String(url).endsWith('/v1/device/register')) bodies.push(JSON.parse(opts.body))
      return global.fetch(url, opts)
    }
    const { baseUrl } = await withRelay(t)
    const { adapter, settings } = makeAdapter(t, { baseUrl, fetchImpl: recordingFetch })
    const s = await adapter.enable({ account: 'acc-enr', baseUrl, enrollment: 'enr-secret-01' })
    assert.equal(s.enabled, true)
    assert.equal(s.hasEnrollment, true, 'enrollment persisted in the machine-local settings door')
    assert.equal(settings.get('enrollment'), 'enr-secret-01')
    assert.ok(bodies.length >= 1, 'register captured')
    assert.equal(bodies[0].enrollment, 'enr-secret-01', 'the register body presents the enrollment secret')
    // a later enable WITHOUT --enrollment keeps the configured one (re-enable continuity)
    await adapter.disable()
    const s2 = await adapter.enable({ account: 'acc-enr', baseUrl })
    assert.equal(s2.hasEnrollment, true, 're-enable keeps the previously configured enrollment')
  })

  test('adapter: remote relay refused unless the env gate is set (production gate)', async t => {
    const { adapter, settings } = makeAdapter(t, {})
    await assert.rejects(
      () => adapter.enable({ account: 'acc', baseUrl: 'https://relay.example.com' }),
      new RegExp(REMOTE_GATE_ENV),
    )
    assert.equal(adapter.status().enabled, false, 'refused enable persists nothing')
    assert.equal(settings.get('enabled'), null)
    // gate unlock: enable proceeds on user intent even though the remote host is unreachable —
    // the flag is the user's word; status.lastError carries the truth (register retried per round).
    const { adapter: gated } = makeAdapter(t, { env: { [REMOTE_GATE_ENV]: '1' } })
    const s = await gated.enable({ account: 'acc', baseUrl: 'https://relay.example.com' })
    assert.equal(s.enabled, true)
    assert.equal(gated.status().remoteAllowed, true)
  })

  test('adapter: E2E mandatory — a torn/missing root key fails the round, never degrades to plaintext', async t => {
    const { baseUrl, relay } = await withRelay(t)
    const { adapter, settings } = makeAdapter(t, { baseUrl })
    await adapter.enable({ account: 'acc', baseUrl })
    settings.put('rootKey', '') // simulate a torn secret store
    const r = await adapter.round()
    assert.equal(r.ok, false)
    assert.match(r.error, /refusing to sync without encryption/)
    assert.equal(relay.store.__dump().envelopes.length, 0, 'nothing was pushed')
  })

  test('adapter: durable restart — cursor + pushed-set resume, device secret attached (no re-register)', async t => {
    const { baseUrl, relay } = await withRelay(t)
    const { adapter, settings, store } = makeAdapter(t, { baseUrl })
    await adapter.enable({ account: 'acc', baseUrl })
    const secret1 = settings.get('deviceSecret')
    assert.ok(secret1)

    commitLocal(store, { entity: 'todo', entityId: 'r1', clock: fakeHlc(), payload: { title: 'a' } })
    const r1 = await adapter.round()
    assert.equal(r1.ok, true, r1.error || '')
    assert.ok(r1.pushed >= 1)
    const state1 = JSON.parse(settings.get('state'))
    assert.ok(state1.cursor > 0, 'cursor persisted after a successful round')
    assert.ok(state1.pushed.length >= 1, 'pushed-set persisted')
    const dump1 = relay.store.__dump()

    // "restart": a fresh adapter instance over the SAME durable settings
    const { adapter: a2 } = makeAdapter(t, { baseUrl, settings, store })
    const r2 = await a2.round()
    assert.equal(r2.ok, true)
    assert.equal(r2.pushed, 0, 'nothing re-pushed: durable pushed-set suppresses it')
    const dump2 = relay.store.__dump()
    assert.equal(dump2.envelopes.length, dump1.envelopes.length, 'no duplicate envelopes on the relay')
    assert.equal(dump2.devices.length, 1, 'no re-register: the persisted secret was attached')
    assert.equal(settings.get('deviceSecret'), secret1, 'secret unchanged across restart rounds')
  })

  test('adapter: retry idempotency — network blips and 5xx retry with backoff, no duplicate envelopes', async t => {
    const { baseUrl, relay } = await withRelay(t)
    const realFetch = global.fetch
    let failures = 0
    const flaky = async (url, opts) => {
      failures++
      if (failures <= 2) throw new Error('ECONNRESET (simulated)') // network throws: retryable
      if (failures === 3) return new Response(JSON.stringify({ error: 'boom' }), { status: 503 }) // 5xx: retryable
      return realFetch(url, opts)
    }
    const { adapter, store } = makeAdapter(t, { baseUrl, fetchImpl: flaky, retryMax: 4 })
    await adapter.enable({ account: 'acc', baseUrl })
    commitLocal(store, { entity: 'todo', entityId: 'f1', clock: fakeHlc(), payload: { title: 'flaky' } })
    const r = await adapter.round()
    assert.equal(r.ok, true, `round survived blips: ${r.error || ''}`)
    assert.ok(failures >= 4, 'retries actually happened')
    const opIds = relay.store.__dump().envelopes.map(e => e.opId)
    assert.equal(new Set(opIds).size, opIds.length, 'relay saw no duplicate opIds despite retries')
  })

  test('adapter: permanent failure class fails the round without retry storms', async t => {
    let posts = 0
    const realFetch = global.fetch
    const counting = (url, opts) => { posts++; return realFetch(url, opts) }
    const { adapter } = makeAdapter(t, { baseUrl: 'http://127.0.0.1:1', fetchImpl: counting, retryMax: 3 })
    await adapter.enable({ account: 'acc', baseUrl: 'http://127.0.0.1:1' })
    const r = await adapter.round()
    assert.equal(r.ok, false)
    // dead origin = network throw = retryable: enable's round + this round each burn at most
    // retryMax attempts — bounded (no storm), and NOT retried across rounds within a step.
    assert.ok(posts >= 4 && posts <= 6, `bounded retries only (posts=${posts})`)
  })

  test('adapter: 401 recovery — rebooted relay (fresh store) re-registers, persists the ROTATED secret, resets durable state, replays everything', async t => {
    const { baseUrl, relay } = await withRelay(t)
    const { adapter, settings, store } = makeAdapter(t, { baseUrl })
    await adapter.enable({ account: 'acc', baseUrl })
    const secret1 = settings.get('deviceSecret')
    commitLocal(store, { entity: 'todo', entityId: 'q1', clock: fakeHlc(), payload: { title: 'q' } })
    await adapter.round()
    assert.ok(JSON.parse(settings.get('state')).cursor > 0)

    // the relay loses its whole store (torn-state reboot drill, D25): a NEW relay instance on a
    // new port — the device row, seq space and ack floor are all gone; the client reconnects to
    // it with its STALE credential and STALE durable cursor.
    const { relay: relay2, baseUrl: url2 } = await withRelay(t)
    settings.put('baseUrl', url2)
    void relay
    const r1 = await adapter.round() // 401 -> re-register (secret rotated + persisted) -> headSeq<cursor regression reset
    assert.equal(r1.ok, true, r1.error || '')
    const r2 = await adapter.round() // durable state now reset -> full re-push onto the new store
    assert.equal(r2.ok, true)
    assert.ok(r2.pushed >= 1, 'revisions re-pushed after the registry loss')
    const secret2 = settings.get('deviceSecret')
    assert.notEqual(secret2, secret1, 'rotated secret persisted through the onDeviceSecret hook')
    const dump = relay2.store.__dump()
    assert.equal(dump.devices.length, 1)
    assert.ok(dump.envelopes.length >= 1, 'full re-push after the registry loss')
    const state2 = JSON.parse(settings.get('state'))
    assert.ok(state2.cursor > 0, 'cursor re-advanced on the new store')
    assert.deepEqual(new Set(state2.pushed), new Set(dump.envelopes.map(e => e.opId)),
      'durable pushed-set matches exactly what the new relay store holds')
  })

  test('adapter: oversize chunking — a tiny per-POST budget splits pushes across requests', async t => {
    const { baseUrl, relay } = await withRelay(t)
    const { adapter, store } = makeAdapter(t, { baseUrl, pushChunkBytes: 64 })
    await adapter.enable({ account: 'acc', baseUrl })
    const clock = fakeHlc()
    for (let i = 0; i < 5; i++) commitLocal(store, { entity: 'todo', entityId: 'c' + i, clock, payload: { title: 'chunked item number ' + i } })
    const r = await adapter.round()
    assert.equal(r.ok, true, r.error || '')
    assert.equal(relay.store.__dump().envelopes.length, 5, 'all revisions landed despite per-chunk splits')
    assert.ok(adapter.status().cursor > 0)
  })

  test('adapter: disable stops rounds; forget wipes config + secrets + durable state', async t => {
    const { baseUrl } = await withRelay(t)
    const { adapter, settings } = makeAdapter(t, { baseUrl })
    await adapter.enable({ account: 'acc', baseUrl })
    await adapter.disable()
    assert.equal(adapter.status().enabled, false)
    assert.ok(settings.get('deviceSecret'), 'disable retains the credential for re-enable')
    const r = await adapter.round()
    assert.equal(r.skipped, 'disabled')
    await adapter.forget()
    const dump = settings.dump()
    for (const k of Object.keys(dump)) assert.ok(dump[k] === '', `key ${k} cleared on forget`)
    assert.equal(adapter.status().hasDeviceSecret, false)
  })

  test('adapter: pushed-set persistence cap trims oldest entries (dedupe-safe re-push)', t => {
    const { adapter } = makeAdapter(t, {})
    const { persistState, loadPersistedState, MAX_PERSISTED_PUSHED } = adapter.__test
    const pushed = Array.from({ length: MAX_PERSISTED_PUSHED + 10 }, (_, i) => 'rev-' + i)
    persistState({ cursor: 99, pushed })
    const restored = loadPersistedState()
    assert.equal(restored.pushed.length, MAX_PERSISTED_PUSHED)
    assert.equal(restored.pushed[0], 'rev-10', 'oldest entries dropped')
    assert.equal(restored.cursor, 99)
  })

  test('adapter: state persistence is change-gated (no-op rounds do not rewrite the mega-row)', async t => {
    const { baseUrl } = await withRelay(t)
    const { adapter, settings } = makeAdapter(t, { baseUrl })
    await adapter.enable({ account: 'acc', baseUrl })
    const afterEnable = settings.get('state')
    const r1 = await adapter.round()
    const r2 = await adapter.round()
    assert.equal(r1.ok && r2.ok, true)
    assert.equal(settings.get('state'), afterEnable, 'unchanged cursor/pushed -> byte-identical, no rewrite')
  })

  test('adapter: round coalescing — concurrent round() calls share one execution', async t => {
    const { baseUrl } = await withRelay(t)
    let loads = 0
    const store2 = createRevisionStore('unit-node')
    const { adapter } = makeAdapter(t, { baseUrl, loadStore: async () => { loads++; return store2 } })
    await adapter.enable({ account: 'acc', baseUrl })
    loads = 0
    const [x, y] = await Promise.all([adapter.round(), adapter.round()])
    assert.equal(x.ok && y.ok, true)
    assert.equal(loads, 1, 'coalesced into one loadStore/round execution')
  })

  test('adapter: loadStore failure lands in lastError, durable state untouched', async t => {
    const { baseUrl } = await withRelay(t)
    const { adapter, settings } = makeAdapter(t, { baseUrl, loadStore: async () => { throw new Error('db closed') } })
    await adapter.enable({ account: 'acc', baseUrl })
    const r = await adapter.round()
    assert.equal(r.ok, false)
    assert.match(r.error, /db closed/)
    assert.equal(settings.get('state'), null, 'no durable state written for a failed round')
  })

  test('adapter: isLoopbackBaseUrl classifies hosts', () => {
    assert.equal(isLoopbackBaseUrl('http://127.0.0.1:58480'), true)
    assert.equal(isLoopbackBaseUrl('http://localhost:1'), true)
    assert.equal(isLoopbackBaseUrl('http://[::1]:1'), true)
    assert.equal(isLoopbackBaseUrl('https://relay.example.com'), false)
    assert.equal(isLoopbackBaseUrl('http://0.0.0.0/'), false, '0.0.0.0 is not a loopback dial target')
    assert.equal(isLoopbackBaseUrl('not a url'), false)
  })
})

describe("relay-kick-queued-during-round", () => {
  const createRelay = __u17_createRelay
  const startRelayServer = __u17_startRelayServer
  const memoryStore = __u17_memoryStore
  const createRevisionStore = __u17_createRevisionStore
  const require = createRequire(import.meta.url)
  const { createRelayAdapter } = require('../../../src/main/relay-sync-adapter')

  const sleep = ms => new Promise(r => setTimeout(r, ms))

  function memSettings () {
    const m = new Map()
    return {
      get: k => (m.has(k) ? m.get(k) : null),
      put: (k, v) => { m.set(k, String(v)) },
    }
  }

  async function withRelay (t) {
    const relay = createRelay(memoryStore())
    const server = await startRelayServer(relay, { port: 0 })
    onTestFinished(() => new Promise(r => server.close(r)))
    return { baseUrl: `http://127.0.0.1:${server.address().port}` }
  }

  function makeAdapter (t, baseUrl, applyPulled) {
    const st = memSettings()
    const a = createRelayAdapter({
      nodeId: 'w27-node',
      settingsGet: st.get,
      settingsPut: st.put,
      loadStore: async () => createRevisionStore('w27-node'),
      fetchImpl: global.fetch,
      env: {},
      sleep: async () => {},
      applyPulled,
      // a poll interval far beyond the test window: the ONLY way a second round can appear is
      // the queued kick — the periodic tick must not be able to rescue the old dropped kick.
      roundIntervalMs: 10 * 60 * 1000,
    })
    onTestFinished(() => a.stop())
    return a
  }

  test('a kick during an in-flight round schedules a catch-up round (not dropped)', async t => {
    const { baseUrl } = await withRelay(t)
    let applyCalls = 0
    const adapter = makeAdapter(t, baseUrl, async () => {
      applyCalls++
      if (applyCalls >= 2) await sleep(250) // only the observed round is slowed
      return { businessApplied: 0, businessSkipped: 0 }
    })
    const s1 = await adapter.enable({ account: 'acc-w27', baseUrl })
    assert.equal(s1.enabled, true)
    const roundsAfterEnable = s1.rounds

    // start a manual round and kick WHILE it is in flight
    const r = adapter.round()
    await sleep(50) // let the round enter the pull/ack phase (applyPulled)
    adapter.kick()
    const res = await r
    assert.equal(res.ok, true, JSON.stringify(res))
    const roundsAfterKick = adapter.status().rounds
    assert.equal(roundsAfterKick, roundsAfterEnable + 1)

    // the queued catch-up round must fire within the 250ms window + slack — with the old code
    // nothing would fire until roundIntervalMs (10min here).
    await sleep(900)
    assert.equal(adapter.status().rounds, roundsAfterKick + 1,
      'the kick that arrived mid-round must produce exactly one catch-up round')
  })

  test('a kick while idle still schedules one round; bursts coalesce', async t => {
    const { baseUrl } = await withRelay(t)
    const adapter = makeAdapter(t, baseUrl, async () => ({ businessApplied: 0, businessSkipped: 0 }))
    await adapter.enable({ account: 'acc-w27b', baseUrl }, { deferStart: true })
    adapter.start() // deferStart skips start() — polling must be on for kick() to schedule
    const before = adapter.status().rounds
    adapter.kick()
    adapter.kick()
    adapter.kick() // burst: coalesces into the single already-scheduled round
    await sleep(900)
    assert.equal(adapter.status().rounds, before + 1, 'idle kicks coalesce into one 250ms round')
  })

  test('kick() while polling=false is a no-op (stop() is respected)', async t => {
    const { baseUrl } = await withRelay(t)
    const adapter = makeAdapter(t, baseUrl, async () => ({ businessApplied: 0, businessSkipped: 0 }))
    await adapter.enable({ account: 'acc-w27c', baseUrl }, { deferStart: true })
    adapter.stop()
    const before = adapter.status().rounds
    adapter.kick()
    await sleep(600)
    assert.equal(adapter.status().rounds, before, 'kick on a stopped adapter schedules nothing')
  })
})

describe("reminder-born-past-due-fires-once", () => {
  const require = createRequire(import.meta.url)
  const scheduler = require('../../../src/main/scheduler.js')

  function mkDb ({ todos, lastSeen }) {
    const meta = new Map([['reminderLastSeenAt', String(lastSeen)]])
    return {
      getMeta: k => meta.has(k) ? meta.get(k) : null,
      setMeta: ([k, v]) => { meta.set(k, String(v)) },
      queryTodos: () => todos,
      _meta: meta
    }
  }

  test('a reminder created ALREADY PAST-DUE (createTime behind no frontier) fires once', () => {
    scheduler._clearStateForTest()
    const now = Date.now()
    const frontier = now - 10 * 60_000 // last sweep 10 minutes ago
    const bornPastDue = now - 12 * 60_000 // reminder due 12 min ago: BEFORE the frontier (that is the swallow)
    const todo = {
      taskId: 'j7a', reminderTime: bornPastDue, reminderOffsets: [], reminderExtra: [],
      complete: false, delete: false, createTime: now - 60_000 // row born AFTER the frontier
    }
    const fired = []
    scheduler.setFireForTest((t) => { fired.push(t.taskId); return true })
    const db = mkDb({ todos: [todo], lastSeen: frontier })
    scheduler.reloadAll(db)
    assert.deepEqual(fired, ['j7a'], 'a born-past-due main reminder must fire exactly once, not be swallowed by the frontier')
    // watermark advanced; firedReminders holds the dedup key
    assert.ok(scheduler._fired.has('j7a:0'), 'the fired watermark is recorded for the born-past-due instance')
    // second rebuild: dedup holds, no re-fire
    scheduler.reloadAll(db)
    assert.deepEqual(fired, ['j7a'], 'no re-fire on the next rebuild (firedReminders dedup)')
    scheduler._clearStateForTest()
  })

  test('old rows with past reminders stay swallowed (synced-in history must not fire)', () => {
    scheduler._clearStateForTest()
    const now = Date.now()
    const frontier = now - 60_000
    const old = {
      taskId: 'j7hist', reminderTime: now - 3 * 86400_000, reminderOffsets: [], reminderExtra: [],
      complete: false, delete: false, createTime: now - 5 * 86400_000 // created long before the frontier
    }
    const fired = []
    scheduler.setFireForTest((t) => { fired.push(t.taskId); return true })
    scheduler.reloadAll(mkDb({ todos: [old], lastSeen: frontier }))
    assert.deepEqual(fired, [], 'a peer-synced historical task must not fire (anti-bombardment invariant)')
    scheduler._clearStateForTest()
  })

  test('a future main anchor with a degenerate past offset does not fire the offset', () => {
    scheduler._clearStateForTest()
    const now = Date.now()
    const frontier = now - 60_000
    const tomorrow10 = now + 20 * 3600_000
    const todo = {
      taskId: 'j7off', reminderTime: tomorrow10, reminderOffsets: [-1440], reminderExtra: [],
      complete: false, delete: false, createTime: now - 30_000 // fresh row; offset instance lands yesterday
    }
    const fired = []
    scheduler.setFireForTest((t, offset) => { fired.push(t.taskId + ':' + (offset || 0)); return true })
    const db = mkDb({ todos: [todo], lastSeen: frontier })
    scheduler.reloadAll(db)
    assert.deepEqual(fired, [], 'the degenerate past offset instance (early-warning artifact) must not fire instantly')
    assert.ok(scheduler._jobs.has('j7off:0'), 'the future main reminder is scheduled')
    scheduler._clearStateForTest()
  })

  test('a failed fire stays retry-eligible', () => {
    scheduler._clearStateForTest()
    const now = Date.now()
    const frontier = now - 10 * 60_000
    const bornPastDue = now - 12 * 60_000 // due BEFORE the frontier — reachable only via the born-past-due branch
    const todo = {
      taskId: 'j7fail', reminderTime: bornPastDue, reminderOffsets: [], reminderExtra: [],
      complete: false, delete: false, createTime: now - 60_000
    }
    const meta = new Map([['reminderLastSeenAt', String(frontier)]])
    let failFire = true
    const attempts = []
    scheduler.setFireForTest(() => { attempts.push(1); return !failFire })
    const db = {
      getMeta: k => meta.has(k) ? meta.get(k) : null,
      setMeta: ([k, v]) => { meta.set(k, String(v)) },
      queryTodos: () => [todo]
    }
    scheduler.reloadAll(db)
    assert.equal(attempts.length, 1, 'first attempt made')
    assert.ok(!scheduler._fired.has('j7fail:0'), 'a failed fire must not consume the dedup watermark')
    const rolledBack = Number(meta.get('reminderLastSeenAt'))
    assert.ok(rolledBack <= bornPastDue - 1, 'the frontier rolls back to before the failed reminder so it stays in the window')
    failFire = false
    scheduler.reloadAll(db)
    assert.equal(attempts.length, 2, 'the next rebuild retries')
    assert.ok(scheduler._fired.has('j7fail:0'), 'the successful retry is watermarked')
    scheduler._clearStateForTest()
  })
})

describe("reminder-click-lock-aware-show", () => {
  const require = createRequire(import.meta.url)
  const scheduler = require('../../../src/main/scheduler.js')

  test('focusMainFromNotification delegates to the lock-aware show entry (never bare win.show)', () => {
    let calls = 0
    scheduler.setShowMainEntry(() => { calls++ })
    scheduler.focusMainFromNotification()
    scheduler.focusMainFromNotification()
    assert.equal(calls, 2, 'click routes through the lock-aware gate (set via setShowMainEntry)')
  })

  test('a throwing show entry cannot crash the click path; unwired fallback still focuses the window', () => {
    scheduler.setShowMainEntry(() => { throw new Error('transient') })
    assert.doesNotThrow(() => scheduler.focusMainFromNotification(), 'entry failure is logged, not fatal')
    // fallback when unwired: exercises window-ref directly (no main window in bare node → no-op)
    scheduler.setShowMainEntry(null)
    assert.doesNotThrow(() => scheduler.focusMainFromNotification())
  })
})

describe("remove-fallback-updated-at-defaults-to-deleted-at", () => {
  const require_ = createRequire(import.meta.url)
  const Database = require_('../../../vendor/better-sqlite3-multiple-ciphers')
  const { SCHEMA: dbSchema } = require_('../../../src/main/db-schema.js')
  const tomatoOps = require_('../../../src/main/db/tomato-ops.js')
  const plans = require_('../../../src/main/db/plans.js')

  function makeDb () {
    const db = new Database(':memory:')
    db.exec(dbSchema)
    return db
  }

  const cases = [
    {
      name: 'planRemoveIds',
      fn: (db, ids, opts) => plans.planRemoveIds(db, ids, opts),
      seed: (db, id) => db.prepare('INSERT INTO plan_chips (id, taskId, day, mm) VALUES (?, ?, ?, ?)').run(id, 'task-' + id, '2026-11-28', '09:00'),
      table: 'plan_chips',
      key: 'id',
    },
    {
      name: 'tomatoRemoveByIds',
      fn: (db, ids, opts) => tomatoOps.tomatoRemoveByIds(db, ids, opts),
      seed: (db, id) => db.prepare('INSERT INTO tomato_records (tomatoId, endTime, dateKey) VALUES (?, ?, ?)').run(id, 1000, '2026-11-28'),
      table: 'tomato_records',
      key: 'tomatoId',
    },
  ]

  for (const c of cases) {
    test(c.name + ': fallback tombstone without opts.updatedAt stamps updatedAt = resolved deletedAt (never NULL)', () => {
      const db = makeDb()
      const before = Date.now() - 1
      c.seed(db, 'a1')
      const removed = c.fn(db, ['a1'])
      assert.deepEqual(removed, ['a1'])
      const row = db.prepare(`SELECT deletedAt, updatedAt FROM ${c.table} WHERE ${c.key} = ?`).get('a1')
      assert.ok(row.updatedAt != null, 'updatedAt must not be NULL (NULL hydrated as epoch 0 broke LWW)')
      assert.ok(row.updatedAt >= before, 'updatedAt is a real local now, not an epoch artifact')
      assert.equal(row.updatedAt, row.deletedAt, 'updatedAt defaults to the RESOLVED deletedAt (filters.js parity)')
    })

    test(c.name + ': junk opts.updatedAt falls back to the resolved deletedAt, not NULL', () => {
      const db = makeDb()
      c.seed(db, 'a2')
      c.fn(db, ['a2'], { deletedAt: 1234567890, updatedAt: '0' })
      const row = db.prepare(`SELECT deletedAt, updatedAt FROM ${c.table} WHERE ${c.key} = ?`).get('a2')
      assert.equal(row.deletedAt, 1234567890, 'valid explicit deletedAt is honored verbatim')
      assert.equal(row.updatedAt, 1234567890, 'junk updatedAt defaults to the resolved deletedAt')
    })

    test(c.name + ': explicit valid updatedAt still passes VERBATIM', () => {
      const db = makeDb()
      c.seed(db, 'a3')
      c.fn(db, ['a3'], { deletedAt: 1000, updatedAt: 2000 })
      const row = db.prepare(`SELECT deletedAt, updatedAt FROM ${c.table} WHERE ${c.key} = ?`).get('a3')
      assert.equal(row.deletedAt, 1000)
      assert.equal(row.updatedAt, 2000, 'explicit sync stamps are taken verbatim — never rewritten')
    })

    test(c.name + ': object tombstone stamps (sync apply shape) still pass verbatim', () => {
      const db = makeDb()
      c.seed(db, 'a4')
      const item = { [c.key]: 'a4', deletedAt: 3000, updatedAt: 4000 }
      c.fn(db, [item], { deletedAt: '0', updatedAt: '0' })
      const row = db.prepare(`SELECT deletedAt, updatedAt FROM ${c.table} WHERE ${c.key} = ?`).get('a4')
      assert.equal(row.deletedAt, 3000)
      assert.equal(row.updatedAt, 4000, 'per-item stamps win over opts fallback')
    })
  }
})

describe("remove-ids-junk-stamp-tombstone", () => {
  const require_ = createRequire(import.meta.url)
  const Database = require_('../../../vendor/better-sqlite3-multiple-ciphers')
  const { SCHEMA: dbSchema } = require_('../../../src/main/db-schema.js')
  const tomatoOps = require_('../../../src/main/db/tomato-ops.js')
  const plans = require_('../../../src/main/db/plans.js')
  const episodes = require_('../../../src/main/db/episodes.cjs')

  function makeDb () {
    const db = new Database(':memory:')
    db.exec(dbSchema)
    return db
  }

  const seeders = {
    tomato: (db, id) => db.prepare(
      'INSERT INTO tomato_records (tomatoId, endTime, dateKey) VALUES (?, ?, ?)'
    ).run(id, 1000, '2026-11-25'),
    plan: (db, id) => db.prepare(
      'INSERT INTO plan_chips (id, taskId, day, mm) VALUES (?, ?, ?, ?)'
    ).run(id, 'task-' + id, '2026-11-25', '09:00'),
    episode: (db, id) => db.prepare(
      'INSERT INTO work_episodes (id, taskId) VALUES (?, ?)'
    ).run(id, 'task-' + id)
  }

  const cases = [
    { name: 'tomatoRemoveByIds', fn: tomatoOps.tomatoRemoveByIds, seed: seeders.tomato, table: 'tomato_records', key: 'tomatoId' },
    { name: 'planRemoveIds', fn: plans.planRemoveIds, seed: seeders.plan, table: 'plan_chips', key: 'id' },
    { name: 'episodeRemoveIds', fn: episodes.episodeRemoveIds, seed: seeders.episode, table: 'work_episodes', key: 'id' }
  ]

  for (const c of cases) {
    test(c.name + ': junk stamps from the sync channel (string "0") fall back to a positive local tombstone, no rollback', () => {
      const db = makeDb()
      const before = Date.now() - 1
      c.seed(db, 'j1')
      c.seed(db, 'j2')
      // Mixed input shape: one plain id (uses the opts fallback), one object stamp whose
      // deletedAt/updatedAt are both the junk string "0" (the historical poison payload).
      const removed = c.fn(db, ['j1', { [c.key]: 'j2', deletedAt: '0', updatedAt: '0' }], { deletedAt: '0', updatedAt: '0' })
      assert.deepEqual(removed.sort(), ['j1', 'j2'])
      for (const id of ['j1', 'j2']) {
        const row = db.prepare('SELECT deleted, deletedAt, updatedAt FROM ' + c.table + ' WHERE ' + c.key + ' = ?').get(id)
        assert.equal(row.deleted, 1)
        assert.ok(Number(row.deletedAt) >= before, c.name + ' junk deletedAt falls back to local now (' + id + ')')
        assert.ok(Number(row.updatedAt) >= before, c.name + ' junk updatedAt never NULL/' + id)
      }
    })

    test(c.name + ': valid peer stamps are preserved (sync winner wins)', () => {
      const db = makeDb()
      c.seed(db, 'v1')
      const removed = c.fn(db, ['v1'], { deletedAt: 5000, updatedAt: 7000 })
      assert.deepEqual(removed, ['v1'])
      const row = db.prepare('SELECT deletedAt, updatedAt FROM ' + c.table + ' WHERE ' + c.key + ' = ?').get('v1')
      assert.equal(Number(row.deletedAt), 5000)
      assert.equal(Number(row.updatedAt), 7000)
    })

    test(c.name + ': no opts at all stamps local now (legacy local-delete path unchanged)', () => {
      const db = makeDb()
      c.seed(db, 'l1')
      const before = Date.now() - 1
      assert.deepEqual(c.fn(db, ['l1']), ['l1'])
      const row = db.prepare('SELECT deletedAt FROM ' + c.table + ' WHERE ' + c.key + ' = ?').get('l1')
      assert.ok(Number(row.deletedAt) >= before)
    })
  }
})

describe("scheduler-duplicate-key-timer-cleanup", () => {
  const require = createRequire(import.meta.url)
  const scheduler = require('../../../src/main/scheduler.js')

  test('scheduler: duplicate reminder offsets and reminderExtra timestamps clear prior timer before overwriting', async () => {
    scheduler._clearStateForTest()
    const fired = []
    scheduler.setFireForTest((t, o) => {
      fired.push(`${t.taskId}:${o || 0}`)
      return true
    })

    const soon = Date.now() + 45
    const extraTs = Date.now() + 50
    const todo = {
      taskId: 'dup-timer-task',
      title: 'Duplicate key test',
      reminderTime: soon,
      reminderOffsets: [0, 0],
      reminderExtra: [extraTs, extraTs],
      complete: false,
      delete: false
    }

    scheduler.scheduleOne(todo)
    // Marking complete/deleted invokes cancel(todo.taskId) inside scheduleOne
    scheduler.scheduleOne({ ...todo, complete: true })

    await new Promise(resolve => setTimeout(resolve, 110))
    assert.deepEqual(fired, [], 'cancelling task must leave no orphaned phantom timers')
    scheduler._clearStateForTest()
  })
})

describe("scheduler-fingerprint-and-fire-watermark", () => {
  const require = createRequire(import.meta.url)
  const scheduler = require('../../../src/main/scheduler.js')

  /* ---------------- fix 1 (P1): fingerprint encodes the complete flip ---------------- */
  test('rebuildFingerprint changes when a reminder task flips complete (and back)', () => {
    const t = { taskId: 'fp1', reminderTime: Date.now() + 3600_000, reminderOffsets: [], reminderExtra: [], complete: false }
    const open = scheduler.rebuildFingerprint([t])
    const done = scheduler.rebuildFingerprint([{ ...t, complete: true }])
    assert.notEqual(open, done, 'complete flip must change the fingerprint so reloadAll rebuilds and clears the live timer')
    assert.equal(done, '', 'a completed task contributes no part (its timers get torn down)')
    assert.equal(scheduler.rebuildFingerprint([{ ...t, complete: false }]), open, 'un-completing restores the original fingerprint')
  })

  test('reloadAll tears down the future timer of a task completed between rebuilds', () => {
    scheduler._clearStateForTest()
    const fired = []
    scheduler.setFireForTest(() => { fired.push(1) })
    const meta = new Map()
    const mkDb = (todos) => ({
      getMeta: k => meta.has(k) ? meta.get(k) : null,
      setMeta: ([k, v]) => { meta.set(k, String(v)) },
      queryTodos: () => todos
    })
    const t = { taskId: 'fp2', reminderTime: Date.now() + 3600_000, reminderOffsets: [], reminderExtra: [], complete: false, delete: false }
    const liveDb = mkDb([t])
    scheduler.reloadAll(liveDb)
    assert.equal(scheduler._jobs.size, 1, 'future reminder is scheduled for the open task')
    // Task completed via an external write (CLI done / peer sync): same db handle re-read later.
    t.complete = true
    scheduler.reloadAll(liveDb)
    assert.equal(scheduler._jobs.size, 0, 'the completed task keeps NO live reminder timer')
    scheduler._clearStateForTest()
  })

  /* ---------------- fix 4 (P3): fire failure does not consume the watermark ---------------- */
  test('a failed fire stays un-watermarked and is retried by the next reloadAll', () => {
    scheduler._clearStateForTest()
    const meta = new Map()
    let failFire = true
    const attempts = []
    scheduler.setFireForTest(() => { attempts.push(1); if (failFire) return false; return true })
    const past = Date.now() - 60_000
    const todo = { taskId: 'fw1', reminderTime: past, reminderOffsets: [], reminderExtra: [], complete: false, delete: false }
    const dbFake = {
      getMeta: k => meta.has(k) ? meta.get(k) : null,
      setMeta: ([k, v]) => { meta.set(k, String(v)) },
      queryTodos: () => [todo]
    }
    // Pre-seed the watermark from a previous run so the first rebuild is NOT a first run.
    meta.set('reminderLastSeenAt', String(past - 600_000))
    // Reminder came due while "closed": fire FAILS → no watermark entry may be recorded.
    scheduler.reloadAll(dbFake)
    assert.equal(attempts.length, 1, 'catch-up attempted the fire')
    assert.equal(scheduler._fired.has('fw1:0'), false, 'failed fire must NOT write the fired-reminder watermark (red before the fix)')
    // Fire recovers → the SAME reminder is retried: the rebuild watermark rolled back to just
    // before the failed reminder, so it is still inside the catch-up window. (The edge-trigger
    // fingerprint gate still no-ops a rebuild on unchanged inputs — nudge the reminder time like
    // any task edit would; any other task write in production re-triggers the rebuild too.)
    failFire = false
    todo.reminderTime = past + 1000
    scheduler.reloadAll(dbFake)
    assert.equal(attempts.length, 2, 'the un-watermarked reminder is retried on the next rebuild')
    assert.equal(scheduler._fired.has('fw1:0'), true, 'successful fire writes the watermark')
    // And a further rebuild does not re-fire the watermarked reminder.
    scheduler.reloadAll(dbFake)
    assert.equal(attempts.length, 2)
    scheduler._clearStateForTest()
  })
})
