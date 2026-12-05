/** Restore stamping + reporting tables for SettingsDataTab.vue (2026-12-04 size split; moved
 *  verbatim, no behaviour change). META_RESTORE_PREFIXES stays in the SFC (source-contract pin). */

/** Restore = the user wants the backup's data to win. Live rows carry their backup-time
 *  updateTime + status:'sync', so LAN LWW instantly reverts the restore against any peer
 *  holding newer rows — LIVE rows are stamped dirty ('update') with a fresh updateTime so
 *  restored data wins. TOMBSTONES follow the Sync-14 doctrine implemented by the startup
 *  recovery path (src/main/dbRecovery.cjs restoreTodoRowsFromCriticalBackup): a restored
 *  tombstone KEEPS its backup deletedAt (epoch-oldest 1 when absent) and gets updateTime:1,
 *  so a peer that legitimately re-created the task after the backup wins the next LWW round.
 *  Stamping tombstones fresh (updateTime:now) used to make the UI restore win LWW and flip
 *  the peer's re-created task back to deleted — cross-device data loss.
 *  (Only todo rows carry the sync ledger; settings/category/habits restore via store commits.) */
export function restoreStampRow (row, now = null) {
  if (!row || typeof row !== 'object') return row
  const deleted = !!(row.delete || row.deleted)
  return deleted
    ? { ...row, delete: 1, deletedAt: row.deletedAt || 1, updateTime: 1 }
    : { ...row, status: 'update', updateTime: now || Date.now() }
}

/** B2 (2026-09-26): filter/plan rows keep their backup-time updatedAt in the DB, and filterUpsert/
 *  planAddMany preserve explicit stamps — on a LAN-sync peer holding newer rows the restore lost
 *  LWW instantly. Re-stamp the row's updatedAt fresh (batched per restore) so restored rows win.
 *  filterUpsert's content no-op suppression keeps unchanged rows untouched; changed rows land
 *  fresh and win, matching the restore-wins semantics above. */
export function restoreStampLww (row, now) {
  if (!row || typeof row !== 'object') return row
  return { ...row, updatedAt: now }
}

/** Restore-failure reporting: the `failed` list carries INTERNAL segment names ('planChips',
 *  'metaState', 'evtRows', ...). Raw camelCase keys are developer vocabulary — map each to a
 *  localized label (statsE.SettingsModal.seg*) and fall back to the raw name for anything
 *  unknown, so a future segment name still surfaces instead of vanishing. */
export const SEG_LABEL_KEYS = {
  settings: 'segSettings',
  category: 'segCategory',
  habits: 'segHabits',
  todo: 'segTodo',
  tomato: 'segTomato',
  filters: 'segFilters',
  planChips: 'segPlanChips',
  metaState: 'segMetaState',
  evtRows: 'segEvtRows',
  evtMeta: 'segEvtMeta',
  // backup-collector degraded-segment names (todoBackup.js) share the same toast vocabulary
  planState: 'segPlanChips'
}

/** Display normalization: Windows drive paths may arrive with either separator (IPC strings
 *  are path.join-built, but legacy stored blobs keep forward slashes). Render every drive path
 *  with the native backslash so stacked rows never mix `F:\...` and `F:/...`. */
export function displayPath (p) {
  const s = String(p || '')
  return /^[A-Za-z]:\//.test(s) ? s.replace(/\//g, '\\') : s
}

