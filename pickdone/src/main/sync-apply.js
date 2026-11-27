'use strict'
/**
 * Sync apply pipeline (extracted from lan-sync-bootstrap.js, round-3 review line ratchet).
 *
 * Everything that turns an INBOUND sync row into local writes lives here:
 *   - hydration caches + hydrateRow (oplog pointer -> merge-ready row, egress filters)
 *   - the LWW apply pipeline (clock-skew clamp, merge rules via shared/sync-core, conflict-copy
 *     materialization, userId normalization, ghost-tombstone guard)
 *   - the buffered bulk-write flush (per-op isolation: a poison-pill row must not wedge apply
 *     AND flush forever)
 *
 * The bootstrap owns the module-level `state` singleton (swappable by tests via __test); every
 * function here takes `state` as its first argument so behavior is identical for production and
 * the test harness. Merge rules come from shared/sync-core only (transport-adapter boundary).
 */

const log = require('electron-log')
require('./log-isolation') // test isolation: redirect electron-log file transport into TODO_DB_DIR/TODO_USER_DATA_DIR
const mergeCore = require('../../shared/sync-core/merge.mjs')
// D20-DOMB1: pure milestone-blob scrub shared with the CLI purge (shared/milestone-gc.mjs).
const { scrubMilestoneBlob } = require('../../shared/milestone-gc.mjs')
// Arch review 2026-09-22 rec #3: the ingress clamp window is the SHARED constant — the same // window/semantics as the command-bus explicit-stamp clamp (see stamp-clamp.js).
const { STAMP_CLAMP_MS } = require('./stamp-clamp')
const { SYNC_OPLOG_KEEP, oplogKeepLimit } = require('./db/oplog') // D3 2026-09-24: oplog page size derives from the ring retention (was bare 10000s)
// S4 adjudication layer (delete-vs-edit user-visible rulings) + the conflict-surfacing
// helpers moved out of this file (meta conflict backup trio, S2 causal receive seam) to
// honor the structure-size ratchet (only-split-never-grow).
const adjudicate = require('./sync/adjudicate')
// F4 (2026-10-17): remote category tombstones must cascade saved filters like a local delete does
// (renderer purgeFiltersForVictims / CLI deleteCategory P1-3) — the doomed-filter selection plus
// the stamped catFiltersBak backup core lives in db-category-ops (store-free main-process core).
const categoryOps = require('./db-category-ops')

// Hydration layer (entity classification + per-pass caches + hydrateRow) lives in // sync-apply-hydrate.js (structure-size ratchet, verbatim move) — re-exported below so the // bootstrap and the test harness keep their single require surface.
const {
  SYNCABLE_ENTITIES,
  SECURITY_LOCK_KEY,
  TOMB_FALLBACK_LOOKUP,
  isAnnounceMetaKey,
  META_CONFLICT_BACKUP_PREFIX,
  isMachineLocalMetaKey,
  isSyncBlobMetaKey,
  isMachineLocalSettingKey,
  createHydrationCache,
  hydrateRow,
  tombstoneResurrectCopy, // 2026-10-08 tombstone-vs-live resurrection bridge (payload compare lives in hydrate)
} = require('./sync-apply-hydrate')

/**
 * The twin-door write door (busFor/busWrite) + the buffered bulk-write drain
 * (flushPendingWrites, poison-row quarantine) moved VERBATIM to ./sync-apply-flush.js
 * (structure-size ratchet, same doctrine as the hydrate/content/adjudicate splits) —
 * destructured here so every internal call site and the re-exported surface is unchanged.
 */
const { busWrite } = require('./sync-apply-flush')

// S4/META-BACKUP: META_CONFLICT_BACKUP_CAP + the meta conflict backup trio now live in
// ./sync-adjudicate.js (size ratchet move); re-exported below for the existing import surface.
const META_CONFLICT_BACKUP_CAP = adjudicate.META_CONFLICT_BACKUP_CAP
// MS-collision fix (2026-09-26): process-lifetime monotonic counter for THIS file's
// conflict-copy-id suffixes (the meta-backup key counter moved with writeMetaConflictBackup;
// uniqueness is per key namespace, so two counters are equivalent).
let backupSeq = 0
// rowContentDiffers lives in sync-apply-content.js (structure-size ratchet, verbatim move):
const { rowContentDiffers } = require('./sync/apply-content')
// F1 (2026-10-21): array-shaped user-data meta blobs (projectMilestones:<catId>,
// projectDocs:<catId>) used to sync whole-key LWW — concurrent adds meant the writer's blob
// silently swallowed the loser's entries. Entry-level union merge in shared/blob-union-merge.mjs;
// D2: isUnionMergeContentNoOp — a legacy local serialization no longer echoes a per-round write.
const { isUnionMergeMetaKey, mergeBlobMetaValue, isUnionMergeContentNoOp } = require('../../shared/blob-union-merge.mjs')
// PD20 (2026-11-05): the `file`-provider source-ref gate — a local absolute path never egresses
// (hydrate) and is refused on ingress by the same shared predicate (single source).
const { isMachineLocalSourceRef } = require('../../shared/machine-local-keys.mjs')

/**
 * Local account id (round-3 review, item: userId passthrough). Inbound rows carry the PEER's
 * userId verbatim — cross-account pollution plus an identifier leak. Determined from the local
 * todos' userId (the same value renderer genTaskId stamps); falls back to the offline default
 * profile id (renderer utils/core.js loadLocalUser). Memoized per sync session: the local
 * account never changes while the node runs.
 */
// D11 finding 16: durable memo for the discovered account id. The in-memory `state.localUserId`
// dies with the process — an empty todos table on the NEXT session (user deleted every task, or a // restore landed before the first sync round) used to fall back to the 840001 offline default even // though this device's real account id was known before. 'sync.*' is machine-local
// (shared/machine-local-keys.mjs), so the memo never egresses.
const LOCAL_USER_ID_META_KEY = 'sync.localUserId'

function localUserId (state) {
  if (state.localUserId != null) return state.localUserId
  try {
    for (const t of state.db.call('getAll', { deleted: null }) || []) {
      if (t && t.userId != null) {
        state.localUserId = t.userId
        persistLocalUserId(state, t.userId)
        return state.localUserId
      }
    }
  } catch { /* fall through to the durable memo / default */ }
  try {
    const persisted = Number(state.db.call('getMeta', LOCAL_USER_ID_META_KEY))
    if (Number.isFinite(persisted) && persisted > 0) { state.localUserId = persisted; return state.localUserId }
  } catch { /* fall through to the default */ }
  state.localUserId = 840001
  return state.localUserId
}

/** Best-effort durable write of a DISCOVERED id (never the 840001 guess — that is a default,
 *  not evidence). Machine-local meta, so no sync round is kicked for it. Routes through the
 *  bus facade like every sync-apply write (single-write-gate). */
