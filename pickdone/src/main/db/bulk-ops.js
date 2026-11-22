/* Main-internal bulk variants + sync-side raw reads for the LAN-sync apply path: a first-sync
 * snapshot can carry hundreds of categories/plans/filters and the per-row ops commit one
 * transaction per row, starving sync rounds the same way per-row todo commits did. Same no-op
 * suppression semantics as their single-row counterparts; the result is the list of ids that
 * actually changed (feeds the oplog's row-granular deltas). NOT renderer-callable (not in
 * ALLOWED_RENDERER_OPS) — reachable only via main-internal db.call. getOps is lazy because OPS
 * references this module's entries before the literal finishes evaluating.
 *
 * Sync-side raw reads (2026-09-20 M1/M3 round): the user-facing list ops (getAllCategories /
 * planAll / filterList) return the hydrated APP shape and hide tombstones, which starved the
 * sync layer of both the raw row columns (categories) and the tombstone rows (all three) it
 * needs for row-shape apply and delete-wins LWW. These reads expose the raw rows; keep them
 * here (not db.js) — db.js is size-ratcheted and these are sync-internal. */
const log = require('electron-log')
require('../log-isolation') // test isolation: redirect electron-log file transport
const categoryOps = require('../db-category-ops') // W42-F2: guard refusals live on the module exports, not the OPS map
const { isBlankishName } = require('../blankish-name.cjs')

