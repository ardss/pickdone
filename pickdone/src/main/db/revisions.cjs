/* Sync v2 write-path integration (design doc docs/sync-v2-core-design.md step 3).
 * Records one immutable revision per successful write op into sync_revisions, behind
 * the settings flag sync.revisions.v2 (default OFF — v1 LAN sync keeps running until
 * the flag is flipped). Payload = the row content AT WRITE TIME, read in the same
 * call — never re-read later (that was the v1 oplog defect, P1-2).
 *
 * Causality: parents = [entity's current revision]. Remote-merge heads live in the
 * sync engine (causality/merge.mjs); the recorder only authors the local line.
 * Child-HLC > parent-HLC is guaranteed by receiving the parent stamp into the
 * persisted clock before every tick (spec §6 rule 2).
 *
 * DVV layer (S2, opt-in twice over): when BOTH sync.revisions.v2 and the sub-flag
 * sync.revisions.v2.dvv are on, every recorded revision also mints + persists a
 * dotted version vector (shared/sync-core/causality/dvv.mjs) into a SEPARATE side
 * table sync_revision_dvv — created lazily here, never in the migration ladder.
 * Flag-off footprint is ZERO: no table, no rows, no counter, byte-identical v8
 * schema behavior. Dots are minted with the same pure semantics as the in-memory
 * engine (mergeContexts/nextDvv); the per-device dot counter is persisted in the
 * SAME transaction as the dvv rows (crash can never orphan a dot) and re-loaded
 * with a belt-and-braces max-scan over the device's own persisted dots, so a
 * restart never reuses a counter (the HLC restore contract, mirrored for DVV).
 * Read side: exportToStore()/list() attach persisted dvv when the table exists;
 * rows without dvv (pre-DVV data) stay dvv-less → the engine's expand() returns
 * null → 'unknown' → the parent-graph ancestry fallback applies unchanged.
 *
 * Failure contract: mirrors appendOplog — a throw here must never fail an
 * already-committed business write; the caller wraps and reports.
 */

const { randomUUID } = require('node:crypto')
// W78: shared stored-deviceId unwrap (JSON-encoded '"<uuid>"' → bare id). rows.js is pure
// (no db handle) so this require cannot cycle.
const { coerceDeviceId } = require('./rows')
const { Hlc, cmpHlc } = require('../../../shared/sync-core/clock/hlc.mjs')
const { createEnvelope, hashPayload } = require('../../../shared/sync-core/revision/envelope.mjs')
const { mergeContexts, nextDvv } = require('../../../shared/sync-core/causality/dvv.mjs')
const { createRevisionStore, applyEnvelope } = require('../../../shared/sync-core/causality/merge.mjs')

const FLAG_KEY = 'sync.revisions.v2'
const HLC_KEY = 'sync.hlc'
// S2 DVV sub-flag + persistence surfaces. All DVV state lives behind the base flag:
// the sub-flag alone never turns anything on.
const DVV_FLAG_KEY = 'sync.revisions.v2.dvv'
// S4: delete-vs-edit adjudication sub-flag (user-visible rulings; consumed by sync-adjudicate.js).
const ADJUDICATE_FLAG_KEY = 'sync.revisions.v2.adjudicate'
const DVV_COUNTER_KEY = 'sync.dvvCounter'
const DVV_TABLE = 'sync_revision_dvv'

// Payload retention (leak-sync-revisions-no-gc): every recorded write stores the full row JSON
// into sync_revision_payloads; superseded payloads were never removed, so a long-lived flag-on
// database grew the table without bound (full row content per edit, forever). Retention keeps
// payloads for the CURRENT revision of each entity (live materialization) plus the newest
// REVISION_PAYLOAD_KEEP revisions by HLC (recent concurrency window for merge/conflict
// resolution); older non-current payloads are pruned while their sync_revisions rows stay as
// ancestry-only lines — exportToStore already skips pruned payloads by design.
const REVISION_PAYLOAD_KEEP = 2000
// Hysteresis: prune only once the table exceeds keep * 1.25 so we don't re-scan on every write.
const payloadKeep = () => {
  const v = Number(process.env.TODO_REVISION_PAYLOAD_KEEP)
  return Number.isInteger(v) && v > 10 ? v : REVISION_PAYLOAD_KEEP
}

/** entity (oplog space) -> table + id column for write-time row reads.
 *  W48 F2 (P1): db-oplog logs settings-row deltas under entity 'setting' (SINGULAR) and
 *  meta key/value rows under 'meta' — neither name had a read face here, so readRow()
 *  returned null for LIVE rows and record() minted {deleted:true} fake tombstones that
 *  sync_revision_current then pinned as the entity's head. Both read faces are stable
 *  tables (settings_rows / meta, both keyed 'key'). */
const READERS = {
  todo: { table: 'todos', id: 'id' },
  settings_row: { table: 'settings_rows', id: 'key' },
  setting: { table: 'settings_rows', id: 'key' },
  meta: { table: 'meta', id: 'key' },
  category: { table: 'categories', id: 'id' },
  filter: { table: 'filters', id: 'id' },
  plan: { table: 'plan_chips', id: 'id' },
  // W51 F2 (P1): tomato_records' PK is tomatoId (STRING ledger id) — the old id: 'id' had no
  // such column, so readRow threw, the catch below swallowed it into null, and record() minted
  // a FAKE tombstone for every live tomato write (bumpCurrent pinned the fake-delete head and
  // the relay cursor stuck forever). Same W48-F2 settings/meta defect, tomato flavor.
  tomato: { table: 'tomato_records', id: 'tomatoId' },
}