function persistLocalUserId (state, id) {
  try {
    if (Number(state.db.call('getMeta', LOCAL_USER_ID_META_KEY)) !== Number(id)) {
      busWrite(state, 'setMeta', [LOCAL_USER_ID_META_KEY, String(id)])
    }
  } catch { /* the scan result still applies for this session */ }
}

/** D20-DOMB1: scrub dead task ids from every projectMilestones:<catId> meta blob (pure logic in
 *  shared/milestone-gc.mjs; writes through the sync write door). Mirrors cli/lib.js purgeBin:
 *  every blob's taskIds, no backup copy, corrupt blobs left alone. @returns blobs rewritten. */
function scrubMilestoneBlobsFor (state, taskIds) {
  const dead = taskIds instanceof Set ? taskIds : new Set(taskIds)
  if (!dead.size) return 0
  let scrubbed = 0
  for (const k of state.db.call('listMetaKeys') || []) {
    if (!String(k).startsWith('projectMilestones:')) continue
    const next = scrubMilestoneBlob(state.db.call('getMeta', k), dead)
    if (next == null) continue
    try { busWrite(state, 'setMeta', [k, next]); scrubbed++ } catch { /* best-effort */ }
  }
  return scrubbed
}

/**
 * LWW clock-skew clamp (single choke point for ALL inbound rows: increments and snapshot chunks
 * both land here). A peer whose clock runs far ahead would otherwise stamp every future conflict
 * in its favor forever. Clamp the comparison keys (updatedAt/deletedAt) to `now` when they are
 * more than SKEW_CLAMP into the future. Round-3 review: when the clamp engages, the PAYLOAD
 * fields written to disk are normalized to the clamped values too — the stored row MUST NOT keep
 * a future updateTime, or the clamped-arrival winner later loses to nothing and silently reverts
 * the local user's real newer edit on the next re-push of the stale row. The "don't touch
 * payload" rule holds only on the non-skew path (row returned verbatim).
 */
const SKEW_CLAMP_MS = STAMP_CLAMP_MS
// P3 (wave-A, 2026-09-21): a non-numeric/garbage stamp (NaN, strings that don't parse) reads as // epoch 0 for comparison so a poisoned payload can never propagate NaN into the LWW comparisons // (NaN > limit is false, which used to let a NaN stamp sail through untouched).
const stampNum = v => { const n = Number(v); return Number.isFinite(n) ? n : 0 }
// P1-1 (wave-A, 2026-09-21): the future detection now includes the PAYLOAD stamps too — a // skewed/malicious peer could push a category/tomato/plan row whose top-level comparison keys // look sane while `data.updatedAt` carried a year-2100 stamp; the row would land with that
// future age baked in and win LWW against every honest edit forever.
function clampSkew (row) {
  if (!row || typeof row !== 'object') return row
  const now = Date.now()
  const limit = now + SKEW_CLAMP_MS
  const d = (row.data && typeof row.data === 'object') ? row.data : null
  const future = (stampNum(row.updatedAt) > limit) || (stampNum(row.deletedAt) > limit) ||
    (d && (stampNum(d.updateTime) > limit || stampNum(d.deletedAt) > limit || stampNum(d.updatedAt) > limit))
  if (!future) return row
  const out = {
    ...row,
    updatedAt: stampNum(row.updatedAt) > limit ? now : row.updatedAt,
    deletedAt: stampNum(row.deletedAt) > limit ? now : row.deletedAt,
  }
  if (d) {
    const dd = { ...d }
    if (stampNum(dd.updateTime) > limit) dd.updateTime = now
    if (stampNum(dd.deletedAt) > limit) dd.deletedAt = now
    // Bus-stamps fix (2026-09-22): tomato/plan/filter/category hydrate their data as the RAW // ROW, which carries the SAME `updatedAt` column the comparison key was taken from — the // flush write path persists that data stamp verbatim (tomatoAppendMany / planAddMany keep
    // an explicit positive updatedAt; the category branch prefers d.updatedAt). Clamping only // the top-level keys used to let the winner land with a future data.updatedAt, which the // next egress hydrate then pushed to every peer as the row's age.
    if (stampNum(dd.updatedAt) > limit) dd.updatedAt = now
    // P3: normalize present-but-garbage stamp fields on the clamp path (the non-skew path
    // still returns the row verbatim — see the contract comment above).
    for (const f of ['updateTime', 'deletedAt', 'updatedAt']) {
      if (dd[f] !== undefined && dd[f] !== null && !Number.isFinite(Number(dd[f]))) dd[f] = 0
    }
    out.data = dd
  }
  return out
}

/** Content key for conflict-copy dedup + the dedup scan both live in sync-apply-content.js
 *  (D18 structure-size ratchet move; sync-apply.js re-exports them — tests import from here). */
const { hasEquivalentConflictCopy } = require('./sync/apply-content')

/**
 * S4: user-visible delete-vs-edit adjudication — thin delegate into ./sync-adjudicate.js.
 * Flag-gated (double opt-in, default OFF), records the ruling without ever changing the v1
 * outcome; failures are counted into the round summary, never swallowed, never fatal.
 */
function adjudicateDeleteEditS4 (state, payload) {
  adjudicate.adjudicateDeleteEditOutcome(state, payload, busWrite)
}

/**
 * P1-5: persist one losing meta value under a dated backup key — implementation moved to
 * ./sync-adjudicate.js (size ratchet, verbatim logic + D17 prune order); shim keeps the
 * in-file call surface unchanged.
 */
function writeMetaConflictBackup (state, key, value) {
  adjudicate.writeMetaConflictBackup(state, key, value, busWrite)
}
// W31 F3 (2026-11-01): the S1 probe below used to run revisionsList PER ENVELOPE ROW (synchronous
// better-sqlite3 on the main thread — thousands-row relay pulls stalled IPC). Memoized per ingest
// pass on applyRowInner's pass cache: ≤1 probe per distinct id per pass; a "no head" answer stands
// for the pass (the LWW fall-through is the conservative path for mid-pass-recorded heads anyway).
function revHeadExists (state, cache, id) {
  if (!cache.__revHeads) cache.__revHeads = new Map()
  const key = String(id)
  if (!cache.__revHeads.has(key)) cache.__revHeads.set(key, (state.db.call('revisionsList', { entityId: key, limit: 1 }) || []).length > 0)
  return cache.__revHeads.get(key)
}