module.exports = (getDb, getOps) => ({
  // Sync-5 result-awareness (moved from db.js, structure-size ratchet): both ops return the
  // ids PHYSICALLY deleted ([] for an absent id) — the oplog keys its tombstone pointers off
  // this, so a hardDelete of an id that was never here emits no phantom delta (it used to
  // return true unconditionally and told peers to delete a row they may still hold live).
  // Cascaded cleanups stay unconditional (orphans from a partial earlier delete must still
  // die); only the todo row's own DELETE decides the result. Same transaction packaging as
  // before (a crash between the statements must not leave orphan plan_chips).
  hardDelete: id => {
    let ids = []
    const gc = require('./meta-gc.cjs')(getDb)
    const tr = getDb().transaction(() => {
      getDb().prepare('DELETE FROM plan_chips WHERE taskId=?').run(String(id))
      gc.deleteSnowDedupKeysFor([id]); gc.deleteChipsSnapshotKeysFor([id]); gc.deleteEstimateKeysFor([id])
      if (getDb().prepare('DELETE FROM todos WHERE id = ?').run(id).changes > 0) ids = [String(id)]
    })
    tr()
    // W45-F2 (P3): prune AFTER a successful commit — inside the transaction an exception
    // rolled the DB back but the scheduler's in-memory LRU watermark stayed erased, so an
    // already-fired reminder re-fired after a restart. Prune only the ids that physically
    // died, only once the delete is durable.
    if (ids.length) pruneFiredReminderKeysFor(getDb, ids)
    return ids
  },
  hardDeleteMany: ids => {
    // W76-F2: Array.isArray sibling check (same convention as upsertCategoryMany) - a bare
    // string id silently degraded into per-character String() deletes and returned a plausible
    // [] instead of failing loudly at the call boundary.
    if (!Array.isArray(ids)) throw new Error('[TodoDB] hardDeleteMany: ids must be an array, got ' + typeof ids)
    const deleted = []
    const gc = require('./meta-gc.cjs')(getDb)
    const tr = getDb().transaction(() => ids.forEach(i => {
      getDb().prepare('DELETE FROM plan_chips WHERE taskId=?').run(String(i))
      gc.deleteSnowDedupKeysFor([i]); gc.deleteChipsSnapshotKeysFor([i]); gc.deleteEstimateKeysFor([i])
      if (getDb().prepare('DELETE FROM todos WHERE id = ?').run(i).changes > 0) deleted.push(String(i))
    }))
    tr()
    // W45-F2 (P3): same post-commit placement as hardDelete (rollback must not erase the LRU).
    if (deleted.length) pruneFiredReminderKeysFor(getDb, deleted)
    return deleted
  },
  // W42-F2 (P3): the D13 per-row rejected contract (settingsRowPutMany/planAddMany/tomatoAppendMany
  // precedent) for the two remaining bulk ops. The write-bottleneck guards (upsertCategory's
  // structure/blank-name guards; filterUpsert's W41-F2 blank-name INSERT guard) refuse rows as a
  // house no-op `false` — the old wrappers folded those rows into a silent drop while the caller
  // (sync flushOne) acked the segment and the sender's watermark advanced past them: a permanent,
  // invisible two-end divergence. Now every refusal rides the returned accepted array as a
  // NON-enumerable `rejected` list ({index, id, reason}) so sync-apply-flush.flushOne quarantines
  // exactly those rows and the relay cursor holds below them. Identical-content no-op
  // suppressions (also `false`) are NOT rejections — the row already exists byte-identically, so
  // the ack may advance; the wrappers distinguish the two via the guard-error surfaces.
  upsertCategoryMany: list => {
    if (!Array.isArray(list)) throw new Error('[TodoDB] upsertCategoryMany: list must be an array, got ' + typeof list)
    const changed = []
    const rejected = []
    // W76-F2 (M-H): poison-pill containment - categories.id is a TEXT PRIMARY KEY (SQLite permits
    // NULL); a row with an undefined id binds undefined into better-sqlite3 and THROWS, unwinding
    // the whole transaction: one malformed row used to lose the entire segment while the sync
    // flush contract expects a per-row rejected channel. Refuse the row per-row instead and
    // quarantine any unexpected per-row throw to just that row.
    const tr = getDb().transaction(() => list.forEach((c, i) => {
      if (!c || c.id == null || c.id === '') {
        rejected.push({ index: i, id: c && c.id, reason: 'CATEGORY_MISSING_ID: a bulk category row without an id is refused (TEXT PK must not mint a NULL-id row)' })
        return
      }
      try {
        if (getOps().upsertCategory(c) !== false) {
          changed.push(c.id)
        } else {
          // W42-F2: surface the write-bottleneck guard's structured refusal (blank-name guard
          // lives on the category-ops module exports, NOT on the OPS delegate map).
          const guard = categoryOps.lastCategoryGuardError
          if (guard) rejected.push({ index: i, id: c && c.id, reason: (guard.code ? guard.code + ': ' : '') + (guard.message || guard.code || 'category guard refusal') })
        }
      } catch (e) {
        rejected.push({ index: i, id: c.id, reason: 'ROW_ERROR: ' + (e && e.message ? e.message : String(e)) })
      }
    }))
    tr()
    if (rejected.length) log.warn('[TodoDB] upsertCategoryMany: rejected ' + rejected.length + ' of ' + list.length + ' rows (' + rejected.map(r => r.reason).join('; ').slice(0, 300) + ')')
    Object.defineProperty(changed, 'rejected', { value: rejected, enumerable: false })
    return changed
  },
  filterUpsertMany: list => {
    if (!Array.isArray(list)) throw new Error('[TodoDB] filterUpsertMany: list must be an array, got ' + typeof list)
    const changed = []
    const rejected = []
    const upsert = getOps().filterUpsert
    const tr = getDb().transaction(() => list.forEach((f, i) => {
      const r = upsert(f)
      if (r !== false) { changed.push(r); return }
      // db-filter-ops is outside this module's boundary (W41-F2/W51-F2 own that guard), so its
      // blank-name refusals are mirrored here by their exact predicates:
      //  (1) no-id INSERT path (W41-F2): a false with a blank/whitespace-only name on a row
      //      WITHOUT an id is a guard refusal;
      //  (2) explicit-id INSERT fallback (W51-F2, db-filter-ops "if (blankName) return false"
      //      under info.changes === 0): a false with a blank name on an id ABSENT locally is
      //      the same guard refusal. (The UPDATE path never refuses blank names - it keeps
      //      cur.name - so a false on an EXISTING id with a blank name stays the
      //      identical-content no-op suppression, not a rejection; and the UPDATE has no
      //      deleted filter, so "row absent" is exactly what sends the op down the fallback.)
      // Any other false remains the identical-content no-op suppression (not a rejection).
      const blankName = !f || isBlankishName(String(f.name || '').slice(0, 50))
      if (!f || !f.id) {
        if (blankName) rejected.push({ index: i, id: null, reason: 'FILTER_BLANK_NAME: a new filter row refuses a blank/whitespace-only name' })
      } else if (blankName && !getDb().prepare('SELECT 1 FROM filters WHERE id = ?').get(f.id)) {
        rejected.push({ index: i, id: f.id, reason: 'FILTER_BLANK_NAME: an absent filter row refuses a blank/whitespace-only name (explicit-id INSERT fallback)' })
      }
    }))
    tr()
    if (rejected.length) log.warn(`[TodoDB] filterUpsertMany: rejected ${rejected.length} of ${list.length} rows (${rejected.map(r => r.reason).join('; ').slice(0, 300)})`)
    Object.defineProperty(changed, 'rejected', { value: rejected, enumerable: false })
    return changed
  },
  // RAW category rows (row shape: id/name/color/createdAt/sort/isFolder/parentId/deleted/deletedAt/
  // updatedAt), tombstones included — the sync hydration/apply path must never see the hydrated
  // app shape (categoryName/...), which upsertCategory cannot bind (M1).
  categoriesAllRows: () => getDb().prepare('SELECT * FROM categories').all(),
  // Tombstone-only reads (M3): a LOCALLY deleted chip/filter must take part in inbound LWW like a
  // settings/tomato tombstone, otherwise ANY older peer live row resurrects it.
  planTombstones: () => getDb().prepare('SELECT id, updatedAt, deletedAt FROM plan_chips WHERE deleted = 1').all(),
  filterTombstones: () => getDb().prepare('SELECT id, updatedAt, deletedAt FROM filters WHERE deleted = 1').all(),
  // D22 (P3, 2026-10-02): drop fired-reminder watermark entries for physically deleted taskIds —
  // hardDelete/hardDeleteMany/purgeRecycleBin cascade snowDedup/chips/estimate families but never
  // touched the scheduler's `firedReminders:` meta blob, whose entries outlived their tasks
  // forever. Chosen option: prune the blob HERE at delete time (the in-process LRU in scheduler.js
  // keeps its stale entry harmlessly — it only dedupes; reloadAll re-loads from meta). Blob format
  // owned by scheduler.js: JSON array of [key, ts], keys `taskId:offset`. Legacy non-JSON blobs
  // are left untouched rather than mis-parsed. W45-F2 (P3): callers run this AFTER a successful
  // commit (never inside the transaction — a rollback must not leave the scheduler's in-memory
  // LRU erased while the DB rows survive); a prune failure must never fail the delete.
  pruneFiredReminderKeysFor: ids => pruneFiredReminderKeysFor(getDb, ids),
})

