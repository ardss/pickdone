'use strict'
/**
 * Sync v2 revision/DVV/adjudicate introspection + flag ops (structure-size ratchet move from
 * db.js, S2/S4 — verbatim logic, `db` swapped for an injected handle getter).
 *
 * Machine-local by design: deliberately NOT in WRITE_OPS (flipping a flag is never
 * oplog-captured or synced to peers) and NOT in the renderer ALLOWED_RENDERER_OPS whitelist
 * (main-internal + CLI only, like the sync.* settings namespace).
 *
 * Flag model (double opt-in, S2/S4 precedent):
 *   sync.revisions.v2              — base: record one immutable revision per write (default OFF)
 *   sync.revisions.v2.dvv          — S2: persist dotted version vectors (default OFF)
 *   sync.revisions.v2.adjudicate   — S4: user-visible delete-vs-edit rulings (default OFF)
 * Sub-flags only matter while the base flag is on; every flip back restores byte-identical
 * legacy behavior (persisted sub-flag data stays on disk, inert).
 */
module.exports = function registerRevisionsOps (OPS, revisions, getDb) {
  // W71 F2 (P2): the three flag writers re-prepared the identical settings_rows upsert on EVERY
  // call. Cache one prepared statement per db HANDLE in a WeakMap — a handle that closes (and
  // the re-init that follows) is a fresh object, so the stale statement can never be reused and
  // the cache entry is GC-able. Same caliber as db.js's stmts cache, but self-invalidating.
  const flagStmtCache = new WeakMap()
  const flagStmt = d => {
    let s = flagStmtCache.get(d)
    if (!s) {
      s = d.prepare('INSERT INTO settings_rows (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      flagStmtCache.set(d, s)
    }
    return s
  }
  const setFlag = (key, on) => {
    const d = getDb()
    if (!d || !d.open) throw new Error('db closed')
    flagStmt(d).run(key, on ? '1' : '0')
    return { on: !!on }
  }
  // W71 F2 (P2, documented — do NOT "fix" here): these flag writes go through the RAW db handle,
  // deliberately bypassing the command-bus write pipeline. Consequences, accepted by design:
  //   - no oplog capture (machine-local flag, correct per the header above);
  //   - no undo-barrier / external-write-watcher re-baseline after the -wal touch, so the next
  //     watcher poll can classify this write as an external one (one spurious resync — benign
  //     for a one-shot settings flip);
  //   - no 'ls-mirror' sync kick (peers must never see this row — it never syncs, correct).
  // The production caller is the FOREIGN relay-sync-bootstrap.js (relaySetEnabled) — the
  // re-baseline call CANNOT be added on that side within this wave's file boundaries; if a
  // future wave touches it, mirror the resyncDbWatch()-after-write pattern used in
  // handlers/todo.js. Keeping the write inside THIS module (rather than moving it to the bus)
  // preserves the never-synced guarantee.
  // W53 F2a: optional `entity` scopes the page to one entity kind (categories/filters share
  // INTEGER autoincrement ids); absent entity keeps the legacy unfiltered behavior.
  OPS.revisionsList = p => revisions.list(p && p.entityId, p && p.limit, p && p.entity)
  // Main-internal (relaySetEnabled): one-time v1→v2 backfill of live rows with no revision.
  OPS.revisionsBackfillUnrecorded = p => revisions.backfillUnrecorded(p && p.entity)
  OPS.revisionsFlag = p => setFlag(revisions.FLAG_KEY, !!(p && p.on))
  // `dvv` (S2) and `adjudicate` (S4) are the opt-in sub-flag states (default false) —
  // additive introspection fields.
  OPS.revisionsFlagState = () => ({
    on: revisions.flagEnabled(getDb()),
    dvv: revisions.dvvFlagEnabled(getDb()),
    adjudicate: revisions.adjudicateFlagEnabled(getDb()),
  })
  OPS.revisionsFlagDvv = p => setFlag(revisions.DVV_FLAG_KEY, !!(p && p.on))
  OPS.revisionsFlagAdjudicate = p => setFlag(revisions.ADJUDICATE_FLAG_KEY, !!(p && p.on))
  // S2 unified causal READ seam (main-internal like revisionsList, deliberately NOT in the
  // renderer whitelist): the real sync-core store over the persisted DAG, dvv attached when
  // the sub-flag is on. Read-only — never in WRITE_OPS, so it can never be oplog-captured.
  OPS.revisionsStoreSnapshot = () => revisions.exportStore()
}