// W48 F2 (P2): record() lacked the machine-local bookkeeping filter appendOplog has
// (db-oplog.js isLocalBookkeeping) — sync.*/cliSync*/firedReminders: machine-local rows
// entered the v2 DAG, the relay consumers judged those frames foreign (ownFrame=false,
// verdict blocked) and the relay cursor pinned forever. Same predicates, ONE source
// (shared/machine-local-keys.mjs; require(esm) precedent: db-oplog.js, shared/limits.mjs).
const machineLocalKeys = require('../../../shared/machine-local-keys.mjs')
function isLocalBookkeeping (entity, entityId) {
  const k = String(entityId)
  if (entity === 'setting' || entity === 'settings_row') return machineLocalKeys.isMachineLocalSettingKey(k)
  if (entity === 'meta') return machineLocalKeys.isMachineLocalMetaKey(k) || machineLocalKeys.isSyncBlobMetaKey(k)
  return false
}

module.exports = function createRevisionRecorder ({ getDb, log }) {
  let clock = null
  let clockNodeId = null
  // S2 DVV: per-handle cache for the persisted dot counter (re-probed after every db
  // re-open; the handle object identity is the cache key). The dvv TABLE existence is
  // deliberately NOT cached (see dvvTableExists below).
  let dvvCounterCache = { handle: null, nodeId: null, counter: 0 }

  function flagEnabled (d) {
    const row = d.prepare('SELECT value FROM settings_rows WHERE key = ?').get(FLAG_KEY)
    return !!(row && String(row.value) === '1')
  }

  function dvvFlagEnabled (d) {
    const row = d.prepare('SELECT value FROM settings_rows WHERE key = ?').get(DVV_FLAG_KEY)
    return !!(row && String(row.value) === '1')
  }

  function adjudicateFlagEnabled (d) {
    const row = d.prepare('SELECT value FROM settings_rows WHERE key = ?').get(ADJUDICATE_FLAG_KEY)
    return !!(row && String(row.value) === '1')
  }

  /** Probe-guarded existence check (mirror migration v7's re-run tolerance): the side
   *  table is created lazily by THIS module when the dvv flag first needs it, never by
   *  the schema/migration ladder, so a flag-off database has zero DVV footprint.
   *  W39 F2 (P2): deliberately NO per-handle result cache — the same rule as
   *  currentTableHasEntityShape below (see its NOTE). ensureDvvTable's CREATE runs inside
   *  the CALLER's transaction (record's run()); a mid-round rollback removes the table but
   *  a cached "exists" verdict survived it, so every later prepare on the missing table
   *  threw 'no such table' and record()'s warn-only wrapper swallowed it — revisions
   *  silently stopped being recorded with dvv. The probe is one cheap sqlite_master read;
   *  correctness beats the micro-optimization. */
  function dvvTableExists (d) {
    let ok = false
    try {
      ok = !!d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(DVV_TABLE)
    } catch { ok = false }
    return ok
  }

  function ensureDvvTable (d) {
    if (dvvTableExists(d)) return
    d.exec(`CREATE TABLE IF NOT EXISTS ${DVV_TABLE} (
      revisionId TEXT PRIMARY KEY,
      dvv TEXT NOT NULL
    )`)
  }

  /** Load the persisted local dot counter, floored by a belt-and-braces max-scan of this
   *  device's own persisted dots (the counter row and the dvv rows commit in ONE transaction,
   *  so they cannot legally diverge — the scan only defends against external tampering, the
   *  same posture as clock.restore's corrupt-snapshot tolerance). Cached per nodeId; reloaded
   *  when the device id changes. */
  function loadDvvCounter (d, nodeId) {
    if (dvvCounterCache.handle === d && dvvCounterCache.nodeId === nodeId) return dvvCounterCache.counter
    let saved = 0
    try {
      const r = d.prepare('SELECT value FROM settings_rows WHERE key = ?').get(DVV_COUNTER_KEY)
      saved = Number(r && r.value) || 0
    } catch { saved = 0 }
    let observed = 0
    if (dvvTableExists(d)) {
      try {
        const rows = d.prepare(`SELECT dvv FROM ${DVV_TABLE} JOIN sync_revisions USING (revisionId) WHERE authorDeviceId = ?`).all(nodeId)
        for (const row of rows) {
          const c = parseOrSkip(row.dvv, 'dvv during counter scan')
          if (!c || !c.dot || c.dot.deviceId !== nodeId) continue
          if (Number.isSafeInteger(c.dot.counter) && c.dot.counter > observed) observed = c.dot.counter
        }
      } catch { /* scan is best-effort; the persisted counter governs */ }
    }
    const counter = Math.max(Number.isSafeInteger(saved) && saved > 0 ? saved : 0, observed)
    dvvCounterCache = { handle: d, nodeId, counter }
    return counter
  }

  function saveDvvCounter (d, counter) {
    d.prepare('INSERT INTO settings_rows (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(DVV_COUNTER_KEY, String(counter))
  }

  // W48 F2 (P3): the clock cache used to key on nodeId alone — after a db re-init
  // (restore/migration onto a DIFFERENT file) the OLD handle's clock survived, its physical
  // time possibly far ahead of the new db's sync.hlc head, so every revision on the new db
  // minted with an inherited future stamp. Handle-generation aware cache (same pattern as
  // dvvCounterCache): a different db handle forces a full re-load from that db's sync.hlc.
  let clockHandle = null
  function loadClock (d) {
    // W48 F2 (P4): nodeId single source with relay-sync-bootstrap resolveNodeId — both read
    // settings_rows 'sync.deviceId'; a missing row is CREATED here so the two resolvers can
    // never diverge (a diverged nodeId made the relay judge its own authored frames foreign).
    let nodeId = null
    try {
      const idRow = d.prepare("SELECT value FROM settings_rows WHERE key = 'sync.deviceId'").get()
      // W78: unwrap via the shared rows.js helper — the settings_rows door stores values
      // JSON-encoded (db-sync-schema putRow) and reads them parseValue-decoded, so a
      // LAN-initialized device's persisted '"<uuid>"' must not leak its quotes into the
      // author nodeId.
      nodeId = idRow && idRow.value != null ? coerceDeviceId(idRow.value) : null
    } catch { nodeId = null }
    if (!nodeId) {
      nodeId = randomUUID()
      try {
        // W78 door-contract note: this insert deliberately does NOT route through the
        // command-bus 'setting'/'put' commit (the sanctioned settings write door). loadClock
        // runs synchronously INSIDE revisions.record(), which itself runs inside db.js's
        // commit pipeline — a bus commit from here would re-enter oplog capture mid-write
        // (reentrancy, not a missing export; db-sync-schema putRow is a factory closure and
        // not importable from this module either). Staying raw keeps the contract that IS
        // reachable: JSON-encoding matches the putRow storage convention (parseValue reads
        // it back), and 'sync.*' is machine-local (shared/machine-local-keys) so the row is
        // oplog-exempt by classification anyway.
        d.prepare("INSERT INTO settings_rows (key, value) VALUES ('sync.deviceId', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
          .run(JSON.stringify(nodeId))
      } catch { /* best-effort: read-only or mid-transaction handle — fall back to the bare id */ }
    }
    if (!clock || clockNodeId !== nodeId || clockHandle !== d) {
      clock = new Hlc(nodeId)
      clockNodeId = nodeId
      clockHandle = d
      let saved = null
      try { saved = d.prepare('SELECT value FROM settings_rows WHERE key = ?').get(HLC_KEY) } catch { /* probe-only handle */ }
      if (saved) { try { clock.restore(JSON.parse(saved.value)) } catch { /* corrupt stamp: fresh clock still monotone within process */ } }
    }
    return clock
  }

  function saveClock (d) {
    d.prepare('INSERT INTO settings_rows (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(HLC_KEY, JSON.stringify(clock.snapshot()))
  }

  // W36 F2 (P1): sync_revision_current used to key bare entityId with NO entity column —
  // categories and filters are both INTEGER autoincrement tables, so category id=1 and filter
  // id=1 collided on one row: a filter edit parented onto the CATEGORY's revision as its causal
  // parent, the current pointers overwrote each other, and backfillUnrecorded's "recorded" set
  // counted another entity's current as evidence THIS entity was already recorded (head-less
  // entities). Fix: rebuild the table with an entity dimension. The table is a DERIVED CACHE
  // (which revision is each entity's causal current) — fully re-derivable from the immutable
  // sync_revisions history, so an idempotent rebuild is safe; legacy bare-key rows cannot be
  // disambiguated anyway, which is exactly why they must be re-derived rather than migrated.
  // Fresh databases still create the legacy 2-column shape (db-schema.js is not this module's
  // concern); the rebuild below normalizes them on first recorder use, zero cost on an empty
  // history.
  // NOTE: deliberately NO per-handle result cache here. This ensure can run INSIDE a caller's
  // transaction (relay pull rounds wrap ingestRemote in withTransaction), and a mid-round
  // failure (SQLITE_BUSY etc.) rolls the rebuild DDL back with it — a cached "migrated" verdict
  // taken before the rollback would leave every later statement on the legacy 2-column shape
  // (w14-apply-error-not-noop pins exactly that round-fail/replay sequence). The probe is one
  // cheap PRAGMA read; correctness beats the micro-optimization.
  function currentTableHasEntityColumn (d) {
    try {
      return d.prepare('PRAGMA table_info(sync_revision_current)').all().some(c => c.name === 'entity')
    } catch { return false }
  }
  function ensureCurrentTableShape (d) {
    if (currentTableHasEntityColumn(d)) return
    const run = d.transaction(() => {
      d.exec(`CREATE TABLE IF NOT EXISTS sync_revision_current_v2 (
        entity TEXT NOT NULL,
        entityId TEXT NOT NULL,
        revisionId TEXT NOT NULL,
        PRIMARY KEY (entity, entityId)
      )`)
      // Re-derive every current pointer: the newest revision per (entity, entityId) by HLC
      // (createdAt as the tiebreaker). Rows whose only evidence was a stale legacy pointer
      // with no backing revision history correctly disappear — a head-less cache entry is
      // the bug being fixed, not data to preserve.
      d.exec(`INSERT OR IGNORE INTO sync_revision_current_v2 (entity, entityId, revisionId)
        SELECT r.entity, r.entityId, r.revisionId FROM sync_revisions r
        WHERE r.revisionId = (
          SELECT r2.revisionId FROM sync_revisions r2
          WHERE r2.entity = r.entity AND r2.entityId = r.entityId
          ORDER BY r2.hlcPhysical DESC, r2.hlcLogical DESC, r2.createdAt DESC
          LIMIT 1
        )`)
      d.exec('DROP TABLE sync_revision_current')
      d.exec('ALTER TABLE sync_revision_current_v2 RENAME TO sync_revision_current')
    })
    run()
    if (!currentTableHasEntityColumn(d)) throw new Error('sync_revision_current entity-scope rebuild did not take effect')
  }

  // W51 F2 (P2): readRow no longer catches. The old `catch { return null }` conflated
  // "read FAILED" (SQLITE_BUSY, half-initialized handle — transient) with "row is GONE"
  // (permanent), so a transient error minted a permanent fake-delete revision head.
  // Contract: returns the row object, undefined when the row is truly absent, THROWS on
  // any read error or unknown entity — record() warn-and-skips the failed pointer and
  // only the true absence falls to the tombstone.
  function readRow (d, entity, entityId) {
    const r = READERS[entity]
    if (!r) throw new Error(`db-revisions readRow: no reader face for entity "${entity}"`)
    return d.prepare(`SELECT * FROM ${r.table} WHERE ${r.id} = ?`).get(entityId)
  }

  /** Tombstone payload when the row is gone (hardDelete captured the pointer but
   *  the physical row is already removed). */
  const tombstone = ts => ({ deleted: true, deletedAt: ts })

  function record (pointers) {
    if (!pointers || !pointers.length) return { recorded: 0 }
    const d = getDb()
    if (!d || !d.open) return { recorded: 0 }
    if (!flagEnabled(d)) return { recorded: 0, disabled: true }
    ensureCurrentTableShape(d)
    const cl = loadClock(d)
    // S2: DVV minting is opt-in via the sub-flag; OFF → byte-identical legacy behavior.
    const useDvv = dvvFlagEnabled(d)
    if (useDvv) ensureDvvTable(d)
    const nodeId = clockNodeId || 'local-unsigned'
    const dvvCounterAtStart = useDvv ? loadDvvCounter(d, nodeId) : 0
    const insertRev = d.prepare(`INSERT INTO sync_revisions
      (revisionId, entity, entityId, authorDeviceId, hlcPhysical, hlcLogical, parents, payloadHash, status, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`)
    const insertPayload = d.prepare('INSERT INTO sync_revision_payloads (revisionId, payload) VALUES (?, ?)')
    const bumpCurrent = d.prepare('INSERT INTO sync_revision_current (entity, entityId, revisionId) VALUES (?, ?, ?) ON CONFLICT(entity, entityId) DO UPDATE SET revisionId = excluded.revisionId')
    const getCurrent = d.prepare('SELECT revisionId FROM sync_revision_current WHERE entity = ? AND entityId = ?')
    const getParentDvv = useDvv ? d.prepare(`SELECT dvv FROM ${DVV_TABLE} WHERE revisionId = ?`) : null
    const insertDvv = useDvv ? d.prepare(`INSERT INTO ${DVV_TABLE} (revisionId, dvv) VALUES (?, ?)`) : null

    let recorded = 0
    let dvvCounter = dvvCounterAtStart
    const run = d.transaction(() => {
      for (const ptr of pointers) {
        // W48 F2 (P2): machine-local bookkeeping pointers (sync.*/cliSync*/firedReminders:/
        // _-stamped/...) must never enter the v2 DAG — same single-source predicate as
        // appendOplog. Non-todo foreign frames made the relay verdict "blocked" and pinned
        // the cursor forever.
        if (!ptr || ptr.entityId === '*gc*' || isLocalBookkeeping(ptr.entity, ptr.entityId)) continue
        // W51 F2 (P2): a FAILED row read must skip the pointer (warn + continue) — never
        // mint a revision, and above all never mint a tombstone. Only a TRUE absence
        // (readRow returned undefined) falls to the tombstone below.
        let row
        try {
          row = readRow(d, ptr.entity, ptr.entityId)
        } catch (e) {
          if (log && log.warn) log.warn(`[db-revisions] record: row read failed for (${ptr.entity}, ${ptr.entityId}), pointer SKIPPED (no revision minted): ` + (e && e.message))
          continue
        }
        const payload = row === undefined ? tombstone(ptr.ts) : row
        // receive the parent stamp before ticking: child > parent is structural (spec §6 rule 2)
        const cur = getCurrent.get(ptr.entity, ptr.entityId)
        const parentIds = []
        const parentDvvContexts = []
        if (cur) {
          const parent = d.prepare('SELECT * FROM sync_revisions WHERE revisionId = ?').get(cur.revisionId)
          if (parent) {
            clock.receive({ physical: parent.hlcPhysical, logical: parent.hlcLogical, nodeId: parent.authorDeviceId })
            parentIds.push(parent.revisionId)
            // S2: the child's DVV context covers every known parent dot — pure semantics
            // identical to the engine's localDvv (mergeContexts/nextDvv from dvv.mjs).
            // expand() in the engine folds the parent's OWN dot into its vector, so the
            // persisted parent context must be folded with its dot here too — without it
            // the child would not dominate its parent (context-only merge classifies them
            // concurrent instead of descendant).
            if (useDvv && getParentDvv) {
              const pd = getParentDvv.get(parent.revisionId)
              if (pd) {
                const parsed = parseOrSkip(pd.dvv, 'dvv of parent ' + parent.revisionId)
                if (parsed && parsed.context) {
                  const ctx = { ...parsed.context }
                  if (parsed.dot && parsed.dot.deviceId) {
                    ctx[parsed.dot.deviceId] = Math.max(ctx[parsed.dot.deviceId] || 0, parsed.dot.counter || 0)
                  }
                  parentDvvContexts.push(ctx)
                }
              }
            }
          }
        }
        let dvv
        if (useDvv) {
          const next = nextDvv(nodeId, dvvCounter, mergeContexts(parentDvvContexts))
          dvvCounter = next.dot.counter
          dvv = next
        }
        const env = createEnvelope({ entity: ptr.entity, entityId: ptr.entityId, hlc: cl.tick(), parents: parentIds, payload, dvv })
        insertRev.run(env.revisionId, ptr.entity, ptr.entityId, env.authorDeviceId, env.hlc.physical, env.hlc.logical, JSON.stringify(env.parents), env.payloadHash, Date.now())
        insertPayload.run(env.revisionId, JSON.stringify(env.payload))
        if (useDvv && dvv) insertDvv.run(env.revisionId, JSON.stringify(dvv))
        bumpCurrent.run(ptr.entity, ptr.entityId, env.revisionId)
        recorded++
      }
      saveClock(d)
      // S2: the dot counter commits in the SAME transaction as the dvv rows — a crash can
      // never persist a dot whose counter the next boot would re-mint (restart monotonicity).
      if (useDvv) saveDvvCounter(d, dvvCounter)
    })
    run()
    if (useDvv) dvvCounterCache = { handle: d, nodeId, counter: dvvCounter }
    // perf-sync-revisions-prune-inline-write-stall (P3, symptom of "v2 write path does synchronous
    // maintenance inline"): the prune (per-write COUNT + bulk DELETE) used to run inside record(),
    // stalling every write behind maintenance work. It already runs strictly AFTER the commit, and
    // exportToStore tolerates pruned payloads (ancestry-only rows are skipped), so deferring it to
    // setImmediate keeps the write hot path clean without changing retention semantics.
    // The deferred maintenance can run after the app has closed or switched DBs.
    // A closed SQLite handle must never be used or logged against removed userData.
    setImmediate(() => {
      if (!d.open) return
      prunePayloads(d)
    })
    return { recorded }
  }

  /** One-time v1→v2 backfill: record every live row of `entity` that has NO revision current
   *  yet. Called from relaySetEnabled after the recorder flag flips — recording is
   *  record-only-forward, so a v1-era row would otherwise NEVER enter the push DAG (peer never
   *  sees it) AND would carry no head, making the first pulled remote envelope trivially claim
   *  the causal-current pin over a concurrent untracked local edit. Idempotent: only rows
   *  missing a current are re-recorded; record() itself parents onto an existing head. */
  function backfillUnrecorded (entity) {
    const e = entity || 'todo'
    const d = getDb()
    if (!d || !d.open) return { backfilled: 0, disabled: true }
    if (!flagEnabled(d)) return { backfilled: 0, disabled: true }
    ensureCurrentTableShape(d)
    const reader = READERS[e]
    if (!reader) throw new Error(`db-revisions backfillUnrecorded: no reader face for entity "${e}"`)
    let ids
    try {
      // Compare as strings in JS: entity ids are stored TEXT in the revision tables while
      // todos.id is INTEGER — a SQL NOT IN across the affinity boundary silently never matches.
      // W36 F2: the current cache is entity-scoped — only THIS entity's rows count as already
      // recorded (a category id=1 current must never mask a filter id=1 backfill).
      // W55 F2: "recorded" means a LIVE current head, not "any revision exists". The old
      // second source (DISTINCT entityId from sync_revisions) made a row resurrected while the
      // recorder flag was OFF — its revision history holding only tombstones — count as
      // recorded forever, so it never re-entered the push DAG and peers never saw its live
      // state again. A tombstone head (payload {deleted:true}) does not count; a missing/pruned
      // payload stays conservative (counts as recorded).
      const recorded = new Set(
        d.prepare(`
          SELECT c.entityId AS entityId, p.payload AS payload
          FROM sync_revision_current c
          LEFT JOIN sync_revision_payloads p ON p.revisionId = c.revisionId
          WHERE c.entity = ?
        `).all(e)
          .filter(row => {
            if (row.payload == null) return true
            try { return JSON.parse(row.payload).deleted !== true } catch (err) { return true }
          })
          .map(row => String(row.entityId))
      )
      ids = d.prepare(`SELECT ${reader.id} AS id FROM ${reader.table}`).all().filter(r => !recorded.has(String(r.id)))
    } catch (err) {
      // W51 F2 (P1): loud-fail. The old warn + `{backfilled:0}` masked probe defects (the
      // tomato reader's wrong id column failed here for months, silently backfilling
      // nothing) — a backfill that cannot even probe its rows must surface, not lie.
      log.warn('[db-revisions] backfill probe failed:', err && err.message)
      throw err
    }
    if (!ids.length) return { backfilled: 0 }
    const now = Date.now()
    const res = record(ids.map(r => ({ entity: e, entityId: String(r.id), ts: now })))
    return { backfilled: res.recorded || 0 }
  }

  /** Retention GC: drop payloads of non-current revisions outside the recent-keep window.
   *  Never throws into the write path — a failed prune only means one more cycle of growth. */
  const PRUNE_CHUNK = 2000
  function prunePayloads (d) {
    const keep = payloadKeep()
    try {
      const n = d.prepare('SELECT COUNT(*) n FROM sync_revision_payloads').get().n
      if (n <= keep + Math.floor(keep / 4)) return 0
      // Chunked so even a deferred prune of a very large backlog stays bounded per statement.
      const del = d.prepare(`DELETE FROM sync_revision_payloads WHERE revisionId IN (
        SELECT p.revisionId FROM sync_revision_payloads p
        JOIN sync_revisions r ON r.revisionId = p.revisionId
        WHERE p.revisionId NOT IN (SELECT revisionId FROM sync_revision_current)
          AND p.revisionId NOT IN (
            SELECT revisionId FROM sync_revisions ORDER BY hlcPhysical DESC, hlcLogical DESC LIMIT ?
          )
        LIMIT ?
      )`)
      let total = 0
      let changes
      do {
        changes = del.run(keep, PRUNE_CHUNK).changes
        total += changes
      } while (changes >= PRUNE_CHUNK)
      return total
    } catch (e) {
      log && log.warn && log.warn('[db-revisions] payload prune failed (non-fatal): ' + (e && e.message))
      return 0
    }
  }

  // D21 (P2 2026-10-02): one torn JSON row (crash mid-write, external tooling) used to throw out
  // of list()/exportToStore and kill the WHOLE export. Failure granularity is per-ROW (mirror the
  // clock.restore policy above): parse defensively, skip the torn row, count and log it.

  function parseOrSkip (raw, what) {
    try { return JSON.parse(raw) } catch (e) {

      log && log.warn && log.warn(`[db-revisions] skipping torn JSON ${what} (row skipped): ` + (e && e.message))
      return null
    }
  }

  /** DVV rows keyed by revisionId, or null when the side table does not exist (pre-DVV
   *  database / flag never enabled): absence is the old-data fallback, never an error. */
  function loadDvvMap (d) {
    if (!dvvTableExists(d)) return null
    try {
      return new Map(d.prepare(`SELECT revisionId, dvv FROM ${DVV_TABLE}`).all().map(r => [r.revisionId, r.dvv]))
    } catch (e) {
      log && log.warn && log.warn('[db-revisions] dvv table unreadable, exporting without dvv (non-fatal): ' + (e && e.message))
      return null
    }
  }

  /** Introspection for tests / Device Center visibility.
   *  W39 F2 (P3): the LIMIT page used to be the OLDEST N rows (ascending ORDER BY before
   *  LIMIT) while sync-adjudicate's dvvEvidenceFor takes its "latest evidence" dot from the
   *  TAIL of the returned array — it was minting a decades-old dot as the entity's newest
   *  DVV evidence. Select the NEWEST N rows (DESC) and reverse in memory so callers keep the
   *  ascending within-page order the existing contract implies; revHeadExists (limit 1) is
   *  an existence check, so its semantics are unchanged either way. */
  function list (entityId, limit = 50, entity) {
    const d = getDb()
    if (!d || !d.open) return []
    const rows = entityId
      ? (entity
          ? d.prepare('SELECT * FROM sync_revisions WHERE entityId = ? AND entity = ? ORDER BY hlcPhysical DESC, hlcLogical DESC LIMIT ?').all(String(entityId), String(entity), limit)
          : d.prepare('SELECT * FROM sync_revisions WHERE entityId = ? ORDER BY hlcPhysical DESC, hlcLogical DESC LIMIT ?').all(String(entityId), limit))
      : d.prepare('SELECT * FROM sync_revisions ORDER BY hlcPhysical DESC, hlcLogical DESC LIMIT ?').all(limit)
    rows.reverse()
    const dvvs = loadDvvMap(d)
    const out = []
    for (const r of rows) {
      const parents = parseOrSkip(r.parents || '[]', 'parents for ' + r.revisionId)
      if (!parents) continue // torn row: skip, keep the rest of the export alive
      let dvv
      if (dvvs && dvvs.has(r.revisionId)) {
        const parsed = parseOrSkip(dvvs.get(r.revisionId), 'dvv for ' + r.revisionId)
        if (parsed) dvv = parsed // torn dvv JSON: attach nothing, the row still exports
      }
      out.push({
        revisionId: r.revisionId, entity: r.entity, entityId: r.entityId,
        hlc: { physical: r.hlcPhysical, logical: r.hlcLogical, nodeId: r.authorDeviceId },
        parents, payloadHash: r.payloadHash, status: r.status,
        ...(dvv ? { dvv } : {}),
      })
    }
    return out
  }

  /**
   * Load the full local DAG into a sync-core store (test/bootstrap bridge).
   * S2 read adapter: the store is created with { useDvv } only when BOTH flags are on
   * (same double opt-in as the write path — one sub-flag flip back and the read side is
   * byte-identical legacy again); persisted dvv attaches to envelopes whenever present,
   * and is inert while store.useDvv is false. opts.useDvv forces the store option for
   * tests/engine callers that own the decision.
   */
  function exportToStore (createStore, applyEnvelopeFn, opts = {}) {
    const d = getDb()
    if (!d || !d.open) return null
    const useDvv = opts.useDvv !== undefined ? !!opts.useDvv : (flagEnabled(d) && dvvFlagEnabled(d))
    const store = createStore(clockNodeId || 'local', { useDvv })
    const rows = d.prepare('SELECT * FROM sync_revisions ORDER BY hlcPhysical, hlcLogical').all()
    const payloads = new Map(d.prepare('SELECT revisionId, payload FROM sync_revision_payloads').all().map(p => [p.revisionId, p.payload]))
    const dvvs = loadDvvMap(d)
    for (const r of rows) {
      const payloadJson = payloads.get(r.revisionId)
      if (payloadJson == null) continue // pruned payload: ancestry-only row
      const parents = parseOrSkip(r.parents || '[]', 'parents for ' + r.revisionId)
      const payload = parents !== null ? parseOrSkip(payloadJson, 'payload for ' + r.revisionId) : null
      if (!parents || payload == null) continue // torn row: skip, keep the rest of the DAG alive
      let dvv
      if (dvvs && dvvs.has(r.revisionId)) {
        const parsed = parseOrSkip(dvvs.get(r.revisionId), 'dvv for ' + r.revisionId)
        if (parsed) dvv = parsed // torn dvv JSON: attach nothing — expand() falls back to 'unknown'
      }
      applyEnvelopeFn(store, {
        revisionId: r.revisionId, entity: r.entity, entityId: r.entityId,
        authorDeviceId: r.authorDeviceId,
        hlc: { physical: r.hlcPhysical, logical: r.hlcLogical, nodeId: r.authorDeviceId },
        parents, payloadHash: r.payloadHash,
        payload,
        ...(dvv ? { dvv } : {}),
      })
    }
    return store
  }

  /**
   * Pull-side causal receive (2026-10-10): persist VERIFIED remote envelopes into the local
   * DAG so a relay pull survives restart and future local edits parent onto the remote head
   * (spec §6 rule 2). Mirrors the engine's in-round merge decisions 1:1:
   *   - immutable INSERT OR IGNORE by revisionId PK → replays/echoes are no-ops (idempotent);
   *   - payloads ride along (prune policy applies to them like any other payload);
   *   - dvv rows attach only when the side table already exists (zero-footprint when the
   *     DVV sub-flag was never on);
   *   - the current pointer advances ONLY where the caller pinned the envelope as the
   *     engine's materialized current, and never REGRESSES past a locally newer revision
   *     (a concurrent local write may have landed mid-round).
   * Unlike record(), a failure here MUST throw into the caller: the relay round's cursor
   * may only commit past frames that are durably ingested (spec §18 cursor-commit rule) —
   * swallowing the error would re-create the silent-loss gap this seam closes.
   * @param {{envelope: object, isCurrent?: boolean}[]} items
   */
  // The inbound revision DAG and its business-row materialization must share one
  // SQLite commit. Otherwise a crash after ingestRemote but before the business
  // flush makes the revision look known on retry while the todo is still absent.
  function withTransaction (fn) {
    const d = getDb()
    if (!d || !d.open) throw new Error('revision transaction requires an open database')
    return d.transaction(fn)()
  }

  function ingestRemote (items) {
    if (!items || !items.length) return { ingested: 0, knownIds: [] }
    const d = getDb()
    if (!d || !d.open) return { ingested: 0, knownIds: [] }
    ensureCurrentTableShape(d)
    const insertRev = d.prepare(`INSERT OR IGNORE INTO sync_revisions
      (revisionId, entity, entityId, authorDeviceId, hlcPhysical, hlcLogical, parents, payloadHash, status, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`)
    const insertPayload = d.prepare('INSERT OR IGNORE INTO sync_revision_payloads (revisionId, payload) VALUES (?, ?)')
    // DVV side rows only when the lazily-created table exists (flag-off databases keep
    // zero DVV footprint — the statement itself must not even be prepared).
    const hasDvv = dvvTableExists(d)
    const insertDvv = hasDvv ? d.prepare(`INSERT OR IGNORE INTO ${DVV_TABLE} (revisionId, dvv) VALUES (?, ?)`) : null
    const bumpCurrent = d.prepare('INSERT INTO sync_revision_current (entity, entityId, revisionId) VALUES (?, ?, ?) ON CONFLICT(entity, entityId) DO UPDATE SET revisionId = excluded.revisionId')
    const getCurrent = d.prepare('SELECT s.* FROM sync_revision_current c JOIN sync_revisions s ON s.revisionId = c.revisionId WHERE c.entity = ? AND c.entityId = ?')
    let ingested = 0
    // d-wave 2026-10-14: ids that ALREADY existed (INSERT OR IGNORE lost) — the relay pull
    // path uses this to recognize a REPLAY (cursor held below a blocked envelope re-pulls
    // applied envelopes every round) and skip the business re-fold, whose LWW/conflict
    // machinery must not re-run over content the local tables already hold.
    const knownIds = []
    const run = d.transaction(() => {
      for (const item of items) {
        const env = item && item.envelope
        if (!env || !env.revisionId || !env.entity || env.entityId == null) continue
        // Spec §68 no-wedge: a malformed (yet authentically sealed) frame must not throw
        // the round into a permanent retry — degrade to an epoch-oldest ancestry row.
        const hlc = (env.hlc && Number.isFinite(env.hlc.physical))
          ? {
              physical: env.hlc.physical,
              logical: Number.isFinite(env.hlc.logical) ? env.hlc.logical : 0,
              nodeId: env.hlc.nodeId || env.authorDeviceId || ''
            }
          : { physical: 0, logical: 0, nodeId: env.authorDeviceId || '' }
        const payloadHash = typeof env.payloadHash === 'string' ? env.payloadHash : ''
        const res = insertRev.run(
          env.revisionId, env.entity, String(env.entityId), env.authorDeviceId || '',
          hlc.physical, hlc.logical, JSON.stringify(env.parents || []), payloadHash, Date.now())
        if (res.changes) ingested++
        else knownIds.push(env.revisionId)
        if (env.payload != null) insertPayload.run(env.revisionId, JSON.stringify(env.payload))
        if (env.dvv && insertDvv) insertDvv.run(env.revisionId, JSON.stringify(env.dvv))
        if (!item.isCurrent) continue
        // Never regress: an envelope the engine pinned as current still loses to a LOCAL
        // revision that landed after the round's store snapshot (concurrent user write).
        const cur = getCurrent.get(env.entity, String(env.entityId))
        if (!cur || cmpHlc(hlc, { physical: cur.hlcPhysical, logical: cur.hlcLogical, nodeId: cur.authorDeviceId }) >= 0) {
          bumpCurrent.run(env.entity, String(env.entityId), env.revisionId)
        }
      }
    })
    run()
    return { ingested, knownIds }
  }

  /** No-arg store snapshot over the REAL sync-core store engine (main-internal read seam,
   *  exposed as the read-only `revisionsStoreSnapshot` db op). This is the unified causal
   *  read entry: the receiver classifies inbound envelopes against THIS snapshot via
   *  dvvRelation/applyEnvelope — never against ad-hoc row reads. */
  function exportStore () {
    return exportToStore(createRevisionStore, applyEnvelope)
  }

  /** Sort-key check used by tests: payload hash matches the canonical hash. */
  function verifyHash (revisionId) {
    const d = getDb()
    if (!d || !d.open) return false
    const r = d.prepare('SELECT payloadHash FROM sync_revisions WHERE revisionId = ?').get(revisionId)
    const p = d.prepare('SELECT payload FROM sync_revision_payloads WHERE revisionId = ?').get(revisionId)
    if (!r || !p) return false
    const payload = parseOrSkip(p.payload, 'payload for ' + revisionId)
    if (payload == null) return false // torn row: cannot verify, do not throw
    return r.payloadHash === hashPayload(payload)
  }

  /** Introspection: persisted dot counter + max dot observed for this device (tests and
   *  future Device Center visibility). Read-only; never throws into callers. */
  function dvvState () {
    const d = getDb()
    if (!d || !d.open) return { table: false, counter: 0, maxDot: 0 }
    const nodeId = clockNodeId || 'local-unsigned'
    const persisted = loadDvvCounter(d, nodeId)
    let maxDot = 0
    if (dvvTableExists(d)) {
      try {
        for (const row of d.prepare(`SELECT dvv FROM ${DVV_TABLE} JOIN sync_revisions USING (revisionId) WHERE authorDeviceId = ?`).all(nodeId)) {
          const c = parseOrSkip(row.dvv, 'dvv in dvvState')
          if (c && c.dot && c.dot.deviceId === nodeId && Number.isSafeInteger(c.dot.counter) && c.dot.counter > maxDot) maxDot = c.dot.counter
        }
      } catch { /* read-only introspection */ }
    }
    return { table: dvvTableExists(d), counter: persisted, maxDot }
  }

  return {
    record, list, exportToStore, exportStore, verifyHash, ingestRemote, withTransaction,
    flagEnabled, dvvFlagEnabled, adjudicateFlagEnabled, ensureDvvTable, dvvTableExists, dvvState,
    FLAG_KEY, DVV_FLAG_KEY, ADJUDICATE_FLAG_KEY, DVV_TABLE,
    cmpHlc, prunePayloads, payloadKeep, backfillUnrecorded,
  }
}