function applyRowInner (state, incoming) {
  if (!incoming || !SYNCABLE_ENTITIES.has(incoming.entity)) return false
  // Defensive: a '*gc*' oplog marker must never surface as an appliable row id (see hydrateRow).
  if (String(incoming.id) === '*gc*') return false
  incoming = clampSkew(incoming)
  // PD20 (2026-11-05) ingress mirror of the egress gate: a `file`-provider source ref (local
  // absolute path) never egresses, and a legacy/crafted peer row carrying one is refused here —
  // machine-local content must not be writable by a peer either (round-3 review doctrine).
  if (incoming.entity === 'source' && incoming.data && isMachineLocalSourceRef(incoming.data.providerId, incoming.data.externalId)) return false
  const entity = incoming.entity
  // Locate the local counterpart for LWW comparison (cached: one entity-list read per ingest pass)
  const cache = state.applyCache || createHydrationCache(state)
  let localRow = null
  if (entity === 'todo') {
    const t = cache.todo(incoming.id)
    // Provenance (protocol v3): localRow.author = the stored row's author; incoming.author =
    // the wire's top-level author (hydrateRow egress). Unknown (''/undefined) = pre-v7 legacy
    // — the merge layer treats unknown-vs-anything as divergent (conservative).
    if (t) localRow = { updatedAt: t.updateTime || 0, deleted: !!t.delete, deletedAt: t.deletedAt || 0, data: t, author: t.syncAuthor || '' }
  } else if (entity === 'setting') {
    // Egress gate mirrored on ingress (round-3 review): a peer must never WRITE securityLock*
    // rows here — the password/question ciphertext is strictly local.
    if (isMachineLocalSettingKey(incoming.id)) return false
    const r = cache.setting(incoming.id)
    // settingsRowsAll (deliberately) includes tombstones: a LOCAL tombstone must take part in the
    // merge as a real row, otherwise an older remote live row wins LWW against "missing" and
    // resurrects what the user deleted here (delete-wins never gets a chance to hold).
    if (r) localRow = { updatedAt: r.updatedAt, deleted: !!r.deleted, deletedAt: r.deletedAt || 0, data: { key: r.key, value: r.value } }
  } else if (entity === 'meta') {
    // GAP-A fix (2026-09-19): see the isMachineLocalMetaKey/isSyncBlobMetaKey comments above.
    if (isMachineLocalMetaKey(incoming.id) || isSyncBlobMetaKey(incoming.id)) return false
    const localVal = cache.meta(incoming.id)
    if (localVal == null && incoming.deleted) return false
    // deleteMeta only fires on a device still holding a live value (re-landing an already-applied
    // delete would re-log an oplog pointer and echo between peers forever).
    // Local LWW age = latest local oplog ts for the key (per-pass cached scan; meta has no stamp
    // column). B13: age 0 is only honest for an ABSENT local value — a LIVE key whose pointers
    // were ring-trimmed must not let a stale peer row win blind, so an age-unknown live key is
    // refused unless the inbound stamp is provably newer than the ring's floor (D11 finding 4:
    // a stamp above metaFloorTs proves the peer's edit postdates our trimmed pointer — accept
    // with age = floor; at/below the floor stays refused, a local edit re-logs a pointer).
    const tsMap = cache.metaTs()
    if (localVal != null && !tsMap.has(incoming.id) && !isAnnounceMetaKey(incoming.id)) {
      // tomatoRunAnnounce.* are exempt: ephemeral per-device status beacons whose pointers trim
      // almost immediately — "age unknown" is their steady state, not a red flag.
      if (stampNum(incoming.updatedAt) <= cache.metaFloorTs()) {
        log.warn('[LanSync] meta local age unknown (oplog pointer trimmed) for live key', incoming.id, '— inbound row refused this round (stamp not provably newer than the trimmed-pointer floor)')
        return false
      }
      localRow = { updatedAt: cache.metaFloorTs(), deleted: false, deletedAt: 0, data: { key: incoming.id, value: localVal } }
    } else {
      localRow = { updatedAt: tsMap.get(incoming.id) || 0, deleted: false, deletedAt: 0, data: { key: incoming.id, value: localVal } }
    }
  } else if (entity === 'episode' || entity === 'source' || entity === 'tasksource' || entity === 'finding' || entity === 'decision') {
    // PD20 (2026-11-05): category-doctrine local lookup — the raw row tables carry real
    // updatedAt/deleted/deletedAt columns (episodeAllRows/sourceAllRows/taskSourceAllRows), so
    // a live row AND a locally tombstoned row both take part in LWW with their honest ages.
    const r = cache[entity](incoming.id)
    if (r && !r.deleted) localRow = { updatedAt: r.updatedAt || 0, deleted: false, deletedAt: 0, data: r }
    else if (r) localRow = { updatedAt: r.updatedAt || 0, deleted: true, deletedAt: r.deletedAt || 0, data: null }
  } else if (entity === 'tomato' || entity === 'plan' || entity === 'filter') {
    // Manifest-documented tombstone-fallback shape (TOMB_FALLBACK_LOOKUP): live row first, then
    // the entity's tombstone read. Per-entity history that forced this shape:
    //   X1 (2026-09-20, tomato): a LOCAL tomato tombstone must take part in LWW — it used to read
    //   as "absent" (tomatoAll filters deleted=0) and a peer's stale live row resurrected the
    //   record via tomatoAppendMany (deleted=0 upsert).
    //   F3a/F3b (2026-09-20, plan/filter): planAll/filterList now SELECT updatedAt — known local
    //   age, real LWW (the old ageUnknown refusal silently dropped every peer chip/filter edit).
    //   M3 (2026-09-20, plan/filter): tombstone fallback — a locally deleted chip/filter must hold
    //   delete-wins against older peers.
    const keys = TOMB_FALLBACK_LOOKUP[entity]
    const r = cache[keys.live](incoming.id)
    if (r) localRow = { updatedAt: r.updatedAt || 0, deleted: false, deletedAt: 0, data: r }
    else {
      const t = cache[keys.tomb](incoming.id)
      if (t) localRow = { updatedAt: t.updatedAt || 0, deleted: true, deletedAt: t.deletedAt || 0, data: null }
    }
  } else if (entity === 'category') {
    // M1/M3 (2026-09-20): categoriesAllRows is the raw ROW table (tombstones included), so a
    // LOCALLY deleted category takes part in LWW — previously it read as absent and ANY inbound
    // live row resurrected it. W91 F3 (P3): pre-D5 deletedAt=0 falls back to updatedAt (LWW).
    const r = cache.category(incoming.id)
    if (r && !r.deleted) localRow = { updatedAt: r.updatedAt || 0, deleted: false, deletedAt: 0, data: r }
    else if (r) localRow = { updatedAt: r.updatedAt || 0, deleted: true, deletedAt: r.deletedAt || r.updatedAt || 0, data: null }
  }
  // Symmetric tie-breaks (merge.mjs compareRecency): the local side must carry THIS device's
  // id so a full LWW tie resolves to the same winner on both peers instead of flip-flopping
  // on insertion order (loop fix 2026-09-18; inbound rows are stamped with the sender's id
  // at the transport boundary in lan-sync-bootstrap).
  if (localRow && localRow.deviceId == null && state.deviceId) localRow.deviceId = state.deviceId
  // 2026-10-08 tombstone-vs-live (plan/filter twin of the todo tombstoneResurrectCopy guard, D24):
  // plan/filter tombstones hydrate with data:null (no content to copy), so the todo-style
  // conflict-copy minting path cannot apply — and planAddMany's `ON CONFLICT ... SET deleted=0`
  // upsert then SILENTLY resurrected the deleted chip/filter whenever a peer live row won LWW.
  // When the local delete is FRESHER than the inbound live edit (deletedAt > updatedAt — the peer
  // authored its edit before our deletion and simply had not seen it), delete-wins keeps the
  // tombstone instead of resurrecting.
  // S4: this keep used to be completely silent — record the explicit ruling + surface it
  // (flag-gated; flag off → byte-identical silence).
  // W40-F2 (P3): tomato joins the tie-keep branch — its local landing gate (db-tomato-ops
  // tomatoAppendMany) is deliberately >= for LOCAL CI timing, so an exact-stamp stale replay
  // that fell to generic LWW resurrected the deleted ledger row. Inbound side only.
  if ((entity === 'plan' || entity === 'filter' || entity === 'tomato') && localRow && localRow.deleted &&
      incoming && !incoming.deleted && stampNum(localRow.deletedAt) >= stampNum(incoming.updatedAt)) {
    // W8 fix (2026-10-25): the guard was strict `>`, so an EXACT-STAMP tie (deletedAt ==
    // updatedAt — the peer edited at the same millisecond it (or a peer) deleted) fell through to
    // the generic LWW, where the tiebreak (deviceId / seq) could hand the win to the inbound live
    // edit and RESURRECT the deleted chip/filter with no conflict backup of the loser. Delete
    // must hold ties: same tombstone-keep + backup surface as the strictly-fresher case.
    if (incoming.data != null) {
      writeMetaConflictBackup(state, `${entity}:${incoming.id}`, incoming.data)
      markConflict(state, entity, incoming.id, false)
    }
    adjudicateDeleteEditS4(state, { entity, incoming, localRow, winner: localRow, source: 'tombstone-keep-guard' })
    return false
  }
  // Provenance normalization (protocol v3): increment rows carry author top-level (hydrateRow);
  // SNAPSHOT rows carry it in the payload (allRows data = the full todo payload). Missing = ''.
  if (entity === 'todo' && incoming.author == null) incoming.author = (incoming.data && incoming.data.syncAuthor) || ''
  if (!incoming.deleted && !incoming.data) return false // payload-less pointer, nothing to merge
  // F1 union-merge seam (BEFORE the generic whole-key LWW): the array-shaped user-data blobs
  // merge BY ENTRY ID on a live-vs-live collision instead of one blob swallowing the other.
  // Only both-sides-live engages; absent-local / inbound delete / unparsable shapes stay whole-key.
  if (entity === 'meta' && !incoming.deleted && localRow && localRow.data && localRow.data.value != null &&
      incoming.data && incoming.data.value != null && isUnionMergeMetaKey(incoming.id)) {
    const merged = mergeBlobMetaValue(incoming.id, localRow.data.value, incoming.data.value)
    if (merged != null) {
      // D2 (2026-10-21): content-based idempotency no-op (see the shared
      // isUnionMergeContentNoOp) — legacy local serializations no longer echo a write per round.
      const isNoOp = isUnionMergeContentNoOp(merged, localRow.data.value)
      if (isNoOp) return false // local is already the union superset — identical-content no-op, no echo
      log.warn('[LanSync] union-merge on meta', incoming.id, '(entry-level: local-only entries preserved, no whole-blob loss)')
      busWrite(state, 'setMeta', [incoming.id, merged])
      return true
    }
    log.warn('[LanSync] union-merge skipped on meta', incoming.id, '— non-array/unaddressable blob shape, falling back to whole-key LWW')
  }
  // Merge rules come from sync-core only (adapter boundary). Todos/chips/ledger have dedicated
  // rules; the remaining entities use the generic LWW shape.
  let winner
  let conflictCopy = null
  // S1 (Sync v2, relay pull path only): `causalCurrent` is stamped by relay-sync-apply when the
  // revision DAG has ALREADY ruled the envelope the causal current (a local-head descendant) —
  // the business LWW must not overrule that verdict with a wall-clock stamp (a slow-clock causal
  // successor beats a fast-clock ancestor). Live-vs-live only; LAN sync never stamps the field.
  // P1 fix (2026-10-11 delivery audit): the verdict is only meaningful when the local row HAS a
  // revision head — a v1-era untracked row has none, and the unconditional override let a STALE
  // remote edit silently clobber a NEWER local edit (no conflict copy, no toast). No local head →
  // fall through to mergeTodoRows LWW, which keeps the never-silently-dropped conflict copy.
  if (entity === 'todo' && incoming.causalCurrent && localRow && !localRow.deleted && !incoming.deleted &&
      revHeadExists(state, cache, incoming.id)) {
    winner = incoming
  } else if (entity === 'tomato') winner = mergeCore.mergeTomatoRows(localRow, incoming).row
  else {
    const m = mergeCore.mergeTodoRows(localRow, incoming)
    winner = m.row
    conflictCopy = m.conflictCopy
  }
  // S4: the local version standing over an inbound edit of the OPPOSITE shape (our tombstone
  // beat their live edit) used to be a silent `return false` — record the ruling first
  // (flag-gated; same-shape skips are not delete-vs-edit and stay silent).
  if (localRow && winner !== incoming) {
    adjudicateDeleteEditS4(state, { entity, incoming, localRow, winner: localRow, source: 'local-stands' })
    return false // local version stands
  }
  // Identical-content no-op (prevents apply/push ping-pong):
  //   - LIVE rows: identical content (userId-insensitive) is a no-op.
  //   - BOTH-DEAD rows (2026-09-19 live storm): the local row is already a tombstone, so the
  //     deletion has landed; re-writing the same dead row re-captured it into the oplog EVERY
  //     round, and tombstones dominate the retained window — the whole window churned per round
  //     on both peers (70-220s rounds that never shrank). Only a strictly newer deletion
  //     (deletedAt advanced past ours) is worth landing.
  if (localRow && winner === incoming && !localRow.deleted && !incoming.deleted && !rowContentDiffers(localRow, incoming)) return false
  if (localRow && winner === incoming && localRow.deleted && incoming.deleted &&
      (incoming.deletedAt || 0) <= (localRow.deletedAt || 0)) return false
  // Echo guard (2026-09-26 first-pair incident): the todo localRow above carries NO seq, so
  // compareRecency's seq tiebreak always reads local=0 vs the inbound pointer's seq>0 — an
  // ECHO of this device's own row wins every same-updatedAt tie by construction, and that
  // tie-win is only harmless if the content survives the write roundtrip byte-identically
  // (it could not: todoToRow re-derived scheduledDay in the writer's timezone). A live row
  // that is NOT strictly newer than the local live row must never replace it nor spawn a
  // conflict copy of it — refuse and keep local (strictly newer peer edits still win on
  // updatedAt before any tiebreak; live-vs-tombstone merges stay with the delete-wins rules).
  // S1: a causalCurrent envelope is NOT an echo — the DAG ruled it the causal successor, so
  // the same-stamp refusal does not apply to it.
  if (entity === 'todo' && localRow && !localRow.deleted && !incoming.deleted &&
      winner === incoming && stampNum(incoming.updatedAt) <= stampNum(localRow.updatedAt) && !incoming.causalCurrent) {
    log.warn('[LanSync] same-stamp echo on todo', incoming.id, '— local row stands (an echo is never strictly newer)')
    return false
  }
  if (entity === 'todo' && conflictCopy == null) conflictCopy = tombstoneResurrectCopy(localRow, incoming, winner) // P1 2026-10-08 no-silent-loss: a newer inbound LIVE edit resurrecting a local TOMBSTONE used to silently destroy the deletion — tombstoneResurrectCopy (hydrate) bridges the deleted content into the minting path below
  if (conflictCopy) {
    // Surface the losing edit (merge.mjs contract: the loser is never silently dropped).
    // Round-3 review: materialize it as a TOMBSTONED todo row so the recycle bin can restore
    // the user's losing content. Skips are built into merge.mjs: no copy when content is
    // identical or when the loser is already a pure tombstone. The copy gets a suffixed id so
    // it cannot clobber the winning row; delete-wins keeps it out of the live list.
    //
    // Loop-fix guards (2026-09-18 live incident — recycle bins ballooned one copy per row per
    // round per machine): 1. copies are TERMINAL (a `-conflict-`-marked id never spawns another
    // copy — a losing copy is dropped, else copy-of-the-copy re-participates forever);
    // 2. materialization is IDEMPOTENT (an equivalent copy already binned = no second mint).
    const baseId = String(incoming.id)
    if (baseId.includes('-conflict-')) {
      log.warn('[LanSync] conflict on copy row', baseId, '— dropped (copies are terminal)')
    } else if (entity === 'todo' && conflictCopy.data) {
      // D18: null = dedup scan failed (indeterminate) — skip minting THIS round (the losing
      // edit stays pending and re-arrives with the next push) rather than risk an unbounded
      // per-round recycle-bin growth on a persistent getAll failure.
      const equiv = hasEquivalentConflictCopy(state, baseId, conflictCopy.data)
      if (equiv == null) {
        log.warn('[LanSync] conflict on', entity, baseId, '— dedup scan failed, copy minting skipped this round (conflict stays pending)')
      } else if (equiv) {
        log.warn('[LanSync] conflict on', entity, baseId, '— equivalent copy already in recycle bin, not duplicating')
      } else {
        // MS-collision fix (2026-09-26): same-counter suffix as writeMetaConflictBackup — two
        // conflict copies of the same base row in one millisecond used to mint the SAME copyId
        // and silently collapse into one recycle-bin row.
        const copyId = `${baseId}-conflict-${Date.now().toString(36)}-${(backupSeq++).toString(36)}`
        // Provenance: the copy preserves the LOSER's author (it is a materialized copy of that
        // writer's version, so its lineage must not be re-attributed to this device). Prefer the
        // merge row's author; the payload's own stamp is the fallback; never write an empty
        // string over an existing one.
        state.pendingWrites.todos.push({
          ...conflictCopy.data,
          taskId: copyId, delete: 1, deletedAt: Date.now(),
          ...(conflictCopy.author ? { syncAuthor: conflictCopy.author } : {})
        })
        log.warn('[LanSync] conflict on', entity, baseId, '— loser materialized to recycle bin as', copyId)
      }
      // P1-5: the user-facing toast is driven by the round summary (one per round, see markConflict)
      markConflict(state, 'todo', (conflictCopy.data && conflictCopy.data.taskContent) || baseId, false)
    } else if (entity === 'meta' && conflictCopy && conflictCopy.data) {
      // P1-5 (2026-09-19): a content-differing LWW loss on a meta key used to be silently
      // dropped (whole-document KV, no recycle-bin shape) — materialize the loser as a dated
      // `metaConflictBackup.<key>.<ts36>` backup + per-round conflict summary. Exemptions:
      // M5 — gamification.* are per-device counters/bookkeeping, a losing overwrite is routine
      // churn (no backup, no toast); announce keys are ephemeral runtime state (no backup);
      // R7 P1-3 — a null loser value means the key was ABSENT locally (mergeTodoRows fabricates
      // data=null on first application), nothing was lost — no backup AND no toast.
      const bk = String(incoming.id)
      const firstLanding = conflictCopy.data.value == null
      const isBookkeeping = bk.startsWith('gamification')
      if (!isBookkeeping && !firstLanding && !require('./tomato-announce').isAnnounceKey(bk)) {
        writeMetaConflictBackup(state, bk, conflictCopy.data.value)
      }
      if (!isBookkeeping && !firstLanding) markConflict(state, 'meta', incoming.id, true)
    } else {
      // B16 (2026-09-24): the loser is NEVER silently dropped — for plan/filter/category/setting
      // (no recycle-bin shape) serialize it under a machine-local
      // `metaConflictBackup.<entity>:<id>.<ts36>` key (recovery surface: syncConflictBackupsList).
      if (conflictCopy && conflictCopy.data !== undefined && conflictCopy.data !== null) {
        writeMetaConflictBackup(state, `${entity}:${incoming.id}`, conflictCopy.data)
      }
      log.warn('[LanSync] conflict on', entity, incoming.id, '— local copy superseded (conflict-copy UI deferred)')
      // P1-5: non-todo losers are applied wholesale (LWW) — tell the user the peer's version won
      markConflict(state, entity, incoming.id, true)
    }
  }
  // S4 landing choke: an inbound DELETE landing over our live edit, or an inbound EDIT landing
  // over our tombstone, used to land silently (where no conflict copy existed). Record the
  // explicit ruling here — conflictCopySurfaced prevents double-toasting collisions the block
  // above already surfaced (the durable adjudication record is still written either way).
  adjudicateDeleteEditS4(state, { entity, incoming, localRow, winner, source: 'landing', conflictCopySurfaced: !!conflictCopy })
  // Write the winner through the regular write ops (re-captured into the local oplog, which is what
  // propagates the acknowledged state back to the peer — idempotent under the same merge rules).
  // Todos/settings/tomato go through the per-segment write buffer: a first sync applies thousands of
  // rows and one transaction commit per row (~14ms each measured 2026-09-17) starves the round past
  // any sane budget, while the bulk ops commit in one transaction (upsertMany 3000 rows = ~110ms).
  if (entity === 'todo') {
    if (winner.deleted && !winner.data) {
      // Ghost tombstone guard (round-3 review): the inbound pointer's row was already purged on
      // the origin (hydrates as {deleted, data:null}) and we never had the todo either — upserting
      // here would materialize a content-empty junk row on peers that never saw the task. Record
      // it as applied (the pull watermark advances; merge is idempotent) WITHOUT inserting.
      if (!localRow) return true
      // Real tombstone winner over an existing local row: without this branch no write fired and
      // the peer's deletion NEVER landed here (every branch required winner.data). Land it through
      // the buffered bulk path — todoToRow normalizes `delete:1` into a deleted=1 tombstone row on
      // upsertMany. Provenance: the tombstone's author is the deleting device's (incoming.author).
      // Sync-1: the tombstone must carry its LWW age — without updateTime the row used to land
      // with updatedAt 0 (epoch-oldest) and the deletion resurrected on the next LWW round.
      // todoToRow now also falls back to deletedAt for deleted rows (belt and braces for callers
      // that only carry deletedAt).
      // D20-DOMB1: a sync-landed deletion must scrub the dead id from the projectMilestones:*
      // blobs like the local purge routes (renderer scrubMilestonesForPurged, cli purgeBin) —
      // a peer purge otherwise leaves a phantom taskId and flips an UNMET milestone to done.
      try { scrubMilestoneBlobsFor(state, [incoming.id]) } catch { /* best-effort, never block the delete */ }
      // W7 root-cause fix (2026-10-23): a bare tombstone went through upsertMany → todoToRow,
      // which zero-fills every absent field, and stmts.upsert is a FULL-COLUMN overwrite —
      // landing a peer's deletion WIPED the local row (recycle bin lost the content,
      // recurGroupId nulled). Fix: base the write on the freshly-read LOCAL row (cache.todo →
      // rowToTodo shape, which todoToRow maps back column-for-column) and override only
      // deleted/deletedAt/updateTime/syncAuthor — the column-level UPDATE the tombstone is.
      // The ghost guard already returned for no-local-row, so the fallback below is defensive
      // only; updateTime = deletedAt (Sync-1) keeps delete-ordering against the local stamp.
      const tombAt = winner.deletedAt || incoming.deletedAt || 0
      const base = localRow && localRow.data ? localRow.data : null
      state.pendingWrites.todos.push({
        ...(base ? { ...base, taskId: incoming.id } : { taskId: incoming.id }),
        delete: 1,
        deletedAt: tombAt,
        updateTime: tombAt,
        syncAuthor: incoming.author || ''
      })
      return true
    }
    if (!winner.data) return false
    // W8 fix (2026-10-25): 840001-blind-fallback. The localUserId scan only reads LOCAL todos —
    // on a first-sync device whose own table is empty (fresh install, peer-push-first), every
    // landed todo was stamped with the 840001 OFFLINE-DEFAULT guess while the PEER's row carried
    // W8 fix (re-anchored bootstrap-apply): LOCAL evidence outranks peer evidence — resolve
    // localUserId() first (scan + durable memo); learn the peer id only when that produced the
    // 840001 guess. Learning first let an early inbound row hijack a device with local todos.
    const localId = localUserId(state)
    if ((localId === 840001 || localId == null) && winner.data && winner.data.userId != null) {
      const peerId = Number(winner.data.userId)
      if (Number.isFinite(peerId) && peerId > 0 && peerId !== 840001) {
        state.localUserId = peerId
        persistLocalUserId(state, peerId)
      }
    }
    // userId normalization at the sync boundary (round-3 review): the row lands with THIS
    // device's account id, never the peer's. Provenance: keep the ORIGINAL author — winner is
    // always `incoming` here (a local winner returned above), and re-stamping self would break
    // the same-writer lineage the merge layer now depends on.
    state.pendingWrites.todos.push({ ...winner.data, taskId: winner.data.taskId != null ? winner.data.taskId : incoming.id, userId: localUserId(state), syncAuthor: incoming.author || '' })
  } else if (entity === 'setting') {
    if (winner.deleted) {
      // Tombstone winner (delete-wins). settingsRowPut/putRow clears `deleted` on write, so pushing
      // the (data-carrying) tombstone through the buffer would RESURRECT the row; land the
      // deletion through the dedicated tombstone op instead. Direct sync call: deletes are rare
      // and tiny, no bulk buffering needed.
      // D11 finding 3: carry the winner's stamps — settingsRowDelete re-stamped local now, making
      // the applied deletion strictly newer than the sender's (delete-ordering falsified on 3+
      // devices, one extra echo round). Same contract as planRemoveIds/filterDelete (R7 P1-2).
      busWrite(state, 'settingsRowDelete', { key: incoming.id, deletedAt: winner.deletedAt || incoming.deletedAt, updatedAt: winner.updatedAt })
      markAppliedSetting(state, incoming.id, undefined) // P1-2a: blob field dropped + hot-apply bookkeeping
      return true
    }
    if (!winner.data) return false
    // R7 P1-1: carry the winner's LWW age into the row write — putRow used to re-stamp local now,
    // making the applied edit read newest-here while a peer edit pushed in-flight-but-older then
    // silently lost on both sides (convergence on the OLDER value). Same contract as plans/filters.
    state.pendingWrites.settings.push({ key: incoming.id, value: winner.data.value, updatedAt: winner.updatedAt })
    // P1-2a (2026-09-19 UX review): remember the applied key/value so the bootstrap can (1) fold it
    // into the db.settingsState blob and (2) hot-apply it to the running renderer. Without (1) the
    // renderer's next whole-blob mirror re-stamped its stale field over this newer row (fresh
    // updatedAt) — both peers perpetually "won" with stale values and every round logged a
    // settings conflict that nobody ever saw in the UI.
    markAppliedSetting(state, incoming.id, winner.data.value)
  } else if (entity === 'tomato') {
    if (winner.deleted && !winner.data) {
      // Tomato tombstone winner (hydrated from a pointer whose row is gone locally): land it via
      // the tombstone op. Direct sync call, same reasoning as settingsRowDelete above.
      // D11 finding 2: carry the winner's stamps — tomatoRemoveByIds re-stamped local now with the
      // same delete-ordering/echo consequences as planRemoveIds before R7 P1-2.
      busWrite(state, 'tomatoRemoveByIds', [{ tomatoId: incoming.id, deletedAt: winner.deletedAt || incoming.deletedAt, updatedAt: winner.updatedAt || incoming.updatedAt || winner.deletedAt || incoming.deletedAt }])
      return true
    }
    if (!winner.data) return false
    state.pendingWrites.tomatoes.push(winner.data)
  } else if (entity === 'category' && winner.deleted) {
    // F2 (2026-09-20): category tombstone landing. Hydrated deleted categories are
    // {deleted:true, data:null} and the old branch required winner.data, so a peer's deletion
    // NEVER landed here. Land it through the bulk buffer as a row-shape tombstone: upsertCategory
    // preserves an explicit deletedAt/updatedAt, so merge ordering metadata survives the hop, and
    // its identical-content no-op makes a re-landed tombstone idempotent (no re-stamp, no echo).
    if (!localRow) return true // ghost tombstone: we never had the category — applied, no write
    state.pendingWrites.categories.push({
      id: incoming.id,
      deleted: 1,
      deletedAt: winner.deletedAt || incoming.deletedAt || 0,
      updatedAt: winner.updatedAt || incoming.updatedAt || 0,
    })
    // F4 (2026-10-17): a REMOTE category tombstone must cascade saved filters exactly like a
    // LOCAL delete (purgeFiltersForCategoryVictims: catFiltersBak backup + filterDelete) —
    // otherwise a filter referencing the victim kept haunting the sidebar after the peer purged
    // it. Best-effort: failures are logged, never fatal. Idempotent (doomed set empty on re-land).
    try {
      const tombStamp = winner.deletedAt || incoming.deletedAt || 0
      categoryOps.purgeFiltersForCategoryVictims(state.db, [incoming.id], tombStamp, (op, p) => busWrite(state, op, p))
    } catch (e) { log.warn('[LanSync] category tombstone filter cascade failed for', incoming.id, e.message) }
    return true
  } else if (entity === 'category' && winner.data) {
    // Bulk-buffered (2026-09-18): a first-sync snapshot can carry hundreds of categories —
    // one commit per row starved rounds the same way todos did before the write buffer.
    // M1 (2026-09-20): the payload is the RAW ROW shape (see hydrateRow) and must stay that way —
    // upsertCategory binds @name/@color/@createdAt/... and the old hydrated app shape
    // (categoryName/...) made better-sqlite3 throw "Invalid value", so flushOne dropped the WHOLE
    // categories buffer and category sync never landed. Normalize defensively anyway (an older
    // peer may still push the app shape) and preserve the winner's updatedAt like upsertCategory
    // does for explicit stamps — re-stamping now() would mint a fresh oplog delta per applied
    // row (ping-pong fuel, same shape as planAddMany's M2).
    const d = winner.data
    state.pendingWrites.categories.push({
      id: d.id != null ? d.id : d.categoryId,
      userId: d.userId,
      name: d.name != null ? d.name : d.categoryName,
      color: d.color != null ? d.color : d.categoryColor,
      createdAt: d.createdAt != null ? d.createdAt : d.createTime,
      sort: d.sort != null ? d.sort : d.listSort,
      isFolder: (d.isFolder != null ? d.isFolder : d.folderIs) ? 1 : 0,
      parentId: d.parentId != null ? d.parentId : (d.folderId || 0),
      deleted: 0,
      deletedAt: 0,
      updatedAt: d.updatedAt || winner.updatedAt || 0,
    })
  } else if (entity === 'plan') {
    if (incoming.deleted) {
      // Ghost-tombstone guard (2026-09-19 live storm): a plan pointer whose chip planAll cannot
      // see hydrates as a tombstone (see hydrateRow), and planRemoveIds logged the delete into
      // the oplog EVEN when we never had the chip — so both peers echoed the same delete back
      // and forth at ~1000 oplog rows/s and every round carried the whole echo (120s+ rounds).
      // Only delete a chip we actually have; a ghost tombstone is a no-op.
      // R7 P1-2: land the tombstone with the winner's stamps — planRemoveIds used to re-stamp
      // local now, replacing the true deletion time (wrong delete-ordering on 3+ devices) and
      // producing a tombstone strictly newer than the sender's, which echoed one extra round.
      if (localRow) busWrite(state, 'planRemoveIds', [{ id: incoming.id, deletedAt: winner.deletedAt || incoming.deletedAt, updatedAt: winner.updatedAt }])
      else return false
    } else state.pendingWrites.plans.push(winner.data) // bulk-buffered via planAddMany at flush
  } else if (entity === 'filter') {
    if (incoming.deleted) {
      // Same ghost-tombstone guard as plan: never re-capture a delete for a filter we don't have.
      // R7 P1-2: carry the winner's stamps (see the plan branch — no local re-stamp, no echo bounce).
      if (localRow) busWrite(state, 'filterDelete', [Number(incoming.id), { deletedAt: winner.deletedAt || incoming.deletedAt, updatedAt: winner.updatedAt }])
      else return false
    } else state.pendingWrites.filters.push({ ...winner.data, id: Number(incoming.id) }) // bulk-buffered
  } else if (entity === 'episode' || entity === 'source' || entity === 'tasksource' || entity === 'finding' || entity === 'decision') {
    // PD20 (2026-11-05): cross-device handoff rows land through their regular bus commands
    // (episode.put / source.put / tasksource.put + the tombstone removes). Volume is low
    // (handoff history per task), so direct per-row writes — no bulk buffer needed. The put
    // ops preserve an explicit updatedAt verbatim (wire-carried LWW age survives the hop),
    // and the tombstone removes accept {id, deletedAt, updatedAt} stamps (R7 P1-2 doctrine:
    // no local re-stamp, no echo bounce).
    const putCmd = { episode: 'episodePut', source: 'sourcePut', tasksource: 'taskSourcePut', finding: 'findingPut', decision: 'decisionPut' }[entity]
    const removeCmd = { episode: 'episodeRemoveIds', source: 'sourceRemoveByIds', tasksource: 'taskSourceRemove', finding: 'findingRemoveIds', decision: 'decisionRemoveIds' }[entity]
    if (winner.deleted && !winner.data) {
      // Ghost-tombstone guard (plan doctrine): a peer deletion of a row we never had applies
      // as a no-op (watermark advances) without materializing a content-empty junk row.
      if (!localRow) return true
      busWrite(state, removeCmd, [{ id: incoming.id, deletedAt: winner.deletedAt || incoming.deletedAt, updatedAt: winner.updatedAt }])
      return true
    }
    if (!winner.data) return false
    // Pair-collapse rule (source/tasksource only — both tables carry a UNIQUE pair index):
    // a peer row whose (providerId, externalId) / (taskId, sourceRefId) pair already exists
    // locally under a DIFFERENT id (both devices captured the same source independently)
    // cannot land as a second row. Merge onto the LOCAL pair id when the peer's content stamp
    // is strictly newer; otherwise the local row stands. The peer's id pointer is applied as a
    // no-op either way — minting a tombstone for it would echo-fight the peer's live row
    // forever (the peer still holds that id live). Consequence (documented, not silent): each
    // device keeps exactly one live row per pair, under its own id; deletes of a
    // foreign-captured duplicate do not propagate across the id split.
    if (entity === 'source' || entity === 'tasksource') {
      const pair = state.db.call(entity === 'source' ? 'sourceFindPair' : 'taskSourceFindPair', winner.data)
      if (pair && pair.id !== String(incoming.id)) {
        if (stampNum(winner.updatedAt) > stampNum(pair.updatedAt)) {
          busWrite(state, putCmd, { ...winner.data, id: pair.id, updatedAt: winner.updatedAt })
        }
        return true
      }
    }
    busWrite(state, putCmd, { ...winner.data, updatedAt: winner.updatedAt })
  } else if (entity === 'meta') {
    // GAP-A fix (2026-09-19): meta lands through the regular setMeta/deleteMeta ops (re-captured
    // into the local oplog, which is what acknowledges the state back to the peer). LWW-newer-wins
    // with NO conflict copy for meta: it is a KV table whose values are whole documents — a losing
    // whole-document copy has no recycle-bin semantics, and convergence is already guaranteed by
    // the identical-content no-op above (both peers deterministically settle on the newer ts).
    if (winner.deleted) {
      busWrite(state, 'deleteMeta', incoming.id)
      return true
    }
    if (!winner.data) return false
    busWrite(state, 'setMeta', [incoming.id, winner.data.value])
    // Running-tomato announcements (feature: live cross-device focus countdown): after the
    // peer's announce key landed, fan it out to the renderer. Announce keys pass the
    // machine-local filter on purpose (display-only remote runtime; see tomato-announce.js).
    // P2 2026-09-20: the per-row emitRemoteAnnounce broadcast fired once per announce ROW
    // inside the ingest loop; a first-sync segment can carry many announce updates per device.
    // Coalesce: collect the latest value per key for this ingest pass; flushPendingWrites fans
    // out ONCE after the rows are committed.
    if (require('./tomato-announce').isAnnounceKey(incoming.id)) {
      if (!state.pendingAnnounces) state.pendingAnnounces = new Map()
      state.pendingAnnounces.set(incoming.id, winner.data.value)
    }
  } else {
    return false
  }
  return true
}

