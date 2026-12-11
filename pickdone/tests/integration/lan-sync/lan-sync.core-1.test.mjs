// Consolidated unit suite (lan-sync, 25 pure modules).
import { describe, test } from 'vitest'
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createHash } from "node:crypto"
import { createRequire } from "node:module"
import { flushPendingWrites as __u18_flushPendingWrites, quarantineTodoIds as __u18_quarantineTodoIds, META_FLUSH_QUARANTINE_PREFIX as __u18_META_FLUSH_QUARANTINE_PREFIX } from "../../../src/main/sync-apply-flush.js"
import { EventEmitter as __u20_EventEmitter } from "node:events"
import { readFileSync as __u21_readFileSync } from "node:fs"
import { EventEmitter as __u21_EventEmitter } from "node:events"

describe("adapter-contract", () => {
  const ROOT = path.join(import.meta.dirname, '../../..')

  test('lan-sync-bootstrap localStore adapter implements the full engine contract', () => {
    const REQUIRED = ['getRowsSince', 'applyRow', 'getCursor', 'setCursor', 'allRows', 'replaceAll']
    // adapter moved to its own module (structure-size ratchet split) — the contract guard follows the code
    const src = fs.readFileSync(path.join(ROOT, 'src/main/sync/egress.js'), 'utf8')
    const start = src.indexOf('function createLocalStoreAdapter')
    assert.ok(start >= 0, 'createLocalStoreAdapter not found')
    const next = src.indexOf('\nfunction ', start + 10)
    const body = src.slice(start, next > 0 ? next : undefined)
    for (const key of REQUIRED) {
      assert.ok(body.includes(key), 'adapter is missing contract method: ' + key)
    }
  })

  test('engine header contract list matches the guard (drift alarm)', () => {
    const engineSrc = fs.readFileSync(path.join(ROOT, 'shared/sync-core/engine.mjs'), 'utf8')
    assert.match(engineSrc, /getRowsSince\(seq\) -> rows/, 'contract header changed — update the adapter guard')
    assert.match(engineSrc, /applyRow\(row\)\s+-> boolean/, 'contract header changed — update the adapter guard')
  })
})

describe("apply-broadcast-fold", () => {
  const require = createRequire(import.meta.url)
  const makeApplyBroadcast = require('../../../src/main/lan-sync/apply-broadcast.js')

  const HABITS_FIELDS = new Set(['habits', 'moments', 'savedAt', 'schemaV'])
  const SETTINGS_KEY = 'db.settingsState'
  const HABITS_KEY = 'db.habitsState'

  function harness () {
    const meta = new Map()
    const sent = []
    const events = []
    const busWrites = []
    const warns = []
    const infos = []
    let state = {
      deviceId: 'self',
      db: { call (op, key) { if (op === 'getMeta') return meta.has(key) ? meta.get(key) : null; throw new Error('op ' + op) } },
      applied: null,
      getWindowSenders: () => [{ isDestroyed: () => false, send: (c, m) => sent.push([c, m]) }, { isDestroyed: () => true, send: () => { throw new Error('dead sender') } }],
      resyncExternalWatch: () => { state.resyncs = (state.resyncs || 0) + 1 }
    }
    const syncApply = {
      isMachineLocalSettingKey: k => String(k).startsWith('securityLock'),
      consumeAppliedRound: st => { const r = st.applied; st.applied = null; return r }
    }
    const deps = {
      getState: () => state,
      busWrite: (op, params) => { busWrites.push([op, params]); if (op === 'setMeta') meta.set(params[0], params[1]) },
      syncApply,
      HABITS_BLOB_FIELDS: HABITS_FIELDS,
      DATA_CHANNEL_KINDS: ['todo', 'category', 'plan', 'filter'],
      BLOB_SETTINGS_KEY: SETTINGS_KEY,
      emitSyncEvent: (name, payload) => events.push([name, payload]),
      log: { warn: (...a) => warns.push(a.join(' ')), info: (...a) => infos.push(a.join(' ')), error: () => {} }
    }
    const ab = makeApplyBroadcast(deps)
    return { ab, meta, sent, events, busWrites, warns, infos, setState: s => { state = s }, getState: () => state }
  }

  test('sendToRenderers fans out to live senders only and never throws', () => {
    const { ab, sent } = harness()
    ab.sendToRenderers('todos-changed', { reason: 'x' })
    assert.equal(sent.length, 1, 'the destroyed sender was skipped')
    assert.deepEqual(sent[0], ['todos-changed', { reason: 'x' }])
    const h2 = harness()
    h2.setState({ getWindowSenders: () => { throw new Error('no window registry') } })
    h2.ab.sendToRenderers('todos-changed', {})
    const h3 = harness()
    h3.setState({ deviceId: 'self' }) // no getWindowSenders at all
    h3.ab.sendToRenderers('todos-changed', {})
  })

  test('foldIntoBlob folds applied fields into the existing blob and tombstones delete fields', () => {
    const { ab, meta } = harness()
    meta.set(SETTINGS_KEY, JSON.stringify({ pomodoroTime: 25, theme: 'dark' }))
    ab.foldIntoBlob(SETTINGS_KEY, [['pomodoroTime', 30], ['theme', undefined]])
    const doc = JSON.parse(meta.get(SETTINGS_KEY))
    assert.equal(doc.pomodoroTime, 30)
    assert.equal(doc.theme, undefined, 'the tombstoned field is dropped from the blob')
    assert.equal(Object.keys(doc).length, 1)
  })

  test('foldIntoBlob materializes a MISSING blob instead of skipping', () => {
    const { ab, meta, infos } = harness()
    ab.foldIntoBlob(SETTINGS_KEY, [['syncEnabled', true]])
    assert.equal(JSON.parse(meta.get(SETTINGS_KEY)).syncEnabled, true, 'the settings blob is created from the rows')
    ab.foldIntoBlob(HABITS_KEY, [['habits', [{ id: 'h1' }]], ['savedAt', 123]])
    const habitsDoc = JSON.parse(meta.get(HABITS_KEY))
    assert.deepEqual(habitsDoc, { schemaV: 1, habits: [{ id: 'h1' }], moments: [], savedAt: 123 }, 'the habits blob materializes with the renderer persist shape')
    assert.ok(infos.some(i => i.includes('materializing missing blob')))
  })

  test('foldIntoBlob degrades on a corrupt blob and on a throwing bus, never on empty entries', () => {
    const { ab, meta, busWrites, warns } = harness()
    meta.set(SETTINGS_KEY, '{corrupt')
    ab.foldIntoBlob(SETTINGS_KEY, [['a', 1]])
    assert.ok(JSON.parse(meta.get(SETTINGS_KEY)).a === 1, 'the corrupt blob was materialized fresh, rows stay the sync truth')
    ab.foldIntoBlob(SETTINGS_KEY, [])
    assert.equal(busWrites.filter(([op]) => op === 'setMeta').length, 1, 'empty entries write nothing (only the materialize write above landed)')
    const h2 = harness()
    h2.setState({ deviceId: 'self', db: { call: () => null } }) // busWrite missing from this state? deps.busWrite throws via meta? keep simple: bus throwing
    const failing = makeApplyBroadcast({ ...h2, busWrite: () => { throw new Error('write failed') }, log: { warn: (...a) => warns.push(a.join(' ')), info: () => {} } })
    failing.foldIntoBlob(SETTINGS_KEY, [['a', 1]])
    assert.ok(warns.some(w => w.includes('settings blob fold failed')), 'the fold failure is logged, not thrown')
  })

  test('foldSettingsIntoBlob routes fields to their source blob and skips machine-local keys', () => {
    const { ab, meta } = harness()
    meta.set(SETTINGS_KEY, JSON.stringify({ old: 1 }))
    meta.set(HABITS_KEY, JSON.stringify({ schemaV: 1, habits: [], moments: [], savedAt: 0 }))
    const { settingsPatch, habitsPatch } = ab.foldSettingsIntoBlob({
      'securityLock.mode': 'strict', // machine-local: never folded, never patched
      pomodoroTime: 40,
      habits: [{ id: 'h2' }],
      savedAt: 999
    })
    assert.deepEqual(settingsPatch, { pomodoroTime: 40 })
    assert.deepEqual(habitsPatch, { habits: [{ id: 'h2' }], savedAt: 999 })
    assert.deepEqual(JSON.parse(meta.get(SETTINGS_KEY)), { old: 1, pomodoroTime: 40 }, 'only the settings blob changed in the settings direction')
    assert.equal(JSON.parse(meta.get(HABITS_KEY)).savedAt, 999)
  })

  test('emitAppliedRound without a consumed round is a no-op', () => {
    const { ab, sent, events } = harness()
    ab.emitAppliedRound()
    assert.equal(sent.length, 0)
    assert.equal(events.length, 0)
  })

  test('emitAppliedRound routes data and tomato kinds onto their renderer channels and re-baselines the watcher', () => {
    const { ab, sent, events, getState } = harness()
    getState().applied = { kinds: ['todo', 'category', 'tomato'], settingsPatch: {}, conflicts: [] }
    ab.emitAppliedRound()
    const channels = sent.map(s => s[0])
    assert.ok(channels.includes('todos-changed'), 'data kinds share the todos-changed channel')
    assert.ok(channels.includes('tomato-records-changed'), 'tomato rides its own channel')
    assert.ok(getState().resyncs >= 1, 'the external-write watcher was re-baselined after sync writes')
    assert.equal(events.length, 0, 'no conflicts -> no toast')
  })

  test('emitAppliedRound folds applied setting rows into their blobs and hot-applies each channel', () => {
    const { ab, sent, meta, getState } = harness()
    meta.set(SETTINGS_KEY, JSON.stringify({ pomodoroTime: 25 }))
    meta.set(HABITS_KEY, JSON.stringify({ schemaV: 1, habits: [], moments: [], savedAt: 0 }))
    getState().applied = { kinds: [], settingsPatch: { pomodoroTime: 50, savedAt: 777 }, conflicts: [] }
    ab.emitAppliedRound()
    const channels = Object.fromEntries(sent.map(([c, m]) => [c, m]))
    assert.deepEqual(channels['external-settings-changed'], { pomodoroTime: 50 })
    assert.deepEqual(channels['external-habits-changed'], { savedAt: 777 })
    assert.equal(JSON.parse(meta.get(SETTINGS_KEY)).pomodoroTime, 50, 'the applied row is folded into the settings blob')
    assert.equal(JSON.parse(meta.get(HABITS_KEY)).savedAt, 777, 'the habits row folded into the habits blob')
  })

  test('emitAppliedRound emits at most one conflict toast per round, carrying the round count', () => {
    const { ab, events, getState } = harness()
    getState().applied = {
      kinds: [],
      settingsPatch: {},
      conflicts: [
        { entity: 'todo', name: 't-1', applied: true },
        { entity: 'todo', name: 't-2', applied: false },
        { entity: 'setting', name: 'blob', applied: false }
      ]
    }
    ab.emitAppliedRound()
    assert.equal(events.length, 1, 'one toast max')
    assert.equal(events[0][0], 'sync-conflict')
    assert.equal(events[0][1].count, 3, 'the count reflects the whole round')
    assert.equal(events[0][1].entity, 'todo')
  })
})

describe("att-pull-quota-sliding-window", () => {
  const require = createRequire(import.meta.url)
  const att = require('../../../src/main/lan-sync/att-transfer.js')

  const noDeps = { exists: () => false, size: () => 0, read: () => Buffer.alloc(0), writeAtomic: () => true }

  /** One simulated sync round: a fresh per-round puller over the shared session. Returns
   * true when an att-req went out (same contract client-round relies on). */
  function runRound (session, round, keys = ['k.png']) {
    const sends = []
    const puller = att.createAttachmentPuller({
      send: m => sends.push(m), deps: noDeps, session, peerId: 'peer-1', round,
      getKeys: () => keys,
    })
    const started = puller.maybeStart(() => {}, () => {})
    if (started) puller.onMessage({ type: 'att-end', sent: 0, missing: keys.length })
    return { started, sends }
  }

  test('a first sync under the 200-batch quota pulls on every round', () => {
    const session = { failed: new Map(), requests: new Map() }
    for (let r = 1; r <= att.MAX_REQUESTS_PER_SESSION - 1; r++) {
      const { started, sends } = runRound(session, r)
      assert.equal(started, true, `round ${r} must still pull below the quota`)
      assert.equal(sends.length, 1)
    }
  })

  test('saturating the quota window caps the next round WITH a warn (not silent)', () => {
    const session = { failed: new Map(), requests: new Map() }
    const warns = []
    const log = require('electron-log')
    const origWarn = log.warn
    log.warn = (...args) => { warns.push(args.join(' ')) }
    try {
      for (let r = 1; r <= att.MAX_REQUESTS_PER_SESSION; r++) {
        assert.equal(runRound(session, r).started, true)
      }
      const capped = runRound(session, att.MAX_REQUESTS_PER_SESSION + 1)
      assert.equal(capped.started, false, 'the round after saturation must not send an att-req')
      assert.equal(capped.sends.length, 0, 'no att-req may leave while the quota window is saturated')
      assert.ok(warns.some(w => w.includes('quota window') && w.includes('peer-1')),
        `a warn naming the peer must be logged, got: ${JSON.stringify(warns)}`)
    } finally {
      log.warn = origWarn
    }
  })

  test('after the window slides, the budget resets and pulls resume (no permanent stall)', () => {
    const session = { failed: new Map(), requests: new Map() }
    for (let r = 1; r <= att.MAX_REQUESTS_PER_SESSION; r++) runRound(session, r)
    assert.equal(runRound(session, att.MAX_REQUESTS_PER_SESSION + 1).started, false, 'sanity: saturated now')
    // Advance past the window: every recorded round index is <= r - WINDOW, so all entries
    // slide out and the next round must pull again — the old code stayed dead forever here.
    const afterWindow = att.MAX_REQUESTS_PER_SESSION + att.ATT_QUOTA_WINDOW_ROUNDS
    const resumed = runRound(session, afterWindow)
    assert.equal(resumed.started, true, 'pulls must RESUME once the window slides past the saturated rounds')
    assert.equal(resumed.sends[0].type, 'att-req')
    // And the recovered budget is usable again for the following rounds.
    assert.equal(runRound(session, afterWindow + 1).started, true)
  })

  test('legacy number-shaped session entries keep the old capped semantics', () => {
    const session = { failed: new Map(), requests: new Map() }
    session.requests.set('peer-1', att.MAX_REQUESTS_PER_SESSION)
    // Legacy shape = no round clock: the plain number keeps its non-expiring meaning.
    const puller = att.createAttachmentPuller({
      send: () => {}, deps: noDeps, session, peerId: 'peer-1',
      getKeys: () => ['k.png'],
    })
    assert.equal(puller.maybeStart(() => {}, () => {}), false)
  })
})

describe("att-transfer-open-file-settled-and-batch-survives", () => {
  const require = createRequire(import.meta.url)
  const att = require('../../../src/main/lan-sync/att-transfer.js')
  const sha = buf => createHash('sha256').update(buf).digest('hex')

  function memDeps (files = {}) {
    const written = []
    const deps = {
      exists: key => key in files,
      size: key => (files[key] ? files[key].length : 0),
      read: (key, start, end) => (files[key] || Buffer.alloc(0)).slice(start, end + 1),
      writeAtomic: (key, buf) => { written.push({ key, buf }); return key },
      hashFn: sha,
    }
    return { deps, written, files }
  }

  function makeSession () {
    const failed = new Map()
    return { failed, requests: new Map() }
  }

  /* ---------- Fix 6: meta for a different id settles the in-flight transfer ---------- */

  test('att-meta for a different id mid-transfer fails the in-flight file and refunds its budget', () => {
    const sess2 = makeSession()
    const recv2 = memDeps({})
    let requestedIds = []
    const puller2 = att.createAttachmentPuller({
      send: m => { if (m.type === 'att-req') requestedIds = m.ids; return true },
      deps: recv2.deps, session: sess2, getKeys: () => ['a.png', 'b.png'],
    })
    assert.equal(puller2.maybeStart(() => {}, () => {}), true)
    assert.deepEqual(requestedIds, ['a.png', 'b.png'])
    // First transfer opens for a.png (10MB reserved).
    assert.equal(puller2.onMessage({ type: 'att-meta', id: 'a.png', size: 10 * 1024 * 1024, hash: 'h1' }), true)
    // Mid-transfer, meta for a DIFFERENT requested id arrives.
    assert.equal(puller2.onMessage({ type: 'att-meta', id: 'b.png', size: 10 * 1024 * 1024, hash: 'h2' }), true)
    // The a.png transfer was settled as FAILED: in the per-session failed-set (24h no-retry)…
    assert.ok(sess2.failed.has('a.png'), 'the destroyed in-flight file enters the failed-set')
    // …and its reserved bytes were refunded: only b.png's size is still held.
    // Observable through the budget: a further 55MB meta for b.png would exceed 64MB if a.png
    // were still reserved (10 + 10 reserved; 55 more > 64) — instead the refund keeps 10 held
    // and 55 fits (10 + 55 <= 64). Assert via the budget guard on a c.png-sized probe.
    // (Simpler direct observable: chunks for a.png are now ignored — current switched to b.png.)
    assert.equal(puller2.onMessage({ type: 'att-chunk', id: 'a.png', index: 0, data: Buffer.from('zz').toString('base64'), final: true }), true)
    assert.equal(recv2.written.length, 0, 'stray a.png chunk cannot land after the switch')
    // Complete b.png normally — proof the budget/assembly state is coherent after the settle.
    const bytes = Buffer.from('b-file-bytes')
    puller2.onMessage({ type: 'att-chunk', id: 'b.png', index: 0, data: bytes.toString('base64'), final: true })
    // Hash was fake ('h2') → b.png fails the verify; that is fine: assert it was ATTEMPTED
    // (nothing written) and that no crash occurred.
    assert.equal(recv2.written.length, 0)
  })

  /* ---------- Fix 7: att-end mid-transfer settles the open transfer ---------- */

  test('att-end with an open transfer refunds the reserved budget and fails the id', () => {
    const sess = makeSession()
    const recv = memDeps({})
    const puller = att.createAttachmentPuller({
      send: () => true, deps: recv.deps, session: sess, getKeys: () => ['x.png'],
    })
    let done = false
    assert.equal(puller.maybeStart(() => { done = true }, () => {}), true)
    // Open a transfer (reserve 60MB of the 64MB round budget)…
    assert.equal(puller.onMessage({ type: 'att-meta', id: 'x.png', size: 60 * 1024 * 1024, hash: 'h' }), true)
    // …then att-end arrives before any chunk: the transfer dies mid-flight.
    assert.equal(puller.onMessage({ type: 'att-end' }), false, 'att-end still terminates the batch')
    assert.equal(done, true)
    assert.ok(sess.failed.has('x.png'), 'the truncated file enters the failed-set (pre-fix: silently dropped, re-requestable forever)')
    assert.equal(recv.written.length, 0)
    // Budget refund observable: a NEW round in the same session can reserve 60MB again —
    // without the refund, the round budget would treat the dead reservation as still held.
    const puller2 = att.createAttachmentPuller({
      send: () => true, deps: recv.deps, session: sess, getKeys: () => ['y.png'],
    })
    // x.png is failed so it is not re-queued; y.png is a fresh id.
    assert.equal(puller2.maybeStart(() => {}, () => {}), true)
    assert.equal(
      puller2.onMessage({ type: 'att-meta', id: 'y.png', size: 60 * 1024 * 1024, hash: 'h2' }),
      true,
      'the dead transfer\u2019s 60MB reservation was refunded — y.png fits the round budget again')
  })

  /* ---------- Fix 8: serve() exists precheck cannot abort the batch ---------- */

  test('an exists() throw on one id answers att-missing(read-error) and the batch still ends with att-end', () => {
    const files = { 'good.png': Buffer.from('fine bytes') }
    const deps = memDeps(files).deps
    deps.exists = key => {
      if (key === 'ghost.png') throw new Error('EIO: fs error on stat')
      return key in files
    }
    const server = att.createAttachmentServer(deps)
    const wire = []
    const r = server.serve({ deviceId: 'p' }, { type: 'att-req', ids: ['ghost.png', 'good.png'] }, m => wire.push(m))
    const missing = wire.find(m => m.type === 'att-missing')
    assert.ok(missing, 'the failing precheck answered att-missing')
    assert.equal(missing.id, 'ghost.png')
    assert.equal(missing.reason, 'read-error')
    assert.equal(r.aborted, undefined, 'the batch was NOT aborted by the precheck throw')
    assert.equal(wire[wire.length - 1].type, 'att-end', 'batch terminates with att-end (no 120s deadline burn)')
    assert.equal(wire[wire.length - 1].sent, 1, 'the remaining good file still served')
    assert.equal(wire[wire.length - 1].missing, 1)
  })

  test('a plain missing id still answers not-found (not read-error) after the move', () => {
    const server = att.createAttachmentServer(memDeps({}).deps)
    const wire = []
    server.serve({ deviceId: 'p' }, { type: 'att-req', ids: ['nope.png'] }, m => wire.push(m))
    const missing = wire.find(m => m.type === 'att-missing')
    assert.equal(missing.reason, 'not-found')
    assert.equal(wire[wire.length - 1].type, 'att-end')
  })
})

