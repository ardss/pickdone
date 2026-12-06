/** Pure records/tombstone merge helpers for the habits store.
 *  Re-exported from shared/habits/records-merge.mjs so desktop renderer, main-process
 *  cross-platform bridge, web client, and mobile client share one single implementation. */
export {
  normalizeHabitRecords,
  isStaleExternalRound,
  unionMaxRecords,
  unionUncheckedAt,
  filterUncheckedDays,
  mergeHabitRecords,
  unionMoments,
  mergeHabitTombstones,
  applyHabitTombstones,
  pruneSupersededTombstones,
  mergeMomentTombstones,
  applyMomentTombstones,
  habitRecordMapsEqual,
  mergeHabitRow
} from '../../../../shared/habits/records-merge.mjs'