/** P0-1 (2026-09-19 UX review): applied-entity bookkeeping for the post-round renderer
 *  broadcast. applyRowInner is the single choke point every inbound row passes through, so
 *  `applied` is recorded right here: kinds that changed this round + the settings key/values
 *  (P1-2: the consumer updates the db.settingsState blob with them so the renderer's next
 *  whole-blob mirror cannot re-stamp stale fields over newer rows). */
function markApplied (state, entity) {
  if (!state.applied) state.applied = { kinds: new Set(), settingsPatch: {}, conflicts: [] }
  state.applied.kinds.add(entity)
}

/** Capture an applied inbound SETTING row (P1-2a): key -> new value. Row values travel
 *  JSON-serialized (uniform roundtrip), but the settings blob and the renderer's hot-apply
 *  patch both work on PARSED values — decode here, falling back to the raw string for
 *  non-JSON payloads. Deleted rows carry undefined (the blob field is dropped; the hot-apply
 *  patch omits it — settings deletes are not a user-reachable flow today). securityLock*
 *  never lands here (ingress gate). */
function markAppliedSetting (state, key, value) {
  markApplied(state, 'setting')
  if (!state.applied) return
  let decoded = value
  if (typeof value === 'string') {
    try { decoded = JSON.parse(value) } catch { /* keep the raw string */ }
  }
  state.applied.settingsPatch[key] = decoded
}

