/**
 * db/purge-ops.cjs — purgeRecycleBin / purgeSeedTodos cascade purges (moved verbatim from
 * db.js, structure-size ratchet). Factory binds the live handle, the meta-GC key-family
 * deleters, the bulk-ops reminder prune and the B9 purge-chips scratch setter (the oplog's
 * purgeRecycleBin/purgeSeedTodos expansion reads it synchronously inside call()).
 */
module.exports = function makePurgeOps ({ getDb, deleteSnowDedupKeysFor, deleteChipsSnapshotKeysFor, deleteEstimateKeysFor, pruneFiredReminderKeysFor, setPurgeChips }) {
  // W80-F3: per-task project-assignment meta (`pd.taskProject.v2:<taskId>`) dies with its row,
  // same lifecycle rule as the dedup/snapshot/estimate families below. Exact-key delete
  // (meta-gc.cjs idiom): task ids are renderer-supplied, so no LIKE pattern.
  const deleteTaskProjectKeysFor = (db, ids) => {
    for (const id of ids) {
      db.prepare("DELETE FROM meta WHERE key = 'pd.taskProject.v2:' || ?").run(String(id))
    }
  }
  const purgeRecycleBin = () => {
    const db = getDb()
    // Cascade: recycle-bin plan chips die too; both deletes packaged in a transaction (2026-09-05 P1:
    // a mid-crash would leave ghost rows). Returns purged ids for the oplog's per-id tombstone pointers.
    let ids = []
    const tr = db.transaction(() => {
      ids = db.prepare('SELECT id FROM todos WHERE deleted = 1').all().map(r => r.id)
      // B9: capture doomed chip ids BEFORE the delete — oplog expansion runs post-op when rows are gone.
      setPurgeChips(db.prepare('SELECT id FROM plan_chips WHERE taskId IN (SELECT id FROM todos WHERE deleted = 1)').all().map(r => r.id))
      db.prepare('DELETE FROM plan_chips WHERE taskId IN (SELECT id FROM todos WHERE deleted = 1)').run()
      // main-ipc-3 / D10: dedup fences, snapshot meta and estimate meta all die with the rows
      deleteSnowDedupKeysFor(ids); deleteChipsSnapshotKeysFor(ids); deleteEstimateKeysFor(ids)
      deleteTaskProjectKeysFor(db, ids) // W80-F3: per-task project assignment outlives its row otherwise
      db.prepare('DELETE FROM todos WHERE deleted = 1').run()
    }); tr()
    // W45-F2 (P3): prune AFTER commit — an in-transaction prune survived rollback (LRU erased → reminders re-fired).
    if (ids.length) pruneFiredReminderKeysFor(ids) // D22 (helper in db-bulk-ops.js)
    return ids
  }
  // purgeSeedTodos: cascade contract identical to hardDelete/purgeRecycleBin, transactional; returns purged ids.
  const purgeSeedTodos = () => {
    const db = getDb()
    let ids = []
    const tr = db.transaction(() => {
      ids = db.prepare("SELECT id FROM todos WHERE substr(id, 1, 5) = 'seed_'").all().map(r => r.id)
      setPurgeChips(db.prepare("SELECT id FROM plan_chips WHERE taskId IN (SELECT id FROM todos WHERE substr(id, 1, 5) = 'seed_')").all().map(r => r.id)) // B9: see purgeRecycleBin
      db.prepare("DELETE FROM plan_chips WHERE taskId IN (SELECT id FROM todos WHERE substr(id, 1, 5) = 'seed_')").run()
      // main-ipc-3 / D10: dedup fences, snapshot meta and estimate meta all die with the rows
      deleteSnowDedupKeysFor(ids); deleteChipsSnapshotKeysFor(ids); deleteEstimateKeysFor(ids)
      deleteTaskProjectKeysFor(db, ids) // W80-F3: per-task project assignment outlives its row otherwise
      db.prepare("DELETE FROM todos WHERE substr(id, 1, 5) = 'seed_'").run()
    }); tr()
    if (ids.length) pruneFiredReminderKeysFor(ids) // D22 + W45-F2 (P3): post-commit prune, rollback-safe like purgeRecycleBin
    return ids
  }
  return { purgeRecycleBin, purgeSeedTodos }
}
