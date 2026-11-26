/**
 * Extracted from src/main/db.js (structure-size ratchet): the explicit write-op list and the
 * ledger-write op set. Pure data — moved verbatim, no behavior change.
 */

// Explicit write-op list: the todo-db:call handler uses it to decide reloadAll+broadcastTodosChanged.
// Do not guess with regexes — write ops like hardDeleteMany/filterDelete/clearCategories were once missed, leaving cross-window data stale.
const WRITE_OPS = new Set([
  'upsert', 'upsertMany', 'commitSyncBatch', 'bumpSnow', 'hardDelete', 'hardDeleteMany', 'setMeta', 'deleteMeta',
  'purgeRecycleBin', 'purgeSeedTodos', 'upsertCategory',
  'filterUpsert', 'filterDelete',
  'planAddMany', 'planUpdateChip', 'planRemoveIds', 'planMoveTask',
  'tomatoAppendMany', 'tomatoUpdateById', 'tomatoRemoveByIds', 'tomatoMigrateFromMeta',
  'planDeleteTask', 'planDeleteTaskDay', 'planPrune', 'settingsRowPut', 'settingsRowPutMany', 'settingsRowDelete',
  'upsertCategoryMany', 'filterUpsertMany', 'setMetaMany',
  // S1 vertical slice (migration v11): work_episodes / source_refs / task_source_links
  'episodePut', 'episodeRemoveIds', 'sourcePut', 'sourceRemoveByIds', 'taskSourcePut', 'taskSourceRemove',
  // pd20 S1 closure (migration v14): work_findings / work_decisions sync as their own entities
  // (manifest rows finding.put/removeIds, decision.put/removeIds — all sync:'full'; oplog capture
  // cases live in db/oplog.js). Without WRITE_OPS membership db.call never ran the appendOplog
  // bridge for these ops, so finding/decision edits never minted delta pointers and NEVER
  // propagated to paired devices via increments.
  'findingPut', 'findingRemoveIds', 'decisionPut', 'decisionRemoveIds',
  // S4 capture door: dedupe-index meta pair via capture.ingest (distinct op name — the manifest's
  // one-op-one-command invariant forbids two commands sharing setMetaMany with meta.putMany).
  'captureIngest'
])
const isWriteOp = op => WRITE_OPS.has(op)

/** Ledger-write ops: any process (App main IPC / CLI direct db) writing these through call()
 *  fires the ledger-changed hook (App broadcasts tomato-records-changed). */
const LEDGER_WRITE_OPS = new Set(['tomatoAppendMany', 'tomatoUpdateById', 'tomatoRemoveByIds', 'tomatoMigrateFromMeta'])

// W76-F2 (M) - DOCUMENTED EXCLUSION, not an omission: the eight manifest-declared sync.* write
// ops (command-manifest.js rows 'sync.*', all declared sync:'local') are deliberately NOT in
// WRITE_OPS: machine-local lifecycle ops (identity, pairing, alias, local restore) must not fire
// the reloadAll+broadcastTodosChanged freshness channel; their UI refresh and durable writes ride
// the lan-sync-bootstrap emitSyncEvent/notifyRenderers and setMeta-class channels already covered.
const SYNC_WRITE_OPS_DELIBERATELY_EXCLUDED = [
  'syncSetEnabled', 'syncSetName', 'syncPairWithCode', 'syncPairRespond',
  'syncPairRequest', 'syncUnpairPeer', 'syncSetPeerAlias', 'syncConflictBackupRestore'
]

module.exports = { WRITE_OPS, isWriteOp, LEDGER_WRITE_OPS, SYNC_WRITE_OPS_DELIBERATELY_EXCLUDED }