/**
 * P1-5 (2026-09-19 UX review): per-round conflict summary. Non-todo LWW losses were warn-only
 * log lines — the losing machine's user never learned their edit was superseded. Each conflict
 * appends one {entity, name, applied} entry; the bootstrap emits AT MOST ONE 'sync-conflict'
 * syncEvent per round (consumeAppliedRound) so the UI can show a single non-intrusive toast.
 */
function markConflict (state, entity, name, applied) {
  if (!state.applied) state.applied = { kinds: new Set(), settingsPatch: {}, conflicts: [] }
  if (!state.applied) return
  state.applied.conflicts.push({ entity, name: String(name || ''), applied: !!applied })
}

function applyRowSafe (state, incoming) {
  try {
    const ok = applyRowInner(state, incoming)
    if (ok) markApplied(state, incoming && incoming.entity)
    return ok
  } catch (e) { /* W14 P1: a throw = an UNDECIDED row, never a decided no-op — rethrow so the round fails and the cursor/watermark stays (rationale: relay-sync-apply.js Failure contract) */ log.warn('[LanSync] apply failed for', incoming && incoming.entity, incoming && incoming.id, e.message); throw e }
}

/**
 * Consume one round's applied bookkeeping (called by the bootstrap after flushPendingWrites):
 * returns { kinds, settingsPatch, conflicts } or null when nothing applied. Resets the
 * bookkeeping so the next round starts clean.
 */