// D22 (P3, 2026-10-02): drop fired-reminder watermark entries for physically deleted taskIds —
// hardDelete/hardDeleteMany cascade snowDedup/chips/estimate families but never touched the
// scheduler's `firedReminders:` meta blob, whose entries then outlived their tasks forever.
// Minimal duplicate of db.js pruneFiredReminderKeysFor (db-meta-gc.cjs is outside this module's
// ratchet boundary): JSON-array blob only (legacy packed blobs are left untouched), runs after
// the caller's delete transaction has committed (W45-F2: rollback-safety for the scheduler LRU),
// and a prune failure must never fail the delete.
function pruneFiredReminderKeysFor (getDb, ids) {
  try {
    const list = (Array.isArray(ids) ? ids : [ids]).map(String)
    if (!list.length) return
    // W24 fix (2026-10-31): the meta-blob prune alone left the scheduler's in-memory LRU holding
    // the deleted task's entries — the next flushFiredNow() re-packed the WHOLE LRU (deleted
    // entries included) into meta, resurrecting exactly what this prune had removed. The LRU is
    // scheduler.js's private state, so the scheduler exposes pruneFired(taskIds) and the delete
    // path calls it here (lazy require: db.js → this module loads before scheduler; scheduler's
    // own db.js require stays lazy, so no cycle materializes). Best-effort like the blob prune.
    try {
      const sched = require('../scheduler')
      if (typeof sched.pruneFired === 'function') sched.pruneFired(list)
    } catch { /* the watermark is advisory */ }
    const row = getDb().prepare("SELECT value FROM meta WHERE key = 'firedReminders:'").get()
    const raw = row && row.value
    if (typeof raw !== 'string' || !raw.startsWith('[')) return
    const arr = JSON.parse(raw)
    if (!Array.isArray(arr)) return
    const kept = arr.filter(entry => {
      const k = String((Array.isArray(entry) && entry[0]) || '')
      return !list.some(id => k.startsWith(id + ':'))
    })
    if (kept.length !== arr.length) getDb().prepare("UPDATE meta SET value = ? WHERE key = 'firedReminders:'").run(JSON.stringify(kept))
  } catch { /* the watermark is advisory */ }
}
