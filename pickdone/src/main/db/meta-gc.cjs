/**
 * Extracted from src/main/db.js (structure-size ratchet): per-task meta-key GC helpers used by
 * the hard-delete/purge transactions, plus the bumpSnow dedup-key cap pruner. Factory takes a
 * live `db` getter (same pattern as db-bulk-ops) — moved verbatim, no behavior change.
 */

// snowDedup key-cap (R5 P3): past the cap, older-than-30d entries are pruned (see bumpSnow).
const SNOW_DEDUP_CAP = 2000
const SNOW_DEDUP_MAX_AGE_MS = 30 * 24 * 3600 * 1000
// Ordered-bounds range ('snowDedup;' = ':'+1 bounds every snowDedup key) lets the key index do a
// B-tree scan instead of a full-table LIKE scan per bump.
const SNOW_RANGE = "WHERE key >= 'snowDedup:' AND key < 'snowDedup;'"

module.exports = (getDb) => ({
  // main-ipc-3 unbounded-key fix (2026-09-22): snowDedup:<taskId>:<dedupKey> meta keys are written
  // once per focus session (bumpSnow idempotency fence) and previously had NO cleanup path — they
  // accumulated linearly forever, and survived even after the owning task was hard-deleted or its
  // recycle-bin row purged (the startup meta GC's family list never covered them either). Purge the
  // owning task's keys inside the SAME delete transaction. (r4 2026-09-28: the old upper bound
  // `prefix + ';'` assumed the dedupKey suffix's first byte < 0x3B — a letter-led dedupKey like
  // 'focus-1' sorts ABOVE the bound and escaped the delete. substr prefix equality covers ANY
  // suffix; still pattern-injection-safe, unlike LIKE.) Kept as a bounded prefix predicate, not
  // LIKE: task ids are renderer-supplied and % / _ in an id would silently widen a LIKE pattern.
  deleteSnowDedupKeysFor (ids) {
    for (const id of ids) {
      const prefix = `snowDedup:${String(id)}:`
      getDb().prepare('DELETE FROM meta WHERE substr(key, 1, length(?)) = ?').run(prefix, prefix)
    }
  },
  // planChipsSnapshot meta lifecycle (parity with deleteSnowDedupKeysFor): the renderer mints a
  // `planChipsSnapshot:<taskId>` meta key per task with schedule chips (restoreSnapshot reads it
  // back). When the owning rows die here, the snapshot can never be restored — the key is a
  // permanent meta orphan (the CLI purge already deletes these keys for the same reason: a later
  // taskId collision could resurrect a stale chip set). Exact-key delete: ids never contain the
  // `planChipsSnapshot:` prefix shape collision risk (one row per task).
  deleteChipsSnapshotKeysFor (ids) {
    for (const id of ids) {
      getDb().prepare("DELETE FROM meta WHERE key = 'planChipsSnapshot:' || ?").run(String(id))
    }
  },
  // D10 (2026-09-27, same lifecycle rule as the two families above): the renderer's purgeIds path
  // clears the per-task focus estimate via setEstimate(id,0), but sync/manifest-issued hard deletes
  // bypass the renderer entirely — without this exact-key delete the `tomatoEstimateState:<taskId>`
  // meta row outlived its task until the next startup MetaGC.
  deleteEstimateKeysFor (ids) {
    for (const id of ids) {
      getDb().prepare("DELETE FROM meta WHERE key = 'tomatoEstimateState:' || ?").run(String(id))
    }
  },
  // W95 FC: per-task project-assignment meta (`pd.taskProject.v2:<taskId>`) is a SYNC entity —
  // a hard delete that leaves it behind orphans the row forever AND fans the stale assignment
  // out to peers. Same lifecycle rule and same exact-key delete idiom (no LIKE — task ids are
  // renderer-supplied) as purge-ops.cjs's local helper (W80-F3); hoisted here so hardDelete /
  // hardDeleteMany share it instead of re-implementing it a third time.
  deleteTaskProjectKeysFor (ids) {
    for (const id of ids) {
      getDb().prepare("DELETE FROM meta WHERE key = 'pd.taskProject.v2:' || ?").run(String(id))
    }
  },
  // bumpSnow's per-bump prune (runs OUTSIDE the bump transaction; legacy '1' stamps cast to epoch
  // 0 and age out). W33: with ALL keys young the age-based DELETE matches 0 rows — prune the
  // oldest excess by stamp ASC so the cap always converges. W96 F2: the age-based DELETE used a
  // `key LIKE 'snowDedup:%'` pattern (full-table scan, exactly what SNOW_RANGE's ordered bounds
  // exist to avoid — see the SNOW_RANGE comment above); it now uses the same range predicate so
  // the key index does the B-tree scan.
  pruneSnowDedupPastCap () {
    const n = getDb().prepare(`SELECT COUNT(*) n FROM meta ${SNOW_RANGE}`).get().n
    if (n > 0) {
      getDb().prepare(`DELETE FROM meta ${SNOW_RANGE} AND CAST(value AS INTEGER) < ?`)
        .run(Date.now() - SNOW_DEDUP_MAX_AGE_MS)
    }
    const nAfterAge = getDb().prepare(`SELECT COUNT(*) n FROM meta ${SNOW_RANGE}`).get().n
    if (nAfterAge > SNOW_DEDUP_CAP) {
      getDb().prepare(`DELETE FROM meta WHERE key IN (SELECT key FROM meta ${SNOW_RANGE} ORDER BY CAST(value AS INTEGER) ASC LIMIT ?)`)
        .run(nAfterAge - SNOW_DEDUP_CAP)
    }
  }
})