function consumeAppliedRound (state) {
  const a = state.applied
  state.applied = null
  if (!a || (!a.kinds.size && !a.conflicts.length && !Object.keys(a.settingsPatch).length && !a.adjudicationFailed)) return null
  // S4: adjudicationFailed counts adjudication-record write failures this round — the failure
  // rides the SAME per-round summary as the conflicts (never swallowed, never applied-fatal).
  return { kinds: [...a.kinds], settingsPatch: a.settingsPatch, conflicts: a.conflicts, adjudicationFailed: a.adjudicationFailed || 0 }
}

// Flush/quarantine layer (busFor/busWrite/flushPendingWrites) moved to ./sync-apply-flush.js; readMaxOplogSeq/metaSnapshotRows to ./sync-apply-snapshot.cjs (size ratchet, re-exported bound below).
const snapshotImpl = require('./sync/apply-snapshot.cjs')
const metaSnapshotRows = state => snapshotImpl.metaSnapshotRows(state, createHydrationCache, isMachineLocalMetaKey, isSyncBlobMetaKey)
const readMaxOplogSeq = state => snapshotImpl.readMaxOplogSeq(state, SYNC_OPLOG_KEEP, oplogKeepLimit)
// S2 causal receive seam: moved verbatim to ./sync-adjudicate.js (size ratchet) — re-exported
// below so the bootstrap/test import surface is unchanged.