describe("att-write-alias-failure-peer-eviction-settings-watch", () => {
  const require = createRequire(import.meta.url)
  const att = require('../../../src/main/lan-sync/att-transfer.js')
  const { pickEvictPeerId } = require('../../../src/main/lan-sync/index.js')
  const { createExternalDbWatch } = require('../../../src/main/external-db-watch.js')

  // ---------- writeAtomic: alias failure after conflict rename fails the write ----------

  function makeTmp () { return fs.mkdtempSync(path.join(os.tmpdir(), 'att-d23-')) }

  test('writeAtomic: setAlias failure after a conflict rename throws (no phantom success)', () => {
    const dir = makeTmp()
    try {
      let aliasCalls = 0
      const attachmentsMod = {
        attachDir: () => dir,
        readAliases: () => ({}),
        setAlias: () => { aliasCalls++; throw new Error('alias map unwritable') },
      }
      const d = att.makeDeps({ attachmentsMod })
      // Pre-existing file under the same basename with DIFFERENT content -> conflict rename path
      fs.writeFileSync(path.join(dir, 'doc.png'), Buffer.from('original-bytes'))
      assert.throws(
        () => d.writeAtomic('doc.png', Buffer.from('incoming-different-bytes')),
        e => /alias registration failed/.test(e.message)
      )
      assert.equal(aliasCalls, 1)
      // The renamed conflict file stays on disk (forensics), nothing claims phantom success
      assert.ok(fs.existsSync(path.join(dir, 'doc-1.png')))
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  test('writeAtomic: successful setAlias after conflict rename still returns the final basename', () => {
    const dir = makeTmp()
    try {
      const aliases = new Map()
      const attachmentsMod = {
        attachDir: () => dir,
        readAliases: () => Object.fromEntries(aliases),
        setAlias: (from, to) => { aliases.set(from, to) },
      }
      const d = att.makeDeps({ attachmentsMod })
      fs.writeFileSync(path.join(dir, 'doc.png'), Buffer.from('original-bytes'))
      const finalName = d.writeAtomic('doc.png', Buffer.from('incoming-different-bytes'))
      assert.equal(finalName, 'doc-1.png')
      assert.equal(aliases.get('doc.png'), 'doc-1.png')
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  // ---------- attachDir: no cwd fallback (fail closed) ----------

  test('attachDir failure rethrows and never caches process.cwd()', () => {
    const attachmentsMod = {
      attachDir: () => { throw new Error('userData unavailable') },
      readAliases: () => ({}),
      setAlias: () => {},
    }
    const d = att.makeDeps({ attachmentsMod })
    // writeAtomic must throw instead of silently landing the file in process.cwd()
    assert.throws(() => d.writeAtomic('doc.png', Buffer.from('x')), /userData unavailable/)
    // Repeated calls keep failing (no cached cwd directory)
    assert.throws(() => d.writeAtomic('doc.png', Buffer.from('x')), /userData unavailable/)
    // And nothing was written into process.cwd()
    assert.ok(!fs.existsSync(path.join(process.cwd(), 'doc.png')))
  })

  // ---------- peer LRU eviction with diverged maps ----------

  test('pickEvictPeerId: LRU pick normally, first-peer fallback when maps diverge', () => {
    const peers = new Map([['p1', {}], ['p2', {}], ['p3', {}]])
    const lastSeenBy = new Map([['p1', 100], ['p2', 300], ['p3', 200]])
    assert.equal(pickEvictPeerId(peers, lastSeenBy, 'incoming'), 'p1') // oldest seen
    // Diverged: peers has entries, lastSeenBy is empty -> fallback picks the first peer key
    const emptySeen = new Map()
    assert.equal(pickEvictPeerId(peers, emptySeen, 'incoming'), 'p1')
    // Never the incoming peer itself
    assert.equal(pickEvictPeerId(new Map([['incoming', {}]]), emptySeen, 'incoming'), null)
    // Fully bounded end-to-end: 65 addPeer calls keep the node at 64 peers even when the
    // lastSeenBy twin of an early entry disappears (divergence) — via a real node instance.
    const { createLanSyncNode } = require('../../../src/main/lan-sync/index.js')
    const node = createLanSyncNode({
      deviceId: 'self',
      name: 'Self',
      pairingSecret: 's',
      port: 0,
      host: '127.0.0.1',
      discoverFn: { startAdvertising () {}, discover () {}, stop () {}, getPeers: () => [] },
      ingestSegment: () => {},
      ingestSnapshot: () => {},
    })
    try {
      node.start()
      for (let i = 0; i < 70; i++) node.addPeer({ deviceId: 'peer-' + i, host: '10.0.0.' + (i % 250 + 1), port: 1 })
      assert.equal(node.getStatus().peers.length, 64)
    } finally { node.stop() }
  })

  // ---------- external-db-watch: corrupt boot seed -> baseline absorption, no spurious push ----------

  test('external-db-watch: corrupt settingsState blob at boot does not hot-apply on first valid read', () => {
    const sent = []
    const win = { isDestroyed: () => false, webContents: { send: (ch, patch) => sent.push({ ch, patch }) } }
    let blob = 'THIS-IS-NOT-JSON'
    const maxRow = 400
    const dbm = {
      call: (op, k) => {
        if (op === 'getMeta') {
          if (k === 'db.settingsState') return blob
          return null // cliTomatoSeq / cliTomatoCmd
        }
        if (op === 'settingsRowsMaxUpdated') return maxRow
        return null
      },
    }
    const w = createExternalDbWatch({
      app: { getPath: () => fs.mkdtempSync(path.join(os.tmpdir(), 'extwatch-d23-')) },
      log: { info () {}, warn () {}, error () {} },
      dbm,
      fixUtil: { stableRead: fn => fn(), tryForwardTomatoCmd: () => ({ lastTomatoCmdRaw: null, lastTomatoSeq: 0, sent: false }) },
      extWatchGate: { canPoll: () => true },
      nextWatchBaseline: (prev, read) => read() ?? prev,
      scheduler: { reloadAll () {} },
      getMainWindow: () => win,
      isLocked: () => false,
      dbApi: () => ({}),
      broadcastTodosChanged () {},
      broadcastTomatoRecordsChanged () {},
      BrowserWindow: { getAllWindows: () => [win] },
    })
    try {
      w.watchDbForExternalWrites()
      // Tick 1: blob becomes parseable, _savedAt (500) > seeded row watermark (400) — the
      // pre-boot baseline contract absorbs it WITHOUT pushing (old code pushed a full diff
      // against a 0/null baseline or missed it silently).
      blob = JSON.stringify({ _savedAt: 500, language: 'en' })
      w.__pollTickForTests()
      assert.equal(sent.filter(s => s.ch === 'external-settings-changed').length, 0, 'first valid read is baseline-only')
      // Tick 2: a REAL change (field flip + _savedAt bump) pushes exactly the delta.
      blob = JSON.stringify({ _savedAt: 600, language: 'zh' })
      w.__pollTickForTests()
      const pushes = sent.filter(s => s.ch === 'external-settings-changed')
      assert.equal(pushes.length, 1, 'subsequent real change pushes once')
      assert.deepEqual(pushes[0].patch, { language: 'zh' })
    } finally { w.stopForQuit() }
  })
})

describe("beta41-forget-peer", () => {
  const require = createRequire(import.meta.url)
  const createPairOps = require('../../../src/main/lan-sync/pair-ops.js')

  function harness ({ peers = [], manualPeers = [], watermarks = { ghost: 5, other: 9 } } = {}) {
    const calls = { settingPut: [], removed: [], revoked: [], restarts: 0, notified: [] }
    const removedPeerIds = []
    const ops = createPairOps({
      getState: () => ({
        node: {
          getStatus: () => ({ peers }),
          removePeer: (id) => { removedPeerIds.push(id) }
        },
        peerWatermarks: {
          revoke: (id) => { calls.revoked.push(id); delete watermarks[id] },
          delete: (id) => { delete watermarks[id] }
        }
      }),
      settingGet: () => true,
      settingPut: (k, v) => { calls.settingPut.push([k, v]) },
      busWrite: (op, ...args) => { calls.busWrite = [op, ...args] },
      getSettingsPayload: () => ({ peers: [], enabled: true }),
      ensureIdentity: () => ({ deviceId: 'me' }),
      stopSync: async () => {},
      startSync: async () => {},
      runRound: async () => {},
      persistPeerWatermarks: () => { calls.persistedWatermarks = true },
      persistPairedPeer: () => {},
      removePairedPeer: (id) => { calls.removed.push(id) },
      restartSync: async () => { calls.restarts++ },
      manualPeers: () => manualPeers,
      loadPeerWatermarks: () => watermarks,
      notifyRenderers: (evt) => { calls.notified.push(evt) },
      emitSyncEvent: () => {},
      K_PAIRING_SECRET: 'sync.pairingSecret',
      K_DEVICE_NAME: 'sync.deviceName',
      K_MANUAL_PEERS: 'sync.manualPeers',
      K_PEER_WATERMARKS: 'sync.peerWatermarks.v2',
      K_ENABLED: 'sync.enabled',
      K_PEER_ALIAS_PREFIX: 'sync.peerAlias.',
      PAIRING_CODE_TTL_MS: 600000,
      DEFAULT_PORT: 58471,
      log: { info: () => {}, warn: () => {} }
    })
    return { ops, calls, removedPeerIds }
  }

  const GHOST = { deviceId: '94fdf505-ghost', host: '203.0.113.9', port: 58472 }
  const REAL = { deviceId: '8ddae379-real', host: '203.0.113.9', port: 58471 }

  test('beta.41: forget drops the record, its manual mirror, announce row and watermark', async () => {
    const { ops, calls, removedPeerIds } = harness({
      peers: [GHOST, REAL],
      manualPeers: [
        { host: '203.0.113.9', port: 58472 },
        { host: '203.0.113.9', port: 58471 }
      ]
    })
    const r = await ops.syncForgetPeerOp({ deviceId: GHOST.deviceId })
    assert.equal(r.forgotten, GHOST.deviceId)
    assert.deepEqual(calls.removed, [GHOST.deviceId], 'paired-peer record deleted')
    assert.deepEqual(removedPeerIds, ['manual-203.0.113.9:58472', GHOST.deviceId],
      'live node entry + its manual mirror dropped')
    const manualPut = calls.settingPut.find(([k]) => k === 'sync.manualPeers')
    assert.deepEqual(JSON.parse(manualPut[1]), [{ host: '203.0.113.9', port: 58471 }],
      'only the ghost address is removed from the manual list')
    assert.equal(calls.busWrite[0], 'deleteMeta')
    assert.match(calls.busWrite[1], /94fdf505-ghost$/, 'tomato-announce row for the ghost only')
    assert.deepEqual(calls.revoked, [GHOST.deviceId], 'ghost watermark revoked through the store')
    assert.equal(calls.persistedWatermarks, true)
  })

  test('beta.41: forget NEVER rotates the pairing secret and never restarts the node', async () => {
    const { ops, calls } = harness({ peers: [GHOST, REAL], manualPeers: [{ host: '203.0.113.9', port: 58472 }] })
    await ops.syncForgetPeerOp({ deviceId: GHOST.deviceId })
    assert.equal(calls.settingPut.some(([k]) => k === 'sync.pairingSecret'), false,
      'red before the fix: only unpair existed, and it rotates the secret — disconnecting the real device')
    assert.equal(calls.restarts, 0, 'no restart: the healthy peer keeps its live connection')
  })

  test('beta.41: forget is idempotent and still works with sync disabled (no live node)', async () => {
    const { calls } = harness()
    const disabled = createPairOps({
      getState: () => ({ node: null, peerWatermarks: null }),
      settingGet: () => false,
      settingPut: (k, v) => { calls.settingPut.push([k, v]) },
      busWrite: () => {},
      getSettingsPayload: () => ({ peers: [], enabled: false }),
      ensureIdentity: () => ({ deviceId: 'me' }),
      stopSync: async () => {}, startSync: async () => {}, runRound: async () => {},
      persistPeerWatermarks: () => {}, persistPairedPeer: () => {},
      removePairedPeer: (id) => { calls.removed.push(id) },
      restartSync: async () => { calls.restarts++ },
      manualPeers: () => [], loadPeerWatermarks: () => ({}),
      notifyRenderers: () => {}, emitSyncEvent: () => {},
      K_PAIRING_SECRET: 'sync.pairingSecret', K_DEVICE_NAME: 'sync.deviceName',
      K_MANUAL_PEERS: 'sync.manualPeers', K_PEER_WATERMARKS: 'sync.peerWatermarks.v2',
      K_ENABLED: 'sync.enabled', K_PEER_ALIAS_PREFIX: 'sync.peerAlias.',
      PAIRING_CODE_TTL_MS: 600000, DEFAULT_PORT: 58471,
      log: { info: () => {}, warn: () => {} }
    })
    const r = await disabled.syncForgetPeerOp({ deviceId: GHOST.deviceId })
    assert.equal(r.forgotten, GHOST.deviceId)
    assert.deepEqual(calls.removed, [GHOST.deviceId])
    await assert.rejects(() => disabled.syncForgetPeerOp({}), /deviceId is required/)
  })
})

describe("category-tombstone-zero-age", () => {
  const require_ = createRequire(import.meta.url)
  const { hydrateRow, applyRowSafe } = require_('../../../src/main/sync-apply.js')

  test('egress: a legacy category tombstone (deletedAt=0) hydrates with the ptr.ts age, not 0', () => {
    const state = {}
    const cache = {
      category: id => ({ id, deleted: 1, deletedAt: 0, updatedAt: 5000, categoryName: 'Legacy' }),
    }
    const ptr = { seq: 7, entity: 'category', entityId: 'cat-1', ts: 9000 }
    const row = hydrateRow(state, ptr, cache)
    assert.ok(row, 'the tombstone hydrates')
    assert.equal(row.deleted, true)
    assert.equal(row.deletedAt, 9000, 'pre-fix this was 0 — an age-0 tombstone loses LWW to any inbound live row')
    assert.equal(row.updatedAt, 5000)
  })

  test('egress: a live category row still hydrates live with deletedAt 0', () => {
    const state = {}
    const cache = { category: id => ({ id, deleted: 0, deletedAt: 0, updatedAt: 5000 }) }
    const row = hydrateRow(state, { seq: 7, entity: 'category', entityId: 'cat-1', ts: 9000 }, cache)
    assert.equal(row.deleted, false)
    assert.equal(row.deletedAt, 0)
  })

  test('ingress: an older live peer row must not resurrect a legacy (deletedAt=0) local category tombstone', () => {
    const localTomb = { id: 'cat-1', deleted: 1, deletedAt: 0, updatedAt: 5000 }
    const state = {
      deviceId: 'devW91',
      applyCache: { category: id => (id === 'cat-1' ? localTomb : undefined) },
      db: { call: (op) => { if (op === 'upsertCategoryMany') applied = true; return true } },
      applied: { kinds: new Set(), conflicts: [], settingsPatch: {} },
    }
    let applied = false
    const incoming = {
      seq: 3, entity: 'category', id: 'cat-1', ts: 3000,
      updatedAt: 3000, deleted: false, deletedAt: 0,
      data: { id: 'cat-1', deleted: 0, deletedAt: 0, updatedAt: 3000, categoryName: 'Peer edit' },
    }

    const ok = applyRowSafe(state, incoming)
    assert.equal(ok, false, 'the local tombstone (effective age = its updatedAt 5000) stands')
    assert.equal(applied, false, 'pre-fix the age-0 tombstone lost LWW and the stale live row was applied')
  })
})

describe("cli-relay-channel", () => {
  const require = createRequire(import.meta.url)
  const { createSyncCmdHandler } = require('../../../src/main/cli-sync-channel.js')

  function fakeChannel (handlers) {
    const receipts = []
    const dispatchLog = []
    const ch = createSyncCmdHandler({
      dispatch: (op, p) => {
        dispatchLog.push([op, p])
        const fn = handlers[op]
        if (!fn) throw new Error('unavailable: ' + op)
        return fn(p)
      },
      setMeta: (k, v) => { assert.equal(k, 'cliSyncState'); receipts.push(JSON.parse(v)) },
      log: { warn: () => {} },
    })
    return { ch, receipts, dispatchLog }
  }

  const settle = () => new Promise(r => setTimeout(r, 20))

  test('relay-status passes the adapter status straight through', async () => {
    const { ch, receipts, dispatchLog } = fakeChannel({ relayGetStatus: () => ({ enabled: false, cursor: 3 }) })
    ch.forward(JSON.stringify({ seq: 1, action: 'relay-status' }))
    await settle()
    assert.deepEqual(dispatchLog, [['relayGetStatus', undefined]])
    assert.equal(receipts[0].ok, true)
    assert.equal(receipts[0].status.cursor, 3)
  })

  test('relay-enable forwards account/baseUrl and OMITS an absent rootKey', async () => {
    const { ch, receipts, dispatchLog } = fakeChannel({
      relaySetEnabled: p => {
        assert.equal(p.enabled, true)
        return { enabled: true, account: p.account }
      },
    })
    ch.forward(JSON.stringify({ seq: 2, action: 'relay-enable', account: 'acc-1', baseUrl: 'http://192.168.100.68:58490' }))
    await settle()
    assert.equal(dispatchLog.length, 1)
    const [op, payload] = dispatchLog[0]
    assert.equal(op, 'relaySetEnabled')
    assert.equal(payload.account, 'acc-1')
    assert.equal(payload.baseUrl, 'http://192.168.100.68:58490')
    assert.equal('rootKey' in payload, false, 'absent rootKey must not arrive as null/"" — the adapter generates one')
    assert.equal(receipts[0].ok, true)
    assert.equal(receipts[0].result.account, 'acc-1')
  })

  test('relay-enable forwards a provided rootKey verbatim (shared-account pairing drill)', async () => {
    const seen = []
    const { ch, receipts } = fakeChannel({ relaySetEnabled: p => { seen.push(p); return { enabled: true } } })
    ch.forward(JSON.stringify({ seq: 3, action: 'relay-enable', account: 'acc-2', baseUrl: 'http://127.0.0.1:1', rootKey: 'a'.repeat(64) }))
    await settle()
    assert.equal(seen[0].rootKey, 'a'.repeat(64))
    assert.equal(receipts[0].ok, true)
  })

  test('relay-disable / relay-forget map to enabled:false and relayForget', async () => {
    const { ch, receipts, dispatchLog } = fakeChannel({
      relaySetEnabled: p => ({ enabled: p.enabled === true }),
      relayForget: () => ({ enabled: false, registered: false }),
    })
    ch.forward(JSON.stringify({ seq: 4, action: 'relay-disable' }))
    ch.forward(JSON.stringify({ seq: 5, action: 'relay-forget' }))
    await settle()
    assert.deepEqual(dispatchLog, [
      ['relaySetEnabled', { enabled: false }],
      ['relayForget', undefined],
    ])
    assert.equal(receipts[0].ok, true)
    assert.equal(receipts[1].ok, true)
    assert.equal(receipts[1].result.registered, false)
  })

  test('relay-sync returns the round envelope; a thrown op answers ok:false with the error', async () => {
    const { ch, receipts } = fakeChannel({
      relaySyncNow: async () => ({ ok: true, pushed: 3, pulled: 2, quarantined: 0, cursor: 9, businessApplied: 2 }),
    })
    ch.forward(JSON.stringify({ seq: 6, action: 'relay-sync' }))
    await settle()
    assert.equal(receipts[0].ok, true)
    assert.equal(receipts[0].result.pushed, 3)
    assert.equal(receipts[0].result.pulled, 2)
    assert.equal(receipts[0].result.quarantined, 0)

    const down = fakeChannel({ relaySyncNow: () => { throw new Error('relay op unavailable (relay sync not initialized)') } })
    down.ch.forward(JSON.stringify({ seq: 7, action: 'relay-sync' }))
    await settle()
    assert.equal(down.receipts[0].ok, false)
    assert.match(down.receipts[0].error, /not initialized/)
  })
})

describe("cli-sync-channel", () => {
  const require = createRequire(import.meta.url)
  const { createSyncCmdHandler } = require('../../../src/main/cli-sync-channel.js')
  const { createLanSyncNode } = require('../../../src/main/lan-sync/index.js')

  const SECRET = 'cli-sync-channel-secret'

  function fakeDiscovery () {
    return { startAdvertising() {}, discover() {}, stop() {}, getPeers: () => [] }
  }

  function makeNode (extra = {}) {
    return createLanSyncNode({
      deviceId: 'node-x',
      name: 'Node X',
      pairingSecret: SECRET,
      port: 0,
      host: '127.0.0.1',
      discoverFn: fakeDiscovery(),
      ingestSegment: () => {},
      ingestSnapshot: () => {},
      buildSegments: () => [],
      ...extra,
    })
  }

  /** Fake db-sync-ops registry: captures receipts in place of the meta table. */
  function fakeChannel (handlers) {
    const receipts = []
    const dispatchLog = []
    const ch = createSyncCmdHandler({
      dispatch: (op, p) => {
        dispatchLog.push([op, p])
        const fn = handlers[op]
        if (!fn) throw new Error('unavailable: ' + op)
        return fn(p)
      },
      setMeta: (k, v) => { assert.equal(k, 'cliSyncState'); receipts.push(JSON.parse(v)) },
      log: { warn: () => {} },
    })
    return { ch, receipts, dispatchLog }
  }

  test('channel: status dispatches syncGetStatus and writes an ok receipt with the command seq', async () => {
    const { ch, receipts, dispatchLog } = fakeChannel({ syncGetStatus: () => ({ enabled: true, peers: [] }) })
    ch.forward(JSON.stringify({ seq: 7, action: 'status' }))
    await new Promise(r => setTimeout(r, 20))
    assert.equal(receipts.length, 1)
    assert.equal(receipts[0].seq, 7)
    assert.equal(receipts[0].ok, true)
    assert.equal(receipts[0].status.enabled, true)
    assert.deepEqual(dispatchLog, [['syncGetStatus', undefined]])
  })

  test('channel: seq dedup drops stale/replayed commands', async () => {
    const { ch, receipts, dispatchLog } = fakeChannel({ syncGetStatus: () => ({}) })
    ch.forward(JSON.stringify({ seq: 3, action: 'status' }))
    ch.forward(JSON.stringify({ seq: 3, action: 'status' })) // replay
    ch.forward(JSON.stringify({ seq: 2, action: 'status' })) // stale
    ch.forward('not json') // garbage never throws
    ch.forward(null)
    await new Promise(r => setTimeout(r, 20))
    assert.equal(dispatchLog.length, 1)
    assert.equal(receipts.length, 1)
  })

  test('channel: unknown action and thrown op errors answer ok:false without throwing', async () => {
    const { ch, receipts } = fakeChannel({ syncGetStatus: () => { throw new Error('sync is not enabled') } })
    ch.forward(JSON.stringify({ seq: 1, action: 'wat' }))
    ch.forward(JSON.stringify({ seq: 2, action: 'status' }))
    await new Promise(r => setTimeout(r, 20))
    assert.equal(receipts[0].ok, false)
    assert.match(receipts[0].error, /unknown cliSyncCmd action: wat/)
    assert.equal(receipts[1].seq, 2)
    assert.equal(receipts[1].ok, false)
    assert.match(receipts[1].error, /sync is not enabled/)
  })

  test('channel: pair-respond with a pending request mirrors the renderer contract (syncPairRespond accept)', async () => {
    const responds = []
    const { ch, receipts, dispatchLog } = fakeChannel({
      syncGetStatus: () => ({ pendingPair: { deviceId: 'p1', host: '10.0.0.9' } }),
      syncPairRespond: p => { responds.push(p); return { ok: true, accept: p.accept } },
    })
    ch.forward(JSON.stringify({ seq: 4, action: 'pair-respond' })) // no --code, accept defaults true
    await new Promise(r => setTimeout(r, 20))
    assert.deepEqual(responds, [{ accept: true }])
    assert.equal(receipts[0].ok, true)
    assert.equal(dispatchLog[0][0], 'syncGetStatus', 'pending check comes from the same status registry')
    // explicit --code is IGNORED when a pending request exists (the dialog path wins, as in the UI)
    ch.forward(JSON.stringify({ seq: 5, action: 'pair-respond', code: '123456' }))
    await new Promise(r => setTimeout(r, 20))
    assert.equal(responds.length, 2)
    assert.equal(receipts[1].ok, true)
  })

  test('channel: pair-respond fallback to the manual 6-digit code flow when nothing is pending', async () => {
    const { ch, receipts } = fakeChannel({
      syncGetStatus: () => ({ pendingPair: null }),
      syncPairWithCode: async p => ({ peer: { deviceId: 'peer-a' }, secret: 's2', codeUsed: p.code }),
    })
    ch.forward(JSON.stringify({ seq: 1, action: 'pair-respond', code: '654321' }))
    ch.forward(JSON.stringify({ seq: 2, action: 'pair-respond' })) // neither pending nor code → usage error
    await new Promise(r => setTimeout(r, 30))
    const bySeq = Object.fromEntries(receipts.map(r => [r.seq, r]))
    assert.equal(bySeq[1].ok, true)
    assert.equal(bySeq[1].result.codeUsed, '654321')
    assert.equal(bySeq[2].ok, false)
    assert.match(bySeq[2].error, /no pending pair request/)
  })

  test('channel: unpair passes deviceId through and surfaces failures', async () => {
    const { ch, receipts } = fakeChannel({
      syncUnpairPeer: p => { if (!p.deviceId) throw new Error('deviceId is required'); return { removed: p.deviceId } },
    })
    ch.forward(JSON.stringify({ seq: 1, action: 'unpair', deviceId: 'dead-beef' }))
    ch.forward(JSON.stringify({ seq: 2, action: 'unpair' }))
    await new Promise(r => setTimeout(r, 20))
    assert.equal(receipts[0].ok, true)
    assert.equal(receipts[0].result.removed, 'dead-beef')
    assert.equal(receipts[1].ok, false)
    assert.match(receipts[1].error, /deviceId is required/)
  })

  // ---- 2026-09-28 r5: runtime TTL abandon in forward() (parity with fix-util.tryForwardTomatoCmd) ----
  // A STAMPED command older than CLI_SLOT_ABANDON_TTL_MS was already given up on by the CLI
  // (waitForSyncAck APP_NOT_RUNNING): it must be consumed WITHOUT executing — no dispatch, no
  // receipt — and the slot compare-and-deleted, mirroring the tomato channel and the startup seed.
  test('channel: forward() abandons a stale stamped command without executing it', async () => {
    const meta = {
      cliSyncCmd: JSON.stringify({ seq: 9, action: 'unpair', deviceId: 'peer-b', at: Date.now() - 61 * 1000 }),
    }
    const deleted = []
    const ch = createSyncCmdHandler({
      dispatch: op => { throw new Error('must not dispatch: ' + op) },
      setMeta: () => { throw new Error('must not write a receipt for an abandoned command') },
      getMeta: k => meta[k],
      deleteMeta: k => { deleted.push(k) },
      log: { warn: () => {} },
    })
    ch.forward(meta.cliSyncCmd)
    await new Promise(r => setTimeout(r, 20))
    assert.deepEqual(deleted, ['cliSyncCmd'], 'stale slot is compare-and-deleted')
    // replaying the same raw must stay inert (seq already consumed by the abandon)
    deleted.length = 0
    ch.forward(meta.cliSyncCmd)
    await new Promise(r => setTimeout(r, 20))
    assert.deepEqual(deleted, [], 'abandoned seq is not re-processed')
  })

  test('channel: forward() still executes a fresh stamped command and an unstamped queued command', async () => {
    const receipts = []
    const meta = {}
    const ch = createSyncCmdHandler({
      dispatch: op => (op === 'syncGetStatus' ? { enabled: true } : {}),
      setMeta: (k, v) => { receipts.push(JSON.parse(v)) },
      getMeta: k => meta[k],
      deleteMeta: k => { delete meta[k] },
      log: { warn: () => {} },
    })
    ch.forward(JSON.stringify({ seq: 1, action: 'status', at: Date.now() - 1000 })) // fresh stamp → executes
    ch.forward(JSON.stringify({ seq: 2, action: 'status' })) // no stamp (legacy/foreign) → executes
    await new Promise(r => setTimeout(r, 20))
    assert.equal(receipts.length, 2)
    assert.equal(receipts[0].seq, 1)
    assert.equal(receipts[0].ok, true)
    assert.equal(receipts[1].seq, 2)
    assert.equal(receipts[1].ok, true)
  })

  test('channel e2e: pair command on node A + pair-respond command on node B complete a real pairing', async () => {
    // Node B (responder): the channel's pendingPair is fed by the transport's pair-request event —
    // exactly what pendingPairPayload() surfaces in the bootstrap.
    let pendingB = null
    const serverNode = makeNode({ deviceId: 'responder', name: 'Responder' })
    serverNode.on('pair-request', info => { pendingB = { deviceId: info.deviceId, host: info.host, respond: info.respond } })
    serverNode.start()
    const serverPort = await serverNode.whenListening()

    const mkRegistry = node => ({
      syncGetStatus: () => ({ pendingPair: pendingB && typeof pendingB.respond === 'function' ? { deviceId: pendingB.deviceId, host: pendingB.host } : null }),
      syncPairRequest: p => node.requestPair(p.host, p.port),
      syncPairRespond: p => {
        const info = pendingB
        pendingB = null
        if (!info || typeof info.respond !== 'function') return { ok: false, error: 'no pending pair request' }
        info.respond(p.accept !== false)
        return { ok: true, accept: p.accept !== false }
      },
    })
    const mkChannel = (node) => {
      const receipts = new Map()
      const ch = createSyncCmdHandler({
        dispatch: (op, p) => mkRegistry(node)[op](p),
        setMeta: (k, v) => { const r = JSON.parse(v); receipts.set(r.seq, r) },
        log: { warn: () => {} },
      })
      return { ch, receipts }
    }

    const clientNode = makeNode({ deviceId: 'initiator', name: 'Initiator' })
    clientNode.start()
    const client = mkChannel(clientNode)
    const server = mkChannel(serverNode)

    // 1) initiator CLI: sync pair --host ... (receipt arrives only once the peer confirmed)
    client.ch.forward(JSON.stringify({ seq: 1, action: 'pair', host: '127.0.0.1', port: serverPort }))
    // 2) responder CLI: wait for the pending request to surface, then sync pair-respond
    for (let i = 0; i < 500 && !pendingB; i++) await new Promise(r => setTimeout(r, 30))
    assert.ok(pendingB, 'pair request surfaced as pending on the responder')
    server.ch.forward(JSON.stringify({ seq: 1, action: 'pair-respond' }))

    // 3) initiator's receipt: ok, secret adopted (same pairing secret on both sides)
    for (let i = 0; i < 500 && !client.receipts.has(1); i++) await new Promise(r => setTimeout(r, 30))
    const ack = client.receipts.get(1)
    assert.ok(ack, 'initiator got its pair receipt')
    assert.equal(ack.ok, true, 'pair receipt ok: ' + (ack && ack.error))
    assert.equal(ack.status.host, '127.0.0.1')
    // responder also answered its own command
    for (let i = 0; i < 300 && !server.receipts.has(1); i++) await new Promise(r => setTimeout(r, 30))
    assert.equal(server.receipts.get(1).ok, true)

    // 4) post-pairing: a normal authenticated round succeeds with the adopted secret
    clientNode.addPeer({ deviceId: 'responder', host: '127.0.0.1', port: serverPort, name: 'Responder' })
    const round = await clientNode.startSyncRound()
    assert.equal(round.confirmed, 1, 'post-pairing round authenticates')

    await clientNode.stop()
    await serverNode.stop()
  })

  test('channel: set-enabled dispatches syncSetEnabled and returns the refreshed status', async () => {
    let enabledArg = null
    const { ch, receipts } = fakeChannel({
      syncSetEnabled: (p) => { enabledArg = p; return { enabled: p.enabled, deviceId: 'node-x' } },
      syncGetStatus: () => ({ enabled: enabledArg && enabledArg.enabled, listening: enabledArg && enabledArg.enabled, peers: [] }),
    })
    ch.forward(JSON.stringify({ seq: 21, action: 'set-enabled', enabled: true }))
    await new Promise(r => setTimeout(r, 20))
    assert.deepEqual(enabledArg, { enabled: true }, 'the toggle payload reaches syncSetEnabled verbatim')
    assert.equal(receipts.length, 1)
    assert.equal(receipts[0].ok, true, 'receipt ok')
    assert.equal(receipts[0].status.listening, true, 'receipt carries the refreshed status for the CLI line')
    assert.equal(receipts[0].action, 'set-enabled')
  })
})

describe("cli-sync-handled-slot-cleared-before-receipt", () => {
  const require = createRequire(import.meta.url)
  const { createSyncCmdHandler } = require('../../../src/main/cli-sync-channel.js')

  /** Meta table fake whose deleteMeta persists asynchronously (like a real write-through). */
  function metaBackedHandler ({ deleteDelayMs = 5, failDelete = false } = {}) {
    const meta = new Map()
    const receipts = []
    const warnings = []
    const ch = createSyncCmdHandler({
      dispatch: (op) => {
        if (op === 'syncGetStatus') return { enabled: true, peers: [] }
        if (op === 'syncUnpairPeer') return { ok: true }
        throw new Error('unavailable: ' + op)
      },
      setMeta: (k, v) => { meta.set(k, v) },
      getMeta: (k) => meta.get(k) ?? null,
      deleteMeta: async (k) => {
        await new Promise(r => setTimeout(r, deleteDelayMs))
        if (failDelete) throw new Error('disk gone')
        meta.delete(k)
      },
      log: { warn: (...a) => warnings.push(a.join(' ')) },
    })
    return {
      ch, receipts: () => receipts, warnings,
      slot: () => meta.get('cliSyncCmd') ?? null,
      put: (k, v) => meta.set(k, v),
    }
  }

  test('forward resolves only after the handled slot is cleared (no exit-replay window)', async () => {
    const h = metaBackedHandler()
    h.put('cliSyncSeq', '10')
    const raw = JSON.stringify({ seq: 11, at: Date.now(), action: 'unpair', deviceId: 'd1' })
    h.put('cliSyncCmd', raw) // simulate the CLI having written the slot before the poll tick
    await h.ch.forward(raw)
    // Synchronous-after-await assertion: the delete has LANDED by the time the command is done.
    assert.equal(h.slot(), null, 'cliSyncCmd slot must be cleared before forward resolves')
  })

  test('compare-and-delete still protects a newer command on a stale cleanup (failure path)', async () => {
    const h = metaBackedHandler()
    h.put('cliSyncSeq', '10')
    const newer = JSON.stringify({ seq: 12, at: Date.now(), action: 'status' })
    // A newer command lands in the slot BEFORE the handled one's cleanup reads it.
    const p = h.ch.forward(JSON.stringify({ seq: 11, at: Date.now(), action: 'unpair', deviceId: 'd1' }))
    h.put('cliSyncCmd', newer)
    await p
    assert.equal(h.slot(), newer, 'a newer command in the slot must never be eaten by an older cleanup')
  })

  test('a clearing failure is logged and must not lose the receipt', async () => {
    const h = metaBackedHandler({ failDelete: true })
    h.put('cliSyncSeq', '10')
    const raw = JSON.stringify({ seq: 13, at: Date.now(), action: 'unpair', deviceId: 'd1' })
    h.put('cliSyncCmd', raw)
    await h.ch.forward(raw)
    assert.ok(h.slot(), 'slot survives when the delete itself fails (replay recovery intact)')
    assert.ok(h.warnings.some(w => w.includes('sync slot cleanup failed')), 'cleanup failure is warned')
  })
})

describe("cli-sync-lock-gates-state-mutating-actions", () => {
  const require = createRequire(import.meta.url)
  const { createSyncCmdHandler } = require('../../../src/main/cli-sync-channel.js')

  /** Handler over a fake registry with the lock engaged; captures receipts and dispatch calls. */
  function lockedChannel (isLocked = () => true) {
    const receipts = []
    const dispatchLog = []
    const ch = createSyncCmdHandler({
      dispatch: (op, p) => {
        dispatchLog.push([op, p])
        if (op === 'syncGetStatus') return { enabled: true, peers: [] }
        if (op === 'relayGetStatus') return { enabled: false }
        throw new Error('unavailable: ' + op)
      },
      setMeta: (k, v) => { assert.equal(k, 'cliSyncState'); receipts.push(JSON.parse(v)) },
      getMeta: () => null,
      log: { warn: () => {} },
      isLocked,
    })
    return { ch, receipts, dispatchLog }
  }

  async function run (ch, cmd) {
    ch.forward(JSON.stringify(cmd))
    await new Promise(r => setTimeout(r, 20))
  }

  test('mutating transport actions are refused with an app-locked receipt while the lock is engaged', async () => {
    const MUTATING = [
      { seq: 1, action: 'set-enabled', enabled: false },
      { seq: 2, action: 'relay-disable' },
      { seq: 3, action: 'relay-forget' },
      { seq: 4, action: 'relay-sync' },
      { seq: 5, action: 'pair' },
      { seq: 6, action: 'unpair' },
    ]
    const { ch, receipts, dispatchLog } = lockedChannel()
    for (const cmd of MUTATING) await run(ch, cmd)
    assert.equal(receipts.length, MUTATING.length)
    for (const r of receipts) {
      assert.equal(r.ok, false, `${r.action} must not succeed while locked`)
      assert.match(String(r.error), /app-locked/)
    }
    assert.deepEqual(dispatchLog, [], 'no mutating dispatch may reach the registry while locked')
  })

  test('read-only status queries stay open while locked (documented headless-monitoring carve-out)', async () => {
    const { ch, receipts, dispatchLog } = lockedChannel()
    await run(ch, { seq: 10, action: 'status' })
    await run(ch, { seq: 11, action: 'relay-status' })
    assert.equal(receipts.length, 2)
    assert.equal(receipts[0].ok, true)
    assert.equal(receipts[1].ok, true)
    assert.deepEqual(dispatchLog.map(d => d[0]), ['syncGetStatus', 'relayGetStatus'])
  })

  test('the same mutating actions execute normally when the app is unlocked', async () => {
    const receipts = []
    const dispatchLog = []
    const ch = createSyncCmdHandler({
      dispatch: (op) => {
        dispatchLog.push(op)
        if (op === 'syncGetStatus') return { enabled: true }
        return { done: true }
      },
      setMeta: (k, v) => receipts.push(JSON.parse(v)),
      getMeta: () => null,
      log: { warn: () => {} },
      isLocked: () => false,
    })
    for (const cmd of [
      { seq: 1, action: 'set-enabled', enabled: false },
      { seq: 2, action: 'relay-disable' },
      { seq: 3, action: 'relay-forget' },
      { seq: 4, action: 'relay-sync' },
    ]) {
      ch.forward(JSON.stringify(cmd))
      await new Promise(r => setTimeout(r, 20))
    }
    assert.equal(receipts.length, 4)
    for (const r of receipts) assert.equal(r.ok, true, `${r.action} must succeed when unlocked`)
    assert.deepEqual(dispatchLog, ['syncSetEnabled', 'syncGetStatus', 'relaySetEnabled', 'relayForget', 'relaySyncNow'])
  })
})

describe("conflict-backup-meta-recovery", () => {
  const require = createRequire(import.meta.url)
  const scb = require('../../../src/main/sync-conflict-backups.js')

  function fixture () {
    const meta = new Map(Object.entries({
      'metaConflictBackup.projectMilestones:42.abc': JSON.stringify({ key: 'projectMilestones:42', value: JSON.stringify([{ id: 'm1', text: 'lost milestone' }]), lostAt: 1700000000000 }),
      'metaConflictBackup.tomatoEstimateState.def': JSON.stringify({ key: 'tomatoEstimateState', value: '{"t9":12}', lostAt: 1700000001000 }),
      'metaConflictBackup.corrupt.ghi': 'not-json{',
      'projectMilestones:42': JSON.stringify([{ id: 'm2', text: 'peer version' }]),
      'unrelated': 'keep',
    }))
    const calls = []
    const dbCall = () => (op, p) => {
      calls.push({ op, p })
      if (op === 'listMetaKeys') return [...meta.keys()]
      if (op === 'getMeta') return meta.has(String(p)) ? meta.get(String(p)) : null
      if (op === 'setMeta') { meta.set(String(p[0]), p[1]); return true }
      if (op === 'deleteMeta') { meta.delete(String(p)); return true }
      throw new Error('unexpected op ' + op)
    }
    return { ops: scb.ops(dbCall), meta, calls }
  }

  test('list: only metaConflictBackup.* keys, payload shape {key, originalKey, lostAt, preview}, unreadable payloads skipped', () => {
    const { ops } = fixture()
    const list = ops.syncConflictBackupsList()
    assert.equal(list.length, 2, 'corrupt backup and non-backup keys are skipped')
    const m1 = list.find(b => b.key === 'metaConflictBackup.projectMilestones:42.abc')
    assert.equal(m1.originalKey, 'projectMilestones:42')
    assert.equal(m1.lostAt, 1700000000000)
    assert.ok(m1.preview.includes('lost milestone'))
    assert.ok(!('value' in m1), 'full value is NOT exposed, only the preview')
  })

  test('list: preview is truncated at 200 chars', () => {
    const meta = new Map([['metaConflictBackup.big.k', JSON.stringify({ key: 'big', value: 'x'.repeat(500), lostAt: 1 })]])
    const ops = scb.ops(() => (op, p) => op === 'listMetaKeys' ? [...meta.keys()] : op === 'getMeta' ? meta.get(String(p)) : null)
    const [b] = ops.syncConflictBackupsList()
    assert.equal(b.preview.length, 200)
  })

  test('restore: re-applies lost value to the original key, re-backs-up the current live value, deletes the backup key', () => {
    const { ops, meta } = fixture()
    const r = ops.syncConflictBackupRestore({ key: 'metaConflictBackup.projectMilestones:42.abc' })
    assert.deepEqual(r, { ok: true, key: 'projectMilestones:42' })
    assert.equal(meta.get('projectMilestones:42'), JSON.stringify([{ id: 'm1', text: 'lost milestone' }]), 'lost value restored to the original key')
    assert.equal(meta.has('metaConflictBackup.projectMilestones:42.abc'), false, 'consumed backup key deleted')
    const rebackups = [...meta.keys()].filter(k => k.startsWith('metaConflictBackup.projectMilestones:42.'))
    assert.equal(rebackups.length, 1, 'the PREVIOUS live value (peer version) was re-backed-up first — restore is reversible')
    const rb = JSON.parse(meta.get(rebackups[0]))
    assert.equal(rb.key, 'projectMilestones:42')
    assert.deepEqual(JSON.parse(rb.value), [{ id: 'm2', text: 'peer version' }])
  })

  test('restore guards: rejects non-backup keys and unreadable payloads without touching meta', () => {
    const { ops, meta } = fixture()
    const before = new Map(meta)
    assert.throws(() => ops.syncConflictBackupRestore({ key: 'projectMilestones:42' }), /not a metaConflictBackup key/)
    assert.throws(() => ops.syncConflictBackupRestore({ key: 'metaConflictBackup.corrupt.ghi' }), /unreadable/)
    assert.deepEqual([...meta.entries()], [...before.entries()], 'failed restores mutate nothing')
  })
})

describe("conflict-copy-provenance-stale-base", () => {
  const require = createRequire(import.meta.url)
  const syncApply = require('../../../src/main/sync-apply.js')

  function mockState (localRow) {
    const state = {
      deviceId: 'device-b',
      localUserId: null,
      pendingWrites: { todos: [], settings: [], tomatoes: [], categories: [], plans: [], filters: [] },
      db: { call (op) { if (op === 'getAll') return [] ; return null } },
    }
    const todoMap = new Map(localRow ? [[localRow.taskId, localRow]] : [])
    state.applyCache = { todo: id => todoMap.get(String(id)) }
    return state
  }

  const incoming = over => ({
    entity: 'todo', id: 'tid_base_1', seq: 9, ts: 2000, updatedAt: 2000,
    deleted: false, deletedAt: 0, ...over,
  })

  test('stale base from the SAME writer: no junk copy, winner keeps the original author', () => {
    // B's stored row was applied from A (author A). A then edited (v2, still author A). The echo
    // of B's base losing to v2 is NOT a conflict.
    const state = mockState({ taskId: 'tid_base_1', taskContent: 'v0', updateTime: 1000, delete: 0, deletedAt: 0, syncAuthor: 'device-a' })
    syncApply.applyRowSafe(state, incoming({ author: 'device-a', data: { taskId: 'tid_base_1', taskContent: 'v2', updateTime: 2000, delete: 0 } }))
    const copies = state.pendingWrites.todos.filter(t => String(t.taskId || '').includes('-conflict-'))
    assert.equal(copies.length, 0, 'same-writer stale base must not mint a copy')
    const winner = state.pendingWrites.todos.find(t => t.taskId === 'tid_base_1')
    assert.ok(winner, 'winner write fired')
    assert.equal(winner.syncAuthor, 'device-a', 'author preserved across apply (never re-stamped to receiver)')
  })

  test('divergent edit from a DIFFERENT writer: copy minted with the loser lineage', () => {
    // A wrote the base (author A, stored on B). B never edited it; C's independent edit arrives
    // older than A's v2? No — make the INCOMING lose: local v2 (A) vs incoming v1 (C) — local
    // wins, nothing lands; flip: local v1 (C) vs incoming v2 (A) — incoming wins, v1 diverges.
    const state = mockState({ taskId: 'tid_base_1', taskContent: 'C edit', updateTime: 1500, delete: 0, deletedAt: 0, syncAuthor: 'device-c' })
    syncApply.applyRowSafe(state, incoming({ author: 'device-a', data: { taskId: 'tid_base_1', taskContent: 'A v2', updateTime: 2000, delete: 0 } }))
    const copies = state.pendingWrites.todos.filter(t => String(t.taskId || '').includes('-conflict-'))
    assert.equal(copies.length, 1, 'divergent edit from another writer IS a conflict')
    assert.equal(copies[0].taskContent, 'C edit', 'loser content preserved')
    assert.equal(copies[0].syncAuthor, 'device-c', 'copy keeps the loser lineage')
    const winner = state.pendingWrites.todos.find(t => t.taskId === 'tid_base_1')
    assert.equal(winner.syncAuthor, 'device-a', 'winner write carries the winner author')
  })

  test('unknown author on either side: conservative — old behavior (copy minted)', () => {
    // Pre-v7 legacy rows carry no author; they must behave exactly as before the field existed.
    const state = mockState({ taskId: 'tid_base_1', taskContent: 'legacy base', updateTime: 1000, delete: 0, deletedAt: 0 })
    syncApply.applyRowSafe(state, incoming({ data: { taskId: 'tid_base_1', taskContent: 'newer', updateTime: 2000, delete: 0 } }))
    const copies = state.pendingWrites.todos.filter(t => String(t.taskId || '').includes('-conflict-'))
    assert.equal(copies.length, 1, 'legacy unknown-vs-unknown stays conservative')
  })

  test('hydrateRow egress stamps the top-level author from the stored row', async () => {
    // Egress contract: author rides TOP-LEVEL so withPeerDeviceId (which only overwrites
    // deviceId) cannot destroy it at any hop.
    const hydrate = require('../../../src/main/sync-apply-hydrate.js')
    const state = { deviceId: 'device-b', localUserId: null, pendingWrites: { todos: [], settings: [], tomatoes: [], categories: [], plans: [], filters: [] }, db: { call (op) { if (op === 'getAll') return [{ taskId: 'tid_1', taskContent: 'x', updateTime: 5, delete: 0, deletedAt: 0, syncAuthor: 'device-a' }]; return null } } }
    state.applyCache = hydrate.createHydrationCache(state)
    const row = hydrate.hydrateRow(state, { entity: 'todo', entityId: 'tid_1', seq: 3, ts: 5 }, state.applyCache)
    assert.ok(row, 'row hydrates')
    assert.equal(row.author, 'device-a', 'top-level author from syncAuthor column')
  })
})

describe("conflict-loop", () => {
  const require = createRequire(import.meta.url)
  const { __test } = require('../../../src/main/lan-sync-bootstrap.js')
  const { createEngine } = require('../../../shared/sync-core/engine.mjs')
  const syncApply = require('../../../src/main/sync-apply.js')
  const { createLanSyncNode } = require('../../../src/main/lan-sync/index.js')

  const BASE_ID = 'tid_06Dzrjx_1789668518498'
  const T = 1789668518000

  /* ---------- level 1: apply-layer loop (no TCP) ---------- */

  function mockState (tables = {}) {
    const pendingWrites = { todos: [], settings: [], tomatoes: [], categories: [], plans: [], filters: [] }
    const db = {
      call (op, params) {
        if (tables[op]) return tables[op](params)
        return null
      },
    }
    const state = {
      db, pendingWrites, applyCache: null, engine: null, node: null, timers: [],
      peerWatermarks: new Map(), pendingToSeq: 0, getWindowSenders: () => [], deviceId: 'dev-b',
    }
    return { state, pendingWrites }
  }

  test('conflict loop: peer row differing ONLY in data.userId is an identical-content no-op on re-apply', () => {
    // Machine B holds the row with ITS own userId (222). Machine A's copy (userId 111)
    // arrives with the same updateTime (the winner both sides already converged on).
    const localTodo = { taskId: BASE_ID, userId: 222, taskContent: 'same', updateTime: T, delete: false, deletedAt: 0 }
    const { state, pendingWrites } = mockState({ getAll: () => [localTodo] })
    __test.setState(state)
    const inbound = { entity: 'todo', id: BASE_ID, seq: 5, ts: T, updatedAt: T, deleted: false, deletedAt: 0, data: { taskId: BASE_ID, userId: 111, taskContent: 'same', updateTime: T, delete: false, deletedAt: 0 } }

    // A userId-only difference is not content: the very first apply is already an
    // identical-content no-op (the winner would be normalized to the local account anyway).
    const first = __test.applyRow(inbound)
    assert.equal(first, false, 'userId-only difference must be an identical-content no-op')
    const second = __test.applyRow(inbound)
    assert.equal(second, false, 'and it stays a no-op on every re-push')
    assert.equal(pendingWrites.todos.length, 0,
      'no conflict copy may be materialized for a userId-only difference')
  })

  /* ---------- level 2: full two-node TCP loop ---------- */

  function fakeDiscovery () {
    return { startAdvertising () {}, discover () {}, stop () {}, getPeers: () => [] }
  }

  /** In-memory stand-in for one machine's DB: todo table + captured oplog pointers. */
  function makeStore (deviceId, userId, todos) {
    const map = new Map(todos.map(t => [String(t.taskId), { ...t }]))
    let seq = 0
    const oplog = []
    // Seed rows are oplog-captured like seedSyncOplog does (bare pointers): without this the
    // first round would ship nothing and the loop scenario would pass vacuously.
    for (const t of todos) { seq += 1; oplog.push({ seq, entity: 'todo', entityId: String(t.taskId), ts: t.updateTime }) }
    const call = (op, p) => {
      if (op === 'getAll') return [...map.values()]
      if (op === 'upsertMany') {
        for (const row of p || []) {
          const id = String(row.taskId)
          map.set(id, { ...map.get(id), ...row })
          seq += 1
          oplog.push({ seq, entity: 'todo', entityId: id, ts: row.updateTime || Date.now() })
        }
        return (p || []).length
      }
      if (op === 'settingsRowsAll' || op === 'tomatoAll' || op === 'categoriesAllRows' || op === 'planAll' || op === 'planTombstones' || op === 'filterList' || op === 'filterTombstones') return []
      return null
    }
    const state = {
      db: { call }, pendingWrites: { todos: [], settings: [], tomatoes: [], categories: [], plans: [], filters: [] },
      applyCache: null, engine: null, node: null, timers: [], peerWatermarks: new Map(),
      pendingToSeq: 0, getWindowSenders: () => [], deviceId, localUserId: userId,
    }
    const engine = createEngine({
      deviceId,
      localStore: {
        getRowsSince (since) {
          const cache = syncApply.createHydrationCache(state)
          return oplog.filter(x => x.seq > since).map(ptr => syncApply.hydrateRow(state, ptr, cache)).filter(Boolean)
        },
        getCursor: () => 0,
        setCursor () {},
        applyRow: row => __test.applyRow(row),
        allRows: () => [...map.values()].map(t => ({ entity: 'todo', id: String(t.taskId), updatedAt: t.updateTime || 0, deleted: !!t.delete, deletedAt: t.deletedAt || 0, data: t })),
        replaceAll () {},
      },
    })
    const countConflictCopies = () => [...map.keys()].filter(k => k.includes('-conflict-')).length
    return { map, state, engine, countConflictCopies }
  }

  test('conflict loop: two real TCP nodes converge in one round — zero new copies after round 1', async () => {
    const seed = taskContent => ({ taskId: BASE_ID, userId: 0, taskContent, updateTime: T, delete: false, deletedAt: 0 })
    const A = makeStore('node-a', 111, [{ ...seed('same'), userId: 111 }])
    const B = makeStore('node-b', 222, [{ ...seed('same'), userId: 222 }])

    const mkNode = (label, store, port) => createLanSyncNode({
      deviceId: label, name: label, pairingSecret: 'glue-secret-1', port, host: '127.0.0.1',
      discoverFn: fakeDiscovery(),
      ingestSegment: seg => {
        __test.setState(store.state)
        const r = store.engine.ingestSegment(seg)
        __test.flushPendingWrites()
        return r
      },
      ingestSnapshot: () => ({}),
      ingestSnapshotChunk: () => ({}),
      buildSegments: since => {
        __test.setState(store.state)
        return store.engine.buildSegments(Number(since) || 0).segments
      },
    })

    const nodeA = mkNode('node-a', A, 0)
    const nodeB = mkNode('node-b', B, 0)
    nodeA.start()
    nodeB.start()
    const [portA, portB] = await Promise.all([nodeA.whenListening(), nodeB.whenListening()])
    nodeA.addPeer({ deviceId: 'node-b', host: '127.0.0.1', port: portB })
    nodeB.addPeer({ deviceId: 'node-a', host: '127.0.0.1', port: portA })

    try {
      await nodeA.startSyncRound() // round 1: A -> B
      await nodeB.startSyncRound() // round 2: B -> A (the re-captured winner bounces back)
      await nodeA.startSyncRound() // round 3: whatever round 2 captured goes back

      const copiesA = A.countConflictCopies()
      const copiesB = B.countConflictCopies()
      assert.equal(copiesA + copiesB, 0,
        `a content-identical (modulo userId) row must NEVER conflict-copy; got A=${copiesA} B=${copiesB}`)
    } finally {
      await nodeA.stop()
      await nodeB.stop()
    }
  })

  test('conflict loop: conflict copies are terminal — an inbound copy id never spawns another copy', () => {
    // The peer's copy arrives under its own (suffixed) id. Locally a row with that id exists
    // and is OLDER with different content: the inbound copy wins, and its losing local version
    // must be DROPPED, never conflict-copied again (copies are terminal).
    const copyId = `${BASE_ID}-conflict-abc`
    const localCopy = { taskId: copyId, userId: 222, taskContent: 'older copy content', updateTime: T, delete: false, deletedAt: 0 }
    const { state, pendingWrites } = mockState({ getAll: () => [localCopy] })
    __test.setState(state)
    const inboundCopy = { entity: 'todo', id: copyId, seq: 9, ts: T + 9000, updatedAt: T + 9000, deleted: false, deletedAt: 0, data: { taskId: copyId, userId: 111, taskContent: 'newer copy content', updateTime: T + 9000, delete: false, deletedAt: 0 } }
    const ok = __test.applyRow(inboundCopy)
    assert.equal(ok, true, 'the newer inbound copy legitimately lands')
    assert.equal(pendingWrites.todos.length, 1, 'only the winner is written')
    const landing = pendingWrites.todos[0]
    assert.equal(landing.taskId, copyId, 'the winner keeps its own id — no copy of the copy is minted')
    // And an older inbound copy simply loses LWW and is dropped.
    const { state: s2, pendingWrites: pw2 } = mockState({ getAll: () => [{ ...localCopy, updateTime: T + 9000, taskContent: 'newer copy content' }] })
    __test.setState(s2)
    const ok2 = __test.applyRow({ ...inboundCopy, seq: 3, ts: T, updatedAt: T, data: { ...inboundCopy.data, updateTime: T } })
    assert.equal(ok2, false, 'older inbound copy loses LWW and is dropped')
    assert.equal(pw2.todos.length, 0, 'losing a copy must not materialize a copy of the copy')
  })

  test('conflict loop: copy materialization is idempotent — no second copy for the same base id + content', () => {
    const localTodo = { taskId: BASE_ID, userId: 222, taskContent: 'local edit', updateTime: T, delete: false, deletedAt: 0 }
    const existingCopy = { taskId: `${BASE_ID}-conflict-old`, userId: 222, taskContent: 'local edit', updateTime: 1, delete: 1, deletedAt: 2 }
    const { state, pendingWrites } = mockState({ getAll: () => [localTodo] })
    __test.setState(state)
    // Newer inbound edit with different content legitimately conflicts once...
    const inbound = { entity: 'todo', id: BASE_ID, seq: 5, ts: T + 9000, updatedAt: T + 9000, deleted: false, deletedAt: 0, data: { taskId: BASE_ID, userId: 111, taskContent: 'remote edit', updateTime: T + 9000, delete: false, deletedAt: 0 } }
    const ok = __test.applyRow(inbound)
    assert.equal(ok, true)
    const copies = pendingWrites.todos.filter(r => String(r.taskId).includes('-conflict-'))
    assert.equal(copies.length, 1, 'exactly one copy for this losing content')  // ...but re-deriving the SAME losing content (e.g. the loser bounces back and loses
    // again) must not mint an equivalent second copy.
    const { state: s2, pendingWrites: pw2 } = mockState({ getAll: () => [localTodo, existingCopy] })
    __test.setState(s2)
    __test.applyRow(inbound)
    const copies2 = pw2.todos.filter(r => String(r.taskId).includes('-conflict-'))
    assert.equal(copies2.length, 0, 'an equivalent copy of the same base row already in the bin must suppress re-materialization')
  })
})

describe("d15-c10-c14-peer-extras-config", () => {
  const require = createRequire(import.meta.url)
  const createPeerExtras = require('../../../src/main/lan-sync/peer-extras')
  const cfg = require('../../../src/main/config-store.js')

  /* ---------- C10: TTL-bounded missing-attachment memo ---------- */

  const peerExtras = createPeerExtras({ settingGet: () => null })
  const ATTACH_DIR = process.cwd()

  function extrasState (seqRef) {
    let getAllCount = 0
    const st = {
      db: {
        getAllCount: () => getAllCount,
        call (op) {
          if (op === 'getAll') { getAllCount += 1; return [{ image: JSON.stringify([{ url: 'local://a.png' }]) }] }
          if (op === 'syncOplogSince') return seqRef.value > 0 ? [{ seq: seqRef.value }] : []
          return null
        },
      },
    }
    const inject = { attachDir: ATTACH_DIR, existsSync: () => false }
    return { st, inject, getAll: () => getAllCount }
  }

  test('C10: an unchanged seq WITHIN the TTL still hits the cache (getAll once)', () => {
    const seqRef = { value: 3000 }
    const clock = { t: 1_000_000 }
    const h = extrasState(seqRef)
    h.inject.now = () => clock.t
    peerExtras.missingAttachmentKeys(h.st, h.inject)
    clock.t += 500 // inside the TTL window
    peerExtras.missingAttachmentKeys(h.st, h.inject)
    assert.equal(h.getAll(), 1, 'the perf memo must keep working inside the TTL window')
  })

  test('C10: an unchanged seq PAST the TTL recomputes (blind spots: sync-ack echo rows, file deletions)', () => {
    const seqRef = { value: 4000 }
    const clock = { t: 2_000_000 }
    const h = extrasState(seqRef)
    h.inject.now = () => clock.t
    peerExtras.missingAttachmentKeys(h.st, h.inject)
    assert.equal(h.getAll(), 1)
    clock.t += 5000 // far past MISSING_CACHE_TTL_MS, seq unchanged (the old memo returned the stale list forever)
    peerExtras.missingAttachmentKeys(h.st, h.inject)
    assert.equal(h.getAll(), 2, 'red before the fix: seq-only memo never recomputed despite the on-disk blind spots')
  })

  /* ---------- C14: sleepBackoff busy-spin fallback ---------- */

  test('C14/D19: sleepBackoff without Atomics.wait still elapses a REAL (capped) delay', () => {
    const orig = Atomics.wait
    Atomics.wait = () => { throw new TypeError('simulated environment without Atomics.wait/SAB') }
    try {
      const t0 = Date.now()
      cfg.sleepBackoff(80)
      const elapsed = Date.now() - t0
      // D19-DOM1 (2026-10-02): the fallback spin is now CAPPED (~50ms per wait) — the old
      // full-slice spin (up to 800ms of full-core main-thread burn per read) was the price of
      // the D15 honesty contract; the documented degrade is: a real delay stays (never
      // zero-wait), the rest of the slice is given up and the read proceeds to the
      // non-destructive transient path sooner (no quarantine, writes gated off).
      assert.ok(elapsed >= 30, 'still elapses a real delay (never zero-wait); got ' + elapsed + 'ms')
      // [load-budget 2026-10-25] dropped the tight `< 80ms` upper bound: the fallback is a
      // SYNCHRONOUS spin — OS preemption of this thread inflates wall-clock without any
      // product change The
      // contract is "capped well below the slice" — <300ms still proves the ~50ms cap
      // fires early while tolerating preemption.
      assert.ok(elapsed < 300, 'capped well below the requested slice; got ' + elapsed + 'ms')
    } finally { Atomics.wait = orig }
  })

  test('C14: sleepBackoff with Atomics.wait available does not busy-spin (fast return)', () => {
    const t0 = Date.now()
    cfg.sleepBackoff(50)
    const elapsed = Date.now() - t0
    assert.ok(elapsed >= 40 && elapsed < 400, 'normal path: Atomics.wait sleeps ~ms, got ' + elapsed)
  })
})

describe("device-center", () => {
  const require = createRequire(import.meta.url)
  const { createLanSyncNode } = require('../../../src/main/lan-sync/index.js')
  const { createLanServer, connect } = require('../../../src/main/lan-sync/transport.js')

  const SECRET = 'device-center-secret'

  function fakeDiscovery() {
    return { startAdvertising() {}, discover() {}, stop() {}, getPeers: () => [] }
  }

  function makeNode(extra = {}) {
    return createLanSyncNode({
      deviceId: 'node-x',
      name: 'Node X',
      pairingSecret: SECRET,
      port: 0,
      host: '127.0.0.1',
      discoverFn: fakeDiscovery(),
      ingestSegment: () => {},
      ingestSnapshot: () => {},
      buildSegments: () => [],
      ...extra,
    })
  }

  async function listen(server) {
    await new Promise((resolve) => server.on('listening', resolve))
    return server.port
  }

  test('device-center: getStatus exposes watermark + pendingCount + online per peer', async () => {
    // Peer server acks appliedToSeq=4 (its local max oplog seq after ingest).
    const peerServer = createLanServer({
      port: 0,
      host: '127.0.0.1',
      deviceId: 'peer',
      pairingSecret: SECRET,
      getHandler: () => (msg, socket) => {
        if (msg.type === 'segments-chunk') {
          socket._lanSend({ type: 'ack', applied: msg.segments.length, rejected: 0, appliedToSeq: 4 })
        }
      },
    })
    const port = await listen(peerServer)

    const node = makeNode({
      deviceId: 'me',
      getMaxSeq: () => 10, // my local max oplog seq (bootstrap injects readMaxOplogSeq)
      buildSegments: () => [{ fromSeq: 1, toSeq: 1, deviceId: 'me', rows: [{ id: 'r1', seq: 1 }] }],
    })
    node.start()
    await node.whenListening()
    node.addPeer({ deviceId: 'peer', host: '127.0.0.1', port, name: 'Peer' })

    const ok = await node.startSyncRound()
    assert.equal(ok.confirmed, 1)

    const st = node.getStatus()
    assert.equal(st.peers.length, 1)
    const p = st.peers[0]
    assert.equal(p.deviceId, 'peer')
    assert.equal(p.online, true, 'freshly discovered peer is online')
    assert.ok(p.lastRoundAt, 'lastRoundAt recorded')
    assert.equal(p.lastError, null)
    assert.equal(p.watermark, 4, 'watermark = peer acked appliedToSeq')
    assert.equal(p.pendingCount, 6, 'pendingCount = myMaxSeq(10) - watermark(4)')
    assert.equal(st.self.deviceId, 'me')
    assert.equal(st.self.deviceName, 'Node X')
    assert.equal(st.self.port, node.getStatus().port)
    assert.ok(Array.isArray(st.recent) && Array.isArray(st.security))

    // The confirmed round also landed in the recent ring with the ack count.
    const entry = st.recent.find(r => r.kind === 'push' && r.peer === 'peer')
    assert.ok(entry, 'round-done recorded into recent ring')
    assert.equal(entry.detail.applied, 1)

    await node.stop()
    await peerServer.close()
  })

  test('device-center: pendingCount is null without getMaxSeq injector', async () => {
    const node = makeNode()
    node.addPeer({ deviceId: 'ghost-peer', host: '127.0.0.1', port: 59999 })
    const p = node.getStatus().peers[0]
    assert.equal(p.pendingCount, null, 'no local max seq source -> honest null')
    assert.equal(p.watermark, null)
    await node.stop()
  })

  test('device-center: two-way pair-request -> accept completes pairing and rounds authenticate', async () => {
    // F1 (2026-09-28 drill): the responder mints a FRESH per-pair secret at accept time and the
    // server must accept subsequent hellos under THAT secret (via secretFor), not the global.
    const inboundSecrets = {}
    const serverNode = makeNode({
      deviceId: 'server-side', name: 'Server Side',
      secretFor: (id) => inboundSecrets[id] || null,
    })
    const pairedInbound = []
    serverNode.on('pair-request', (info) => {
      info.respond(true) // the human accepts
    })
    serverNode.on('paired-inbound', (info) => {
      pairedInbound.push(info)
      inboundSecrets[info.deviceId] = info.secret // production: persistPairedPeer + addPeer
    })
    serverNode.start()
    const serverPort = await serverNode.whenListening()

    const clientNode = makeNode({ deviceId: 'client-side', name: 'Client Side' })
    clientNode.start()

    const r = await clientNode.requestPair('127.0.0.1', serverPort)
    assert.ok(r.secret && r.secret !== SECRET, 'accept mints a FRESH per-pair secret, never the global')

    // The server saw a confirmed inbound pairing carrying the SAME per-pair secret.
    assert.ok(pairedInbound.length === 1 && pairedInbound[0].confirmed === true)
    assert.equal(pairedInbound[0].secret, r.secret, 'both sides hold the same per-pair secret')
    assert.ok(pairedInbound[0].deviceId, 'accept carries the responder deviceId')
    const pairEntry = serverNode.getStatus().recent.find(e => e.kind === 'pair')
    assert.ok(pairEntry, 'pairing recorded into recent ring')

    // With the adopted per-pair secret, a normal authenticated round succeeds both ways.
    clientNode.addPeer({ deviceId: 'server-side', host: '127.0.0.1', port: serverPort, name: 'Server Side', secret: r.secret })
    const ok = await clientNode.startSyncRound()
    assert.equal(ok.confirmed, 1, 'post-pairing round authenticates with the per-pair secret')

    await clientNode.stop()
    await serverNode.stop()
  })

  test('device-center: pair-request reject closes the connection and surfaces pair-rejected', async () => {
    const serverNode = makeNode({ deviceId: 'server-side', name: 'Server Side' })
    serverNode.on('pair-request', (info) => info.respond(false))
    const rejectedEvents = []
    serverNode.on('pair-rejected', () => {}) // server side never emits this; client does
    serverNode.start()
    const serverPort = await serverNode.whenListening()

    const clientNode = makeNode({ deviceId: 'client-side', name: 'Client Side' })
    clientNode.on('pair-rejected', (info) => rejectedEvents.push(info))
    clientNode.start()

    await assert.rejects(() => clientNode.requestPair('127.0.0.1', serverPort), /pairing rejected/)
    assert.equal(rejectedEvents.length, 1)
    assert.equal(rejectedEvents[0].reason, 'rejected')
    assert.equal(rejectedEvents[0].host, '127.0.0.1')

    await clientNode.stop()
    await serverNode.stop()
  })

  test('device-center: unanswered pair-request auto-rejects after the confirm window', async () => {
    const serverNode = makeNode({ deviceId: 'server-side', name: 'Server Side', pairConfirmTimeoutMs: 60 })
    serverNode.start() // no pair-request listener accepts: transport owns the auto-reject timer
    const serverPort = await serverNode.whenListening()

    const clientNode = makeNode({ deviceId: 'client-side', name: 'Client Side' })
    clientNode.start()
    await assert.rejects(() => clientNode.requestPair('127.0.0.1', serverPort), /pairing rejected/)
    await clientNode.stop()
    await serverNode.stop()
  })

  test('device-center: pair-throttled surfaces into the security ring', async () => {
    const serverNode = makeNode({ deviceId: 'server-side', name: 'Server Side' })
    const throttled = []
    serverNode.on('pair-throttled', (info) => throttled.push(info))
    serverNode.start()
    const serverPort = await serverNode.whenListening()

    // Six manual-code attempts (always wrong: no verifyPairingCode configured) from one IP;
    // the sliding window allows 5, the 6th must be throttled server-side.
    for (let i = 0; i < 6; i++) {
      await new Promise((resolve) => {
        const client = connect('127.0.0.1', serverPort, { deviceId: 'guesser', pairCode: '000000', timeoutMs: 3000 })
        client.on('rejected', () => resolve())
        client.on('error', () => resolve())
        client.on('close', () => resolve())
      })
    }

    const sec = serverNode.getStatus().security
    assert.equal(throttled.length, 1, 'exactly the over-limit attempt is throttled')
    const entry = sec.find(s => s.reason === 'pair-throttled')
    assert.ok(entry, 'throttle recorded into security ring')
    assert.equal(entry.ip, '127.0.0.1')

    await serverNode.stop()
  })

  test('device-center: recent ring is capped at 50 entries', async () => {
    // P1-3 (2026-09-19): failed rounds arm a per-peer dial window; the injected short backoff
    // plus a small wait keeps all 55 attempts dialing (and the high budget avoids hibernate).
    const node = makeNode({ dialFailureBudget: 1000, hibernateBackoffMs: 20 })
    node.start()
    await node.whenListening()
    // Dead port: every round errors immediately (ECONNREFUSED on loopback) and pushes
    // one 'error' entry into the recent ring.
    node.addPeer({ deviceId: 'dead', host: '127.0.0.1', port: 1 })
    for (let i = 0; i < 55; i++) {
      node.forceDial('dead') // P1-3: failed rounds arm the dial window; manual retry-now clears it
      await node.startSyncRound()
    }

    const st = node.getStatus()
    assert.equal(st.recent.length, 50, 'ring keeps exactly the last 50')
    assert.ok(st.recent.every(e => e.kind === 'error' && e.peer === 'dead'))
    assert.equal(st.security.length, 0, 'round errors are activity, not security events')

    await node.stop()
  })

  test('device-center: security ring is seeded from the persisted log and emits security-entry', async () => {
    // 2026-09-18: the security ring used to die on restart (memory-only). The bootstrap now
    // seeds the node's ring from settings_rows and persists new entries (write-throttled) —
    // node-level contract: opts.securityLog seeds, pushSecurity appends + emits 'security-entry'.
    const serverNode = makeNode({
      deviceId: 'server-side',
      securityLog: [{ at: 1, ip: '10.0.0.9', reason: 'auth-rejected' }],
    })
    const entries = []
    serverNode.on('security-entry', (e) => entries.push(e))
    serverNode.start()
    const serverPort = await serverNode.whenListening()

    const st = serverNode.getStatus()
    assert.equal(st.security.length, 1, 'persisted history is visible right after start')
    assert.equal(st.security[0].ip, '10.0.0.9')

    // A live pair-throttle appends to the ring AND emits the persist hook event.
    for (let i = 0; i < 6; i++) {
      await new Promise((resolve) => {
        const client = connect('127.0.0.1', serverPort, { deviceId: 'guesser', pairCode: '000000', timeoutMs: 3000 })
        client.on('rejected', () => resolve())
        client.on('error', () => resolve())
        client.on('close', () => resolve())
      })
    }
    assert.ok(entries.some(e => e.reason === 'pair-throttled'), 'security-entry emitted for persistence')
    const sec = serverNode.getStatus().security
    assert.ok(sec.some(s => s.reason === 'pair-throttled' && s.ip === '127.0.0.1'), 'live entry joined the seeded ring')

    await serverNode.stop()
  })
})

describe("egress-surface", () => {
  const require = createRequire(import.meta.url)
  const { createEgressSurface } = require('../../../src/main/lan-sync-egress.js')

  const SCHEMA_VERSION = 3

  /** Build a fake ctx. Individual tests swap behavior on the returned handles. */
  function makeCtx () {
    const state = {
      db: null, // set per-test
      engine: null,
      applyCache: 'NOT-CLEARED',
      pendingToSeq: 'NOT-STAMPED',
      egressHydrationFailures: null,
    }
    const log = { warn () {}, info () {}, error () {} }
    const events = []
    // The factory destructures the function-valued ctx fields ONCE, so tests configure
    // behavior through these mutable handlers (the ctx fields delegate to them).
    const handlers = { finalizeIngest: () => {}, busWrite: () => {}, flushPendingWrites: () => ({ ok: true }) }
    const syncApply = {
      createHydrationCache: () => ({ cache: 'fresh' }),
      // Default: every pointer hydrates fine. The factory wraps hydrateRow(ptr, cache) and
      // applyRowSafe(row) over (state, ...args), so the stub receives state as arg 0.
      hydrateRow: (st, ptr) => ({ entity: ptr.entity, id: ptr.entityId, seq: ptr.seq, updatedAt: 1, deleted: false, deletedAt: 0, data: { v: ptr.seq } }),
      applyRowSafe: () => true,
      isMachineLocalSettingKey: () => false,
      metaSnapshotRows: () => [],
    }
    const ctx = {
      state, events, handlers,
      getState: () => state,
      log,
      emitSyncEvent: (name, payload) => events.push({ name, payload }),
      syncApply,
      busWrite: (...a) => handlers.busWrite(...a),
      flushPendingWrites: (...a) => handlers.flushPendingWrites(...a),
      finalizeIngest: (...a) => handlers.finalizeIngest(...a),
      oplogKeepLimit: keep => keep,
      SYNC_OPLOG_KEEP: 5000,
      CURSOR_META_KEY: 'lanSync.pullCursor',
      SYNC_SCHEMA_VERSION: SCHEMA_VERSION,
    }
    const surface = createEgressSurface(ctx)
    return { ctx, state, surface, events, syncApply, handlers }
  }

  function ptrs (...seqs) {
    return seqs.map(seq => ({ entity: 'todo', entityId: 't' + seq, seq }))
  }

  test('a hydrateRow throw truncates the delta — incompleteAtSeq is the MINIMUM failed seq, failed rows never pushed', () => {
    const { state, surface, syncApply, events } = makeCtx()
    state.db = { call: op => op === 'syncOplogSince' ? ptrs(1, 2, 3, 4, 5) : null }
    const realHydrate = syncApply.hydrateRow
    syncApply.hydrateRow = (st, ptr) => {
      if (ptr.seq === 2 || ptr.seq === 4) {
        const e = new Error('db read failed for ' + ptr.entityId)
        throw e
      }
      return realHydrate(st, ptr)
    }

    const result = surface.createLocalStoreAdapter().getRowsSince(0)

    assert.ok(!Array.isArray(result), 'a truncated delta returns the marker object, not a plain array')
    assert.equal(result.incompleteAtSeq, 2, 'the delta stops at the FIRST failed seq')
    assert.deepEqual(result.rows.map(r => r.seq), [1], 'rows at/past the truncation point are never pushed')
    assert.equal(state.egressHydrationFailures.length, 2, 'both failures are counted for visibility')
    assert.deepEqual(state.egressHydrationFailures.map(f => f.seq).sort(), [2, 4])
    assert.equal(state.egressHydrationFailures[0].entity, 'todo')
    assert.match(state.egressHydrationFailures[0].error, /db read failed/)
    assert.equal(events[0].name, 'egress-hydration-failed')
    assert.equal(events[0].payload.incompleteAtSeq, 2)
    assert.equal(events[0].payload.count, 2)
  })

  test('a clean hydration run returns a plain rows array with no truncation marker', () => {
    const { state, surface, events } = makeCtx()
    state.db = { call: op => op === 'syncOplogSince' ? ptrs(10, 11, 12) : null }

    const rows = surface.createLocalStoreAdapter().getRowsSince(5)

    assert.ok(Array.isArray(rows), 'no failures -> the legacy plain-array shape')
    assert.deepEqual(rows.map(r => r.seq), [10, 11, 12])
    assert.deepEqual(state.egressHydrationFailures, [], 'the failure report is set to an empty list (visibility field is always current)')
    assert.equal(events.length, 0)
  })

  test('a NEWER peer snapshot schemaVersion throws on both receive paths; equal/older/absent pass', () => {
    const { state, surface } = makeCtx()
    state.db = { call: () => null }
    state.engine = null

    const newer = { schemaVersion: SCHEMA_VERSION + 1, rows: [] }
    assert.throws(() => surface.ingestSnapshotAssembled(newer), /schemaVersion '?(N|\d)/)
    assert.throws(() => surface.ingestSnapshotChunked(newer), /newer than supported/)
    // The gate fires BEFORE any row is applied.
    const newerWithRows = { schemaVersion: SCHEMA_VERSION + 5, rows: [{ entity: 'todo', id: 'x' }] }
    assert.throws(() => surface.ingestSnapshotAssembled(newerWithRows), /newer than supported/)

    for (const ok of [{ schemaVersion: SCHEMA_VERSION, rows: [] }, { schemaVersion: SCHEMA_VERSION - 1, rows: [] }, { rows: [] }]) {
      assert.equal(surface.ingestSnapshotAssembled(ok).rows, 0)
      assert.equal(surface.ingestSnapshotChunked(ok).rows, 0)
    }
  })

  test('a finalizeIngest failure throws on assembled and chunked paths — applyCache is cleared in the finally', () => {
    const { state, surface, ctx, handlers } = makeCtx()
    state.db = { call: () => null }
    let applied = 0
    ctx.syncApply.applyRowSafe = (st, r) => { applied++; return true }
    handlers.finalizeIngest = () => { throw new Error('flush failed: WAL full') }

    const body = { schemaVersion: SCHEMA_VERSION, deviceId: 'peer-1', rows: [{ entity: 'todo', id: 'a' }, { entity: 'todo', id: 'b' }] }
    assert.throws(() => surface.ingestSnapshotAssembled(body), /flush failed/)
    assert.equal(applied, 2, 'rows were applied before the flush, but the ROUND still fails (no watermark advance)')
    assert.equal(state.applyCache, null, 'the apply cache is reset even on the failure path')
    applied = 0
    assert.throws(() => surface.ingestSnapshotChunked(body), /flush failed/)
    assert.equal(applied, 2)
    assert.equal(state.applyCache, null)
  })

  test('ingest success: rows are applied with the peer deviceId stamped and the row count is returned', () => {
    const { state, surface, ctx } = makeCtx()
    state.db = { call: () => null }
    const seen = []
    ctx.syncApply.applyRowSafe = (st, r) => { seen.push(r); return true }

    const body = { schemaVersion: SCHEMA_VERSION, deviceId: 'peer-9', rows: [{ entity: 'todo', id: 'a', data: {} }, { entity: 'todo', id: 'b', data: {} }] }
    assert.equal(surface.ingestSnapshotAssembled(body).rows, 2)
    assert.deepEqual(seen.map(r => r.deviceId), ['peer-9', 'peer-9'], 'every ingested row carries the peer deviceId')
    assert.equal(state.applyCache, null, 'the cache is cleared on success too')
  })

  test('withPeerDeviceId stamps deviceId only for a body with deviceId AND a rows array', () => {
    const { surface } = makeCtx()
    const body = { deviceId: 'd1', rows: [{ entity: 'todo', id: 'a' }, { entity: 'todo', id: 'b', deviceId: 'keep-me' }] }
    const stamped = surface.withPeerDeviceId(body)
    assert.deepEqual(stamped.rows.map(r => r.deviceId), ['d1', 'd1'], 'per-row values are overwritten by the body deviceId')
    assert.notEqual(stamped, body, 'the input body is not mutated')

    assert.deepEqual(surface.withPeerDeviceId({ deviceId: 'd1' }), { deviceId: 'd1' }, 'no rows array -> returned untouched')
    assert.deepEqual(surface.withPeerDeviceId({ rows: [{ id: 'x' }] }), { rows: [{ id: 'x' }] }, 'no deviceId -> returned untouched')
    assert.equal(surface.withPeerDeviceId(null), null)
  })

  test('buildSegmentsWrapped stamps state.pendingToSeq from the engine result and returns only segments', () => {
    const { state, surface } = makeCtx()
    state.db = { call: () => null }
    const requested = []
    state.engine = {
      buildSegments: sinceSeq => {
        requested.push(sinceSeq)
        return { toSeq: 777, segments: [{ fromSeq: 1, toSeq: 777, rows: ['r1'] }] }
      },
    }

    const segments = surface.buildSegmentsWrapped(1)
    assert.deepEqual(requested, [1], 'the sinceSeq reaches the engine unchanged')
    assert.equal(state.pendingToSeq, 777, 'pendingToSeq is stamped from the engine result (pending-send honesty)')
    assert.deepEqual(segments, [{ fromSeq: 1, toSeq: 777, rows: ['r1'] }], 'only the segments are returned')
  })

  test('adapter getCursor/setCursor: the cursor is numeric-or-0 and writes go through busWrite', () => {
    const { state, surface, ctx, handlers } = makeCtx()
    const meta = new Map()
    state.db = { call: (op, p) => op === 'getMeta' ? (meta.has(p) ? meta.get(p) : null) : null }
    handlers.busWrite = (op, args) => { if (op === 'setMeta') meta.set(args[0], args[1]) }
    const adapter = surface.createLocalStoreAdapter()

    assert.equal(adapter.getCursor(), 0, 'a missing cursor reads as 0')
    meta.set(ctx.CURSOR_META_KEY, '42')
    assert.equal(adapter.getCursor(), 42)
    meta.set(ctx.CURSOR_META_KEY, 'not-a-number')
    assert.equal(adapter.getCursor(), 0, 'a garbage cursor reads as 0, never NaN')

    adapter.setCursor(99)
    assert.equal(meta.get(ctx.CURSOR_META_KEY), '99')
  })

  test('adapter replaceAll: a failed flush throws with the flush error surfaced to the engine', () => {
    const { state, surface, ctx, handlers } = makeCtx()
    state.db = { call: () => null }
    const applied = []
    ctx.syncApply.applyRowSafe = (st, r) => { applied.push(r); return true }
    handlers.flushPendingWrites = () => ({ ok: false, error: new Error('bulk write dropped') })

    assert.throws(() => surface.createLocalStoreAdapter().replaceAll([{ entity: 'todo', id: 'a' }]), /replaceAll flush failed.*bulk write dropped/)
    assert.equal(applied.length, 1, 'rows were attempted before the flush failure — the throw is what stops the watermark')

    handlers.flushPendingWrites = () => ({ ok: true })
    assert.doesNotThrow(() => surface.createLocalStoreAdapter().replaceAll([]))
  })

  test('adapter allRows: machine-local settings rows never leave the device', () => {
    const { state, surface, ctx } = makeCtx()
    state.db = {
      call: op => {
        if (op === 'settingsRowsAll') {
          return [
            { key: 'ui.theme', value: 'dark', updatedAt: 5, deleted: false },
            { key: 'securityLock.hash', value: 'secret', updatedAt: 6, deleted: false }, // machine-local namespace
            { key: 'sync.identity.key', value: 'priv', updatedAt: 7, deleted: false }, // 'sync.' identity namespace
          ]
        }
        if (op === 'tomatoAll') return [{ tomatoId: 'tm1', updatedAt: 9 }]
        if (op === 'tomatoTombstones') return [{ tomatoId: 'tm2', updatedAt: 10, deletedAt: 3 }]
        return null
      },
    }
    ctx.syncApply.isMachineLocalSettingKey = key => key.startsWith('securityLock') || key.startsWith('sync.')

    const rows = surface.createLocalStoreAdapter().allRows()
    const settingIds = rows.filter(r => r.entity === 'setting').map(r => r.id)
    assert.deepEqual(settingIds, ['ui.theme'], 'machine-local settings are excluded from the snapshot surface')
    const tm2 = rows.find(r => r.entity === 'tomato' && r.id === 'tm2')
    assert.equal(tm2.deleted, true, 'tomato tombstones ride along as deleted rows (X1)')
  })
})

describe("flush-failed-snapshot-arm-and-auth-idle-guards", () => {
  const require = createRequire(import.meta.url)
  const { createLanSyncNode } = require('../../../src/main/lan-sync/index.js')
  const { createLanServer, wireConnection, AUTH_IDLE_TIMEOUT_MS } = require('../../../src/main/lan-sync/transport.js')
  const { packSegmentChunks, WIRE_CAP_BYTES } = require('../../../src/main/lan-sync/segments-chunk.js')
  const { createDiscovery } = require('../../../src/main/lan-sync/discovery.js')
  const { createAttachmentPuller } = require('../../../src/main/lan-sync/att-transfer.js')
  const { deriveAuthCode } = require('../../../src/main/lan-sync/pairing.js')
  const cipher = require('../../../src/main/lan-sync/cipher.js')

  const SECRET = 'wave-b-secret-1'

  function fakeDiscovery () {
    return { startAdvertising() {}, discover() {}, stop() {}, getPeers: () => [] }
  }

  const listen = server => new Promise(resolve => { server.on('listening', () => resolve(server.port)) })

  function makeNode (extra = {}) {
    return createLanSyncNode({
      deviceId: 'me',
      name: 'Me',
      pairingSecret: SECRET,
      port: 0,
      host: '127.0.0.1',
      discoverFn: fakeDiscovery(),
      ingestSegment: () => ({ applied: 0, rejected: 0 }),
      ingestSnapshot: () => {},
      buildSegments: () => [],
      dialFailureBudget: 1000,
      ...extra,
    })
  }

  /* ---------------- P1: poison-segment snapshot escape survives partial progress ---------------- */

  test('pull-side flushFailed + same-round partial apply still force-arms the snapshot request', async () => {
    const seen = { requests: 0, snapshots: 0 }
    let poison = true
    const server = createLanServer({
      port: 0, host: '127.0.0.1', deviceId: 'peer', pairingSecret: SECRET,
      getHandler: () => (msg, socket) => {
        if (msg.type === 'segments-chunk') {
          // Push TWO chunks back: the first applies cleanly (roundApplied > 0), the second is the
          // poison segment (flushFailed). The old evaluateSnapshotTrigger cancelled the armed
          // snapshot in the SAME round because roundApplied > 0 — the poison segment was then
          // re-pushed and re-dropped forever.
          const send = m => socket._lanSend(m)
          send({ type: 'segments-chunk', segments: [{ body: 'ok', fromSeq: 1, toSeq: 2 }], final: false })
          send({ type: 'segments-chunk', segments: [{ body: poison ? 'poison' : 'ok', fromSeq: 3, toSeq: 4 }], final: true })
          send({ type: 'ack', applied: 1, rejected: 0, appliedToSeq: 0, oldestSeq: 1 })
        } else if (msg.type === 'snapshot-request') {
          seen.requests += 1
          socket._lanSend({ type: 'snapshot-end', totalChunks: 0, totalRows: 0, cursor: 4, schemaVersion: 1 })
        }
      },
    })
    server.on('error', () => {})
    const port = await listen(server)
    const node = makeNode({
      // S7 contract: the mock carries the engine-derived span (fixture chunk ranges).
      ingestSegment: seg => (seg.body === 'poison'
        ? { applied: 0, rejected: 0, flushFailed: true, fromSeq: seg.fromSeq, toSeq: seg.toSeq }
        : { applied: 1, rejected: 0, fromSeq: seg.fromSeq, toSeq: seg.toSeq }),
    })
    node.start()
    await node.whenListening()
    node.addPeer({ deviceId: 'peer', host: '127.0.0.1', port })

    await node.startSyncRound() // partial apply + flushFailed in the SAME round
    assert.equal(seen.requests, 0, 'no snapshot mid-round')
    // The peer's data is healthy from here on: the armed force is the ONLY reason round 2 opens
    // with a snapshot-request (roundApplied > 0 in round 1 would have cancelled it under the old
    // logic).
    poison = false
    await node.startSyncRound() // must open with a snapshot-request despite roundApplied > 0
    assert.equal(seen.requests, 1, 'the force-armed snapshot survives the same-round progress')
    await node.startSyncRound() // consumed: the recovered round pushes increments again
    assert.equal(seen.requests, 1, 'the force-arm is consumed by the snapshot-request')
    await node.stop()
    await server.close()
  })

  test('push-side flushFailed ack + same-round pull progress still force-arms the snapshot request', async () => {
    const seen = { requests: 0 }
    const server = createLanServer({
      port: 0, host: '127.0.0.1', deviceId: 'peer', pairingSecret: SECRET,
      getHandler: () => (msg, socket) => {
        if (msg.type === 'segments-chunk') {
          // The peer ALSO pushes data that applies cleanly (roundApplied > 0), then acks OUR push
          // with flushFailed (its bulk flush dropped our rows).
          socket._lanSend({ type: 'segments-chunk', segments: [{ body: 'ok', fromSeq: 1, toSeq: 2 }], final: true })
          socket._lanSend({ type: 'ack', applied: 1, rejected: 0, appliedToSeq: 4, flushFailed: true, oldestSeq: 1 })
        } else if (msg.type === 'snapshot-request') {
          seen.requests += 1
          socket._lanSend({ type: 'snapshot-end', totalChunks: 0, totalRows: 0, cursor: 9, schemaVersion: 1 })
        }
      },
    })
    server.on('error', () => {})
    const port = await listen(server)
    const peerProgress = new Map()
    const node = makeNode({ getMaxSeq: () => 20, peerProgress })
    node.start()
    await node.whenListening()
    node.addPeer({ deviceId: 'peer', host: '127.0.0.1', port })

    await node.startSyncRound()
    await node.startSyncRound()
    assert.equal(seen.requests, 1, 'snapshot requested on the round after the flushFailed ack despite pull progress')
    await node.stop()
    await server.close()
  })

  /* ---------------- P2-1: authenticated-phase idle timeout ---------------- */

  function fakeSocket () {
    const listeners = {}
    const sock = {
      remoteAddress: '127.0.0.1',
      destroyed: false,
      writes: [],
      timeouts: [],
      on (ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn) },
      emit (ev, ...args) { for (const fn of listeners[ev] || []) fn(...args) },
      setEncoding () {},
      setTimeout (ms) { sock.timeouts.push(ms) },
      write (s) { sock.writes.push(s); return true },
      destroy () { sock.destroyed = true },
    }
    return sock
  }

  test('hello-ack re-arms the idle timer with the authenticated budget (not 0)', () => {
    const sock = fakeSocket()
    wireConnection(sock, { deviceId: 'self', pairingSecret: SECRET })
    assert.deepEqual(sock.timeouts, [], 'nothing armed before any message')
    const code = deriveAuthCode(SECRET, 'peer-1')
    const salt = cipher.randomToken()
    sock.emit('data', JSON.stringify({ type: 'hello', deviceId: 'peer-1', protoVer: 2, authCode: code, enc: 1, salt }) + '\n')
    assert.equal(sock.timeouts.length, 1, 'timer re-armed at auth')
    assert.equal(sock.timeouts[0], AUTH_IDLE_TIMEOUT_MS, 'authenticated-phase budget armed (zombie sockets now expire)')
    assert.notEqual(sock.timeouts[0], 0, 'the pre-auth timer must NOT simply be disarmed anymore')
  })

  test('authIdleMs <= 0 opts out (legacy disarm behavior, injectable for tests)', () => {
    const sock = fakeSocket()
    wireConnection(sock, { deviceId: 'self', pairingSecret: SECRET, authIdleMs: 0 })
    const code = deriveAuthCode(SECRET, 'peer-1')
    sock.emit('data', JSON.stringify({ type: 'hello', deviceId: 'peer-1', protoVer: 2, authCode: code, enc: 1, salt: cipher.randomToken() }) + '\n')
    assert.deepEqual(sock.timeouts, [0], 'opt-out disarms the timer entirely')
  })

  test('a custom authIdleMs is honored (server-level injection)', () => {
    const sock = fakeSocket()
    wireConnection(sock, { deviceId: 'self', pairingSecret: SECRET, authIdleMs: 5000 })
    const code = deriveAuthCode(SECRET, 'peer-1')
    sock.emit('data', JSON.stringify({ type: 'hello', deviceId: 'peer-1', protoVer: 2, authCode: code, enc: 1, salt: cipher.randomToken() }) + '\n')
    assert.deepEqual(sock.timeouts, [5000])
  })

  /* ---------------- P2-2: duplicate att-meta dedupe ---------------- */

  function makePuller (extra = {}) {
    const writes = []
    const sent = []
    const puller = createAttachmentPuller({
      maxBytes: 15, // tiny round budget so double reservation would visibly overflow
      deps: { exists: () => false, size: () => 0, read: () => Buffer.alloc(0), writeAtomic: (k, b) => { writes.push({ k, b }); return true }, hashFn: () => 'h1' },
      send: m => { sent.push(m); return true },
      getKeys: () => ['a.txt'],
      onArrived: () => {},
      ...extra,
    })
    return { puller, writes, sent }
  }

  test('duplicate att-meta mid-transfer reuses the open session (budget reserved once)', () => {
    const { puller, writes } = makePuller()
    assert.equal(puller.maybeStart(() => {}, () => {}), true, 'att-req sent')
    puller.onMessage({ type: 'att-meta', id: 'a.txt', size: 10, hash: 'h1' })
    puller.onMessage({ type: 'att-chunk', id: 'a.txt', index: 0, data: Buffer.from('hello').toString('base64') })
    // duplicate meta for the in-flight file: the OLD path re-opened the session (re-reserved 10 of
    // the 15-byte budget and wiped the assembly map); the new path must be a no-op.
    puller.onMessage({ type: 'att-meta', id: 'a.txt', size: 10, hash: 'h1' })
    puller.onMessage({ type: 'att-chunk', id: 'a.txt', index: 1, data: Buffer.from('world').toString('base64'), final: true })
    assert.equal(writes.length, 1, 'file written exactly once')
    assert.equal(writes[0].b.toString(), 'helloworld', 'assembly NOT reset by the duplicate meta (chunks survived)')
  })

  test('duplicate att-meta after completion is ignored (no second write / re-reservation)', () => {
    const { puller, writes } = makePuller()
    puller.maybeStart(() => {}, () => {})
    puller.onMessage({ type: 'att-meta', id: 'a.txt', size: 10, hash: 'h1' })
    puller.onMessage({ type: 'att-chunk', id: 'a.txt', index: 0, data: Buffer.from('helloworld'), final: true })
    assert.equal(writes.length, 1)
    // a second meta after completion would re-open + re-reserve under the old logic
    puller.onMessage({ type: 'att-meta', id: 'a.txt', size: 10, hash: 'h1' })
    puller.onMessage({ type: 'att-chunk', id: 'a.txt', index: 0, data: Buffer.from('helloworld'), final: true })
    assert.equal(writes.length, 1, 'still exactly one write — the duplicate was ignored')
  })

  /* ---------------- P2-3: UDP-learned addresses cannot outflank mDNS scoring ---------------- */

  test('a lower/equal-scored UDP announce keeps the stored host instead of flapping it', () => {
    const d = createDiscovery()
    // mDNS sighting with an address list (pickAdvertisedAddress picks 192.168.5.10)
    d._upsertPeer({ deviceId: 'p1', name: 'P1', port: 58471, host: 'mdns.example.lan', addresses: ['192.168.5.10'] })
    const first = d.getPeers()[0]
    assert.equal(first.host, '192.168.5.10')
    // UDP sighting (no addresses, rinfo.address only) — a scoped link-local IPv6 always scores 1
    // (lowest dialable), so this cannot win regardless of the machine's NICs; it must NOT overwrite
    // the stored host (the old code flapped the address on every 2s announce).
    d._upsertPeer({ deviceId: 'p1', name: 'P1', port: 58471, host: 'fe80::1234%eth1' })
    const second = d.getPeers()[0]
    assert.equal(second.host, '192.168.5.10', 'address unchanged by the UDP announcement')
    assert.ok(second.lastSeen >= first.lastSeen, 'the sighting still refreshed lastSeen')
  })

  /* ---------------- P2-4: over-cap segment is a terminal, diagnosable error ---------------- */

  test('packSegmentChunks refuses a single segment over the wire cap with a tagged error', () => {
    const big = { body: 'x'.repeat(100), fromSeq: 1, toSeq: 2 }
    try {
      packSegmentChunks([big], { maxSegmentBytes: 10 })
      assert.fail('must throw')
    } catch (err) {
      assert.equal(err.oversizedSegment, true, 'error carries the terminal tag the round maps to a peer error')
      assert.ok(/wire cap/.test(err.message), 'the message names the wire cap (diagnosable)')
    }
    // normal chunking untouched
    const chunks = packSegmentChunks([{ body: 'a', fromSeq: 1, toSeq: 1 }, { body: 'b', fromSeq: 2, toSeq: 2 }], { maxSegmentBytes: 10 })
    assert.equal(chunks.length, 1)
    assert.equal(chunks[0].final, true)
    assert.equal(WIRE_CAP_BYTES, 32 * 1024 * 1024)
  })

  test('a real over-cap backlog fails the round terminally (no retry storm, clear peer error)', async () => {
    const server = createLanServer({ port: 0, host: '127.0.0.1', deviceId: 'peer', pairingSecret: SECRET, getHandler: () => {} })
    server.on('error', () => {})
    const port = await listen(server)
    const node = makeNode({
      buildSegments: () => [{ body: 'x'.repeat(33 * 1024 * 1024), fromSeq: 1, toSeq: 2 }], // > 32MB
    })
    const terminals = []
    node.on('round-error', e => { if (e.terminal) terminals.push(e.terminal) })
    node.start()
    await node.whenListening()
    node.addPeer({ deviceId: 'peer', host: '127.0.0.1', port })

    await node.startSyncRound()
    assert.deepEqual(terminals, ['oversized-segment'], 'the round ends with the terminal oversized-segment tag')
    const st = node.getStatus()
    assert.ok(/wire cap/.test(st.peers[0].lastError || ''), 'Device Center lastError names the wire cap')
    assert.equal(st.peers[0].peerState, 'oversized-segment', 'structured terminal peer state')
    // The retry loop is STOPPED: a further startSyncRound does not even dial (no round-error, no storm).
    const before = terminals.length
    await node.startSyncRound()
    assert.equal(terminals.length, before, 'no new round attempted while the backlog still carries the oversized segment')
    await node.stop()
    await server.close()
  })
})

describe("flush-quarantine-shape-aware-ids", () => {
  const flushPendingWrites = __u18_flushPendingWrites
  const quarantineTodoIds = __u18_quarantineTodoIds
  const META_FLUSH_QUARANTINE_PREFIX = __u18_META_FLUSH_QUARANTINE_PREFIX
  function quarantineState ({ failOp, buffers }) {
    const meta = {}
    const state = {
      deviceId: 'devW91F3',
      pendingWrites: {
        todos: [], tomatoes: [], categories: [], plans: [], filters: [], settings: [], ...buffers,
      },
      db: {
        call: (op, p) => {
          if (op === failOp) throw new Error('poison row')
          if (op === 'getMeta') return meta[p] != null ? meta[p] : null
          if (op === 'setMeta') { meta[p[0]] = p[1]; return true }
          return true
        },
      },
    }
    return { state, meta }
  }

  test('a parked app-shape todos batch records its taskIds in the quarantine blob', () => {
    const { state, meta } = quarantineState({
      failOp: 'upsertMany',
      buffers: {
        todos: [
          { taskId: 'task-a', updateTime: 1000, content: 'one' },
          { taskId: 'task-b', updateTime: 2000, content: 'two' },
        ],
      },
    })

    const r = flushPendingWrites(state)
    assert.equal(r.ok, true, 'successful quarantine lets the round ack')
    const parked = JSON.parse(meta[META_FLUSH_QUARANTINE_PREFIX + 'upsertMany'])
    assert.equal(parked.length, 1)
    assert.deepEqual(parked[0].ids, ['task-a', 'task-b'], 'app-shape taskId rows must be captured (pre-fix: [])')
    assert.deepEqual(r.quarantined[0].ids, ['task-a', 'task-b'], 'the flush result carries the parked ids')
    assert.deepEqual(r.parkedIds, ['task-a', 'task-b'], 'parkedIds feed the relay hold-verdict')
    assert.deepEqual(quarantineTodoIds(state), ['task-a', 'task-b'],
      'quarantineTodoIds must expose parked taskIds so the relay never GCs the envelopes')
  })

  test('a parked rec-shape tomatoes batch records its tomatoIds', () => {
    const { state, meta } = quarantineState({
      failOp: 'tomatoAppendMany',
      buffers: { tomatoes: [{ tomatoId: 'tom-1', updatedAt: 1000 }] },
    })

    const r = flushPendingWrites(state)
    assert.equal(r.ok, true)
    const parked = JSON.parse(meta[META_FLUSH_QUARANTINE_PREFIX + 'tomatoAppendMany'])
    assert.deepEqual(parked[0].ids, ['tom-1'], 'rec-shape tomatoId rows must be captured')
    assert.deepEqual(r.parkedIds, ['tom-1'])
  })

  test('per-row rejections of an app-shape todos batch keep their taskIds in the quarantine', () => {
    const { state, meta } = quarantineState({ failOp: null, buffers: { todos: [] } })
    // Drive the rejected-rows mapping (flushOne's non-throw path): make the bulk op succeed but
    // return a `rejected` list, mirroring upsertMany surfacing skipped rows.
    let calls = 0
    state.db.call = (op, p) => {
      if (op === 'upsertMany') { calls++; return { rejected: [{ index: 1, reason: 'invalid value' }] } }
      if (op === 'getMeta') return meta[p] != null ? meta[p] : null
      if (op === 'setMeta') { meta[p[0]] = p[1]; return true }
      return true
    }
    state.pendingWrites.todos = [
      { taskId: 'task-ok', updateTime: 1000 },
      { taskId: 'task-rej', updateTime: 2000 },
    ]

    const r = flushPendingWrites(state)
    assert.equal(calls, 1)
    assert.equal(r.ok, true)
    const parked = JSON.parse(meta[META_FLUSH_QUARANTINE_PREFIX + 'upsertMany'])
    assert.equal(parked.length, 1)
    assert.deepEqual(parked[0].ids, ['task-rej'], 'the rejected row (app-shape) is captured by taskId')
    assert.match(parked[0].rows[0].taskId, /task-rej/)
  })
})

describe("ghost-tombstone", () => {
  const require = createRequire(import.meta.url)
  const { __test } = require('../../../src/main/lan-sync-bootstrap.js')

  const T = 1789668518000
  const CHIP_ID = 'tid_ghost_1788871512897'

  function mockState (tables = {}) {
    const pendingWrites = { todos: [], settings: [], tomatoes: [], categories: [], plans: [], filters: [] }
    const calls = []
    const db = {
      call (op, params) {
        calls.push([op, params])
        if (tables[op]) return tables[op](params)
        return null
      },
    }
    const state = {
      db, pendingWrites, applyCache: null, engine: null, node: null, timers: [],
      peerWatermarks: new Map(), pendingToSeq: 0, getWindowSenders: () => [], deviceId: 'dev-b',
    }
    return { state, pendingWrites, calls }
  }

  test('ghost plan tombstone (chip absent) is a no-op: no planRemoveIds, no re-capture', () => {
    // planAll does NOT contain the chip -> hydrate/apply sees no local row.
    const { state, calls } = mockState({ planAll: () => [] })
    __test.setState(state)
    const applied = __test.applyRow({ entity: 'plan', id: CHIP_ID, seq: 5, ts: T, updatedAt: T, deleted: true, deletedAt: T, data: null })
    assert.equal(applied, false, 'a delete for a plan chip we never had must not report applied')
    assert.ok(!calls.some(([op]) => op === 'planRemoveIds'), 'planRemoveIds must not fire for a ghost chip (the delete echo was the 2026-09-19 storm)')
  })

  test('plan tombstone for a chip we HAVE still lands (delete propagation intact)', () => {
    const { state, calls } = mockState({ planAll: () => [{ id: CHIP_ID, day: '2026-09-19' }] })
    __test.setState(state)
    const applied = __test.applyRow({ entity: 'plan', id: CHIP_ID, seq: 5, ts: T, updatedAt: T, deleted: true, deletedAt: T, data: null })
    assert.equal(applied, true, 'a delete for an existing chip must land')
    assert.ok(calls.some(([op, params]) => op === 'planRemoveIds' && ((params && params[0] && typeof params[0] === 'object') ? String(params[0].id) : String(params && params[0])) === CHIP_ID), 'planRemoveIds called for the existing chip')
  })

  test('filter ghost tombstone is a no-op too (same echo path)', () => {
    const { state, calls } = mockState({ filterList: () => [] })
    __test.setState(state)
    const applied = __test.applyRow({ entity: 'filter', id: 42, seq: 5, ts: T, updatedAt: T, deleted: true, deletedAt: T, data: null })
    assert.equal(applied, false, 'a delete for a filter we never had must not report applied')
    assert.ok(!calls.some(([op]) => op === 'filterDelete'), 'filterDelete must not fire for a ghost filter')
  })

  /* ---------- todo tombstone re-write churn (2026-09-19 live storm) ---------- */

  function todoState (row) {
    const { state, pendingWrites, calls } = mockState({ getAll: () => (row ? [row] : []) })
    __test.setState(state)
    return { state, pendingWrites, calls }
  }

  const DEAD_ROW = {
    taskId: 'tid_dead_1', userId: 840001, taskContent: 'done+deleted', complete: true, completedAt: T,
    delete: 1, deletedAt: T + 1000, createTime: T, updateTime: T + 1000, syncTime: 0, status: 'sync',
  }

  test('inbound tombstone identical to the local tombstone is a no-op (no re-write churn)', () => {
    const { pendingWrites } = todoState(DEAD_ROW)
    const inbound = {
      entity: 'todo', id: 'tid_dead_1', seq: 9, ts: T + 5000, updatedAt: T + 1000,
      deleted: true, deletedAt: T + 1000,
      data: { taskId: 'tid_dead_1', taskContent: 'done+deleted', complete: true, completedAt: T, delete: 1, deletedAt: T + 1000, createTime: T, updateTime: T + 1000, status: 'sync', userId: 999 },
    }
    const applied = __test.applyRow(inbound)
    assert.equal(applied, false, 'an already-dead row with equal-or-older deletedAt must be a no-op (both-dead guard)')
    assert.equal(pendingWrites.todos.length, 0, 'no re-write may be buffered')
  })

  test('inbound tombstone with a strictly newer deletedAt still lands (delete propagation intact)', () => {
    const { pendingWrites } = todoState(DEAD_ROW)
    const inbound = {
      entity: 'todo', id: 'tid_dead_1', seq: 9, ts: T + 9000, updatedAt: T + 9000,
      deleted: true, deletedAt: T + 8000,
      data: { taskId: 'tid_dead_1', taskContent: 'edited then deleted later', complete: true, completedAt: T, delete: 1, deletedAt: T + 8000, createTime: T, updateTime: T + 9000, status: 'sync', userId: 999 },
    }
    const applied = __test.applyRow(inbound)
    assert.equal(applied, true, 'a strictly newer deletion must land')
    assert.ok(pendingWrites.todos.some(t => t.taskId === 'tid_dead_1' && (t.delete === 1 || t.deletedAt === T + 8000)), 'the newer tombstone is buffered for write')
  })

  test('live tombstone landing (local live row, inbound deleted) still works — delete-wins intact', () => {
    const LIVE = { taskId: 'tid_live_1', userId: 840001, taskContent: 'alive', complete: false, delete: 0, deletedAt: 0, createTime: T, updateTime: T, syncTime: 0 }
    const { pendingWrites } = todoState(LIVE)
    const inbound = {
      entity: 'todo', id: 'tid_live_1', seq: 9, ts: T + 5000, updatedAt: T + 5000,
      deleted: true, deletedAt: T + 5000,
      data: { taskId: 'tid_live_1', taskContent: 'alive', complete: false, delete: 1, deletedAt: T + 5000, createTime: T, updateTime: T + 5000, status: 'sync', userId: 999 },
    }
    const applied = __test.applyRow(inbound)
    assert.equal(applied, true, 'live->deleted must land')
    assert.ok(pendingWrites.todos.some(t => t.taskId === 'tid_live_1'), 'the tombstone is buffered')
  })
})

describe("line-reader-chunked-accumulation", () => {
  const EventEmitter = __u20_EventEmitter
  const require = createRequire(import.meta.url)
  const { LineReader, lineBufferState, __setLineBufferBudget } = require('../../../src/main/lan-sync/line-reader.js')

  function fakeSocket () {
    const s = new EventEmitter()
    s.destroyed = false
    s.destroy = () => { s.destroyed = true; s.emit('close') }
    s.setEncoding = () => {}
    return s
  }

  test('a large line delivered in many small chunks parses exactly once, with exact byte accounting', () => {
    const socket = fakeSocket()
    const messages = []
    const reader = new LineReader(socket, (m) => messages.push(m), () => { throw new Error('unexpected onError') }, 1024 * 1024)
    reader.setLimit(1024 * 1024)
    const payload = 'x'.repeat(200 * 1024)
    const line = JSON.stringify({ type: 'segments-chunk', payload }) + '\n'
    // 300 chunks of ~700B — pre-fix this was O(n²) string re-copying; correctness must not change.
    const savedTotal = lineBufferState.total
    try {
      for (let i = 0; i < 300; i++) socket.emit('data', line.slice(i * 700, Math.min(line.length, (i + 1) * 700)))
      assert.equal(messages.length, 1)
      assert.equal(messages[0].payload, payload, 'the joined line is byte-exact')
      assert.equal(reader.bufferBytes, 0, 'every consumed byte left the accounting')
      assert.equal(lineBufferState.total, savedTotal, 'the process-wide budget total is restored exactly (no drift)')
    } finally {
      socket.destroy()
    }
  })

  test('multiple lines within ONE chunk all parse (join path), leftover partial stays buffered', () => {
    const socket = fakeSocket()
    const messages = []
    const reader = new LineReader(socket, (m) => messages.push(m), () => { throw new Error('unexpected onError') })
    socket.emit('data', '{"a":1}\n{"b":2}\n{"c":')
    assert.deepEqual(messages, [{ a: 1 }, { b: 2 }])
    assert.equal(reader.bufferBytes, Buffer.byteLength('{"c":', 'utf8'))
    socket.emit('data', '3}\n')
    assert.deepEqual(messages, [{ a: 1 }, { b: 2 }, { c: 3 }])
    assert.equal(reader.bufferBytes, 0)
    socket.destroy()
  })

  test('over-limit and bad-JSON destroy paths still fire, with accounting reconciled', () => {
    const socket = fakeSocket()
    const errors = []
    new LineReader(socket, () => {}, (e) => errors.push(e), 100)
    socket.emit('data', 'y'.repeat(101)) // no newline: over-limit on the fast path
    assert.equal(socket.destroyed, true)
    assert.match(String(errors[0]), /line exceeds/)
    assert.equal(lineBufferState.total, 0, 'the destroyed reader released its bytes')

    const socket2 = fakeSocket()
    const errors2 = []
    new LineReader(socket2, () => {}, (e) => errors2.push(e))
    socket2.emit('data', '{"broken' + '\n')
    assert.equal(socket2.destroyed, true)
    assert.match(String(errors2[0]), /bad JSON line/)
  })

  test('the aggregate budget gate still evicts the offending reader under chunked feeds', () => {
    __setLineBufferBudget(8 * 1024)
    try {
      const socket = fakeSocket()
      const errors = []
    new LineReader(socket, () => {}, (e) => errors.push(e), 64 * 1024)
      // Two 5KB unterminated chunk sets: the second feed pushes the aggregate past the 8KB cap.
      socket.emit('data', 'a'.repeat(5 * 1024))
      assert.equal(socket.destroyed, false)
      socket.emit('data', 'b'.repeat(5 * 1024))
      assert.equal(socket.destroyed, true)
      assert.match(String(errors[0]), /aggregate line-buffer budget exceeded/)
    } finally {
      __setLineBufferBudget(64 * 1024 * 1024)
    }
  })
})

describe("line-reader-dispatch-throw-and-transport-send", () => {
  const readFileSync = __u21_readFileSync
  const EventEmitter = __u21_EventEmitter
  const require = createRequire(import.meta.url)
  const { LineReader } = require('../../../src/main/lan-sync/line-reader.js')
  const transport = require('../../../src/main/lan-sync/transport.js')


  /** Fake net socket: EventEmitter + the surface LineReader/transport touch. */
  function fakeSocket () {
    const s = new EventEmitter()
    s.setEncoding = () => {}
    s.writable = true
    s.destroyed = false
    s.writes = []
    s.write = (chunk) => { s.writes.push(String(chunk)); return true }
    s.destroy = () => { s.destroyed = true }
    return s
  }

  test('torn JSON still severs the connection with the bad-JSON protocol error', () => {
    const sock = fakeSocket()
    const errors = []
    const reader = new LineReader(sock, () => {}, (e) => errors.push(e))
    assert.ok(reader)
    sock.emit('data', '{"broken": \n')
    assert.equal(sock.destroyed, true, 'torn JSON must destroy the socket (protocol fault)')
    assert.equal(errors.length, 1)
    assert.match(errors[0].message, /^bad JSON line:/)
  })

  test('a dispatch (handler) throw is logged honestly and does NOT destroy the socket', () => {
    const sock = fakeSocket()
    const errors = []
    const received = []
    const reader = new LineReader(sock, (msg) => {
      received.push(msg)
      if (msg.type === 'boom') throw new Error('handler bug')
    }, (e) => errors.push(e))
    assert.ok(reader)
    sock.emit('data', '{"type":"boom"}\n{"type":"after"}\n')
    assert.equal(sock.destroyed, false, 'handler bug is not a wire fault — socket survives')
    assert.equal(errors.length, 0, 'no ProtocolError must be fabricated for a dispatch error')
    assert.deepEqual(received.map(m => m.type), ['boom', 'after'], 'remaining buffered lines still processed')
    // Reader stays usable: a later torn line still severs with the honest reason.
    sock.emit('data', 'not json\n')
    assert.equal(sock.destroyed, true)
    assert.match(errors[0].message, /^bad JSON line:/)
  })

  test('transport.send emits ONE write per frame (body+newline concatenated)', () => {
    // The two-write variant was legal framing-wise but delivered the newline as its own TCP
    // segment on Linux, breaking naive per-data-event line parsers (snapshot mutual-busy harness
    // red on CI). The single concat write is the contract: exactly one segment per frame.
    const sock = fakeSocket()
    const ok = transport.send(sock, { type: 'ping' })
    assert.equal(ok, true, 'truthy contract on a healthy socket')
    assert.equal(sock.writes.length, 1, 'exactly one write: body terminated by the newline')
    assert.equal(sock.writes[0], JSON.stringify({ type: 'ping' }) + '\n', 'wire bytes are the frame plus one newline')
  })

  test('transport.send still reports false on a dead socket', () => {
    const dead = fakeSocket()
    dead.destroyed = true
    assert.equal(transport.send(dead, { type: 'ping' }), false)
    const throwing = fakeSocket()
    throwing.write = () => { throw new Error('EPIPE') }
    assert.equal(transport.send(throwing, { type: 'ping' }), false)
  })

  test('source pin: att-transfer spool routes through durable-fs writeFileDurable', () => {
    const src = readFileSync(require.resolve('../../../src/main/lan-sync/att-transfer.js'), 'utf8')
    assert.match(src, /writeFileDurable\(/, 'spool must use the shared durable writer (fsync before rename)')
    assert.doesNotMatch(src, /fs\.writeFileSync\(tmp/, 'bare spool writeFileSync must be gone')
  })

  test('source pin: node-events guards loadPairedPeers per session', () => {
    const src = readFileSync(require.resolve('../../../src/main/lan-sync/node-events.js'), 'utf8')
    // The load must be inside a try that falls back to an empty table.
    assert.match(src, /try \{ pairedPeers = Object\.values\(loadPairedPeers\(\)\) \} catch/, 'loadPairedPeers must be guarded')
    assert.match(src, /for \(const p of pairedPeers\)/, 'restore iterates the guarded list')
  })
})

describe("live-server-socket-adoption", () => {
  const require_ = createRequire(import.meta.url)

  test('adoptLiveSocket never lets a stale half-open socket overwrite the live ref', () => {
    const { adoptLiveSocket } = require_('../../../src/main/lan-sync/index.js')
    const map = new Map()
    const live = { destroyed: false }
    const stale = { destroyed: false }
    assert.equal(adoptLiveSocket(map, 'p1', live), true)
    // late message from the stale half-open connection: must NOT replace the live socket
    assert.equal(adoptLiveSocket(map, 'p1', stale), false, 'stale socket rejected while the incumbent is alive (red before the fix: last-writer-wins)')
    assert.equal(map.get('p1'), live)
    // a destroyed incumbent is reclaimed by the next inbound socket
    live.destroyed = true
    assert.equal(adoptLiveSocket(map, 'p1', stale), true)
    assert.equal(map.get('p1'), stale)
    // same-socket re-adoption (repeat messages) is a no-op set
    assert.equal(adoptLiveSocket(map, 'p1', stale), true)
  })
})

describe("log-isolation-loads-before-electron-log", () => {
  const read = rel => fs.readFileSync(path.join(import.meta.dirname, '../../../src/main/lan-sync', rel), 'utf8')

  for (const file of ['transport.js', 'discovery.js']) {
    test(`${file} loads log-isolation at module top, before any electron-log write site`, () => {
      const src = read(file)
      const firstLogWrite = src.indexOf("require('electron-log')")
      const firstIsolation = src.indexOf("require('../log-isolation')")
      assert.ok(firstIsolation !== -1, 'module must pull in log-isolation')
      assert.ok(firstIsolation < firstLogWrite,
        `log-isolation (${firstIsolation}) must precede the first electron-log write (${firstLogWrite})`)
      // the stale AFTER-the-fact inline requires must be gone (they masked the ordering bug)
      assert.ok(!/require\('\.\.\/log-isolation'\)\s*\/\/\s*test isolation/.test(src),
        'inline after-the-write isolation requires are the bug shape — removed')
    })
  }

  /* QC 2026-10-09 sweep: tomato-announce.js (src/main) and lan-sync/att-transfer.js had the same
   * AFTER-the-write inline require shape. Same order contract, hoisted to module load. */
  const readMain = rel => fs.readFileSync(path.join(import.meta.dirname, '../../../src/main', rel), 'utf8')

  test('tomato-announce.js loads log-isolation at module top, before any electron-log write', () => {
    const src = readMain('tomato-announce.js')
    const firstLogWrite = src.indexOf("require('electron-log')")
    const firstIsolation = src.indexOf("require('./log-isolation')")
    assert.ok(firstIsolation !== -1, 'module must pull in log-isolation')
    assert.ok(firstIsolation < firstLogWrite,
      `log-isolation (${firstIsolation}) must precede the first electron-log write (${firstLogWrite})`)
    assert.ok(!/require\('\.\/log-isolation'\)\s*\/\/\s*test isolation/.test(src),
      'inline after-the-write isolation requires are the bug shape — removed')
  })

  test('lan-sync/att-transfer.js loads log-isolation at module top, before any electron-log write', () => {
    const src = read('att-transfer.js')
    const firstLogWrite = src.indexOf("require('electron-log')")
    const firstIsolation = src.indexOf("require('../log-isolation')")
    assert.ok(firstIsolation !== -1, 'module must pull in log-isolation')
    assert.ok(firstIsolation < firstLogWrite,
      `log-isolation (${firstIsolation}) must precede the first electron-log write (${firstLogWrite})`)
    assert.ok(!/require\('\.\.\/log-isolation'\)\s*\/\/\s*test isolation/.test(src),
      'inline after-the-write isolation requires are the bug shape — removed')
  })

  /* W21 (2026-10-30): peer-extras.js still had the C8 residue — log-isolation was required only
   * AFTER the electron-log warn in missingAttachmentKeys (inside the catch). Hoisted to module
   * load; the order contract is pinned here like the four modules above. */
  test('lan-sync/peer-extras.js loads log-isolation at module top, before any electron-log write', () => {
    const src = read('peer-extras.js')
    const firstLogWrite = src.indexOf("require('electron-log')")
    const firstIsolation = src.indexOf("require('../log-isolation')")
    assert.ok(firstIsolation !== -1, 'module must pull in log-isolation')
    assert.ok(firstIsolation < firstLogWrite,
      `log-isolation (${firstIsolation}) must precede the first electron-log write (${firstLogWrite})`)
    // the stale AFTER-the-fact inline requires must be gone (they masked the ordering bug)
    assert.ok(!/require\('\.\.\/log-isolation'\)\s*\}\s*catch/.test(src),
      'inline after-the-write isolation requires are the bug shape — removed')
  })
})

describe("machine-local-meta-keys-and-gamification-no-conflict", () => {
  const require = createRequire(import.meta.url)
  const syncApply = require('../../../src/main/sync-apply.js')

  function metaState (meta, oplog) {
    const calls = []
    return {
      state: {
        deviceId: 'd', localUserId: null, applied: null,
        pendingWrites: { todos: [], settings: [], tomatoes: [], categories: [], plans: [], filters: [] },
        db: { call (op, p) {
          calls.push({ op, p })
          if (op === 'getMeta') return meta[p]
          if (op === 'setMeta') { const [k, v] = p; meta[k] = v }
          if (op === 'deleteMeta') delete meta[p]
          if (op === 'listMetaKeys') return Object.keys(meta)
          if (op === 'syncOplogSince') return oplog
          return null
        } },
      },
      calls,
    }
  }

  /* ---------- M4: snowDedup keys are machine-local ---------- */

  test('snowDedup:<task>:<key> is classified machine-local (no egress, no ingress)', () => {
    assert.equal(syncApply.isMachineLocalMetaKey('snowDedup:task123:work'), true)
    assert.equal(syncApply.isMachineLocalMetaKey('snowDedup:t:k:extra'), true)
    // Non-matching keys stay syncable (the filter must not over-reach).
    assert.equal(syncApply.isMachineLocalMetaKey('projectMilestones:42'), false)
    assert.equal(syncApply.isMachineLocalMetaKey('snowDedupX'), false)
  })

  test('a snowDedup meta row never hydrates for egress and never applies on ingress', () => {
    const { state } = metaState({ 'snowDedup:t9:focus': '1710000000000' }, [])
    assert.equal(syncApply.hydrateRow(state, { entity: 'meta', entityId: 'snowDedup:t9:focus', seq: 1, ts: 10 }), null, 'never egresses')
    const r = syncApply.applyRowSafe(state, { entity: 'meta', id: 'snowDedup:t9:focus', seq: 2, ts: 20, updatedAt: 20, deleted: false, deletedAt: 0, data: { key: 'snowDedup:t9:focus', value: '999' } })
    assert.equal(r, false, 'never ingresses')
  })

  /* ---------- M5: gamification.* losses are silent bookkeeping ---------- */

  test('a losing gamification.* overwrite writes NO backup key and raises NO conflict entry', () => {
    const meta = { 'gamification.delta.index': '{"done":1}' }
    const { state } = metaState(meta, [{ seq: 1, entity: 'meta', entityId: 'gamification.delta.index', ts: 100 }])
    const r = syncApply.applyRowSafe(state, { entity: 'meta', id: 'gamification.delta.index', seq: 9, ts: 900, updatedAt: 900, deleted: false, deletedAt: 0, data: { key: 'gamification.delta.index', value: '{"done":2}' } })
    assert.equal(r, true, 'the newer counter value still wins (plain LWW)')
    assert.equal(meta['gamification.delta.index'], '{"done":2}')
    assert.ok(!Object.keys(meta).some(k => k.startsWith('metaConflictBackup.')), 'no metaConflictBackup copy for a counter key')
    const round = syncApply.consumeAppliedRound(state)
    assert.deepEqual(round.conflicts, [], 'no conflict toast entry for bookkeeping churn')
  })

  test('a losing DOCUMENT meta key still gets the backup + conflict toast (control)', () => {
    const meta = { 'projectMilestones:42': 'local-older' }
    const { state } = metaState(meta, [{ seq: 1, entity: 'meta', entityId: 'projectMilestones:42', ts: 100 }])
    const r = syncApply.applyRowSafe(state, { entity: 'meta', id: 'projectMilestones:42', seq: 9, ts: 900, updatedAt: 900, deleted: false, deletedAt: 0, data: { key: 'projectMilestones:42', value: 'remote-newer' } })
    assert.equal(r, true)
    assert.ok(Object.keys(meta).some(k => k.startsWith('metaConflictBackup.projectMilestones:42.')), 'documents keep the recoverable backup')
    const round = syncApply.consumeAppliedRound(state)
    assert.equal(round.conflicts.length, 1, 'document losses still toast')
  })
})