module.exports = {
  SYNCABLE_ENTITIES,
  SECURITY_LOCK_KEY,
  META_CONFLICT_BACKUP_PREFIX,
  META_CONFLICT_BACKUP_CAP,
  compareMetaBackupKeys: adjudicate.compareMetaBackupKeys, // D17: prune age order (moved, re-exported)
  parseMetaBackupKeySuffix: adjudicate.parseMetaBackupKeySuffix,
  hasEquivalentConflictCopy, // D18: exported for unit tests (scan-failure = indeterminate)
  scrubMilestoneBlobsFor, // D20-DOMB1: exported for unit tests (sync tombstone milestone scrub)
  // 2026-09-26 poison-row quarantine: where a failed flush parks its dropped rows
  // (moved to ./sync-apply-flush.js, size ratchet — re-exported below for compatibility).
  ...require('./sync-apply-flush'),
  // Exported (2026-09-19): lan-sync-bootstrap destructures this for allRows()/hydration skips —
  // the missing export made every allRows() call (legacy seed, snapshot serving) throw TypeError.
  isMachineLocalSettingKey,
  // Exported (2026-09-19, GAP-A): lan-sync-bootstrap's allRows() uses both to keep machine-local meta and the settings/habits blobs out of snapshot/seed pushes.
  isMachineLocalMetaKey,
  isSyncBlobMetaKey,
  createHydrationCache,
  hydrateRow,
  metaSnapshotRows,
  rowContentDiffers,
  isUnionMergeMetaKey, // F1: exported for unit tests (union-merge key classifier, single source)
  mergeBlobMetaValue, // F1: exported for unit tests (pure union merge)
  localUserId,
  clampSkew,
  applyRowSafe,
  consumeAppliedRound,
  readMaxOplogSeq,
  writeMetaConflictBackup,
  // S2 causal receive seam (moved to ./sync-adjudicate.js, re-exported) + S4 surface.
  causalInboundRelation: adjudicate.causalInboundRelation,
}
