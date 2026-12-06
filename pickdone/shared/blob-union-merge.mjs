/**
 * F1 (2026-10-21): entry-level union merge for the two ARRAY-shaped user-data meta blobs that
 * previously synced whole-key LWW:
 *   - `projectMilestones:<catId>`  [{ id, title, date, taskIds? }]
 *   - `projectDocs:<catId>`        [{ id, title, body, updatedAt }]
 *
 * Whole-key LWW loses data whenever two devices concurrently ADD an entry: the writer's blob
 * overwrites the loser's whole document and the loser's milestone/doc vanishes silently (the
 * meta conflict backup exists but the loss should not happen at all — entries are independently
 * addressable by id). Union merge instead: local-only entries survive, incoming-only entries are
 * added, and a same-id collision resolves per entry ("同 id 取较新"):
 *   - entries carrying a numeric `updatedAt` (docs): the larger stamp wins, EQUAL stamps fall
 *     through to the same symmetric serialized comparison as the stamp-less case (D2 fix
 *     2026-10-21: the old "incoming wins ties" made merge(A,B) = B's entry while merge(B,A) = A's
 *     entry for same-stamp different-content entries — argument-order dependent, so the two peers
 *     could converge on different blobs and re-echo forever);
 *   - entries WITHOUT a per-entry stamp (milestones): no comparable age exists in this schema
 *     (no vector clocks — a full CRDT is out of scope), so the resolver is SYMMETRIC
 *     (argument-order independent): identical content collapses, otherwise the lexicographically
 *     larger serialized form wins. Arbitrary but deterministic on BOTH peers, which is what
 *     guarantees convergence and kills the apply/push echo loop (see preferEntry).
 *
 * Returns the MERGED JSON string, or null when the shape is not a clean id-addressable array on
 * both sides — the caller then falls back to whole-key LWW (with the metaConflictBackup safety
 * net). Deterministic: the result is sorted by the blob's date field so both peers converge on
 * byte-identical output for the same input pair (echo of the merged blob then hits the
 * identical-content no-op and the loop dies).
 */

import { isDeepStrictEqual } from 'node:util'

const UNION_MERGE_META_PREFIXES = ['projectMilestones:', 'projectDocs:']

/** True for the meta keys this module merges (single source shared by sync-apply + tests). */
export function isUnionMergeMetaKey (key) {
  const k = String(key || '')
  return UNION_MERGE_META_PREFIXES.some(p => k.startsWith(p))
}

function parseList (raw) {
  let v
  try { v = JSON.parse(raw) } catch { return null }
  if (!Array.isArray(v)) return null
  // Every entry must be an object with a usable id — otherwise entries are not independently
  // addressable and a union merge could duplicate or mis-resolve them: bail out to whole-key LWW.
  // W7 (2026-10-23): the id must also be UNIQUE within one side. The merge keys a Map by
  // String(id), so two same-id entries on one side silently COLLAPSED into the last one —
  // a content-bearing entry vanished without the whole-key LWW fallback (and without the
  // caller's metaConflictBackup safety net, which only fires when this function returns null).
  const seen = new Set()
  for (const m of v) {
    if (!m || typeof m !== 'object' || m.id == null || m.id === '') return null
    const k = String(m.id)
    if (seen.has(k)) return null
    seen.add(k)
  }
  return v
}

/** Per-entry LWW: entries carrying a numeric `updatedAt` (docs) resolve to the larger stamp.
 *  EQUAL stamps and STAMP-LESS entries (milestones) have no comparable age ordering, so the
 *  resolver must be SYMMETRIC (argument-order independent) or the two peers could converge on
 *  different blobs for the same input pair and re-echo forever: content-identical entries
 *  collapse trivially; otherwise the lexicographically larger serialized form wins — arbitrary,
 *  but deterministic and identical on both ends, which is what kills the loop (a full CRDT
 *  needs vector clocks — out of scope, see the module docstring). D2 fix 2026-10-21: equal
 *  stamps now share that symmetric tiebreak instead of "incoming wins" (merge(A,B) must equal
 *  merge(B,A)). */
/** W49 F2 (2026-11-13): deletion semantics. The pure union could not express a single-sided
 *  delete (absence is indistinguishable from "never had it"), so a milestone/doc deleted on one
 *  peer was resurrected by the other peer's copy on the next sync round — forever. Fix: a
 *  TOMBSTONE ENTRY (`{ id, deleted: true, deletedAt }`) rides in the blob array itself:
 *  - tombstone vs live: the tombstone wins UNLESS the live entry carries a strictly fresher
 *    numeric `updatedAt` (a concurrent fresher edit outranks the delete). The delete HOLDS
 *    ties (deletedAt >= updatedAt keeps the tombstone) — the same exact-tie rule sync-apply's
 *    S4 tombstone-keep guard uses for row entities. A stamp-less live entry (milestones carry
 *    no per-entry age) can never prove itself newer than an explicit deletion event, so the
 *    tombstone wins.
 *  - tombstone vs tombstone: the later deletedAt wins (ties fall to the symmetric serialized
 *    tiebreak, same as preferEntry).
 *  Every resolution depends only on the two entries' stamps/content, never on argument order,
 *  so both peers still converge byte-identical.
 *  TOMBSTONE RETENTION: a tombstone whose deletedAt is older than the window is pruned from
 *  the merged output — after that horizon any peer still holding a live copy wins by union
 *  again, which is the accepted trade for not growing the blob forever (the window is far
 *  beyond any realistic offline gap). Fresh tombstones STAY in the output: they are the only
 *  thing suppressing the peer's live copy on the next round. */
const TOMBSTONE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

/** W89 F3 (P3, sync-contract change): the retention horizon is CONTENT-DERIVED, not wall-clock.
 *  The old pruner read the local `Date.now()` inside the merge, so two peers running on
 *  different days computed DIFFERENT prune decisions from the same blob pair — one pruned a
 *  tombstone the other kept, the pruned side's live copy resurrected the entry, and the echo
 *  loop the whole module exists to kill came back through the retention filter itself. The
 *  horizon must come from state the blob itself carries: maxSt = the largest positive stamp in
 *  the merged map (per-entry `updatedAt` for live entries, `deletedAt` for tombstones; also
 *  feeds through the family sort field, which is one of the two). A tombstone then ages out
 *  only when its deletedAt is older than maxSt - TOMBSTONE_RETENTION_MS — a function of the
 *  input pair alone, so both peers prune byte-identically on any day. Stamp-less tombstones
 *  stay NEVER prunable (their stamp is unknown, not epoch — see resolveEntry). A blob holding
 *  nothing but its own old tombstone keeps it (maxSt = its own deletedAt): it only ages out
 *  once a fresher stamp rides in the same blob, i.e. the peer demonstrably advanced past it. */
function contentHorizonOf (merged) {
  let maxSt = 0
  for (const m of merged.values()) {
    for (const field of ['updatedAt', 'deletedAt', 'date']) {
      const n = Number(m && m[field])
      if (Number.isFinite(n) && n > maxSt) maxSt = n
    }
  }
  return maxSt
}

function isTombstoneEntry (m) {
  return !!(m && typeof m === 'object' && m.deleted === true)
}

/** Positive epoch-ms tombstone stamp, or null when absent/garbage (same caliber as
 *  src/main/tombstone.js positiveMs — a stamp is a positive ms or it does not exist). */
function tombstoneStampOf (m) {
  const n = Number(m && m.deletedAt)
  return Number.isFinite(n) && n > 0 ? n : null
}

function resolveEntry (a, b) {
  const aDel = isTombstoneEntry(a)
  const bDel = isTombstoneEntry(b)
  if (aDel && bDel) {
    const ad = Number(a.deletedAt) || 0
    const bd = Number(b.deletedAt) || 0
    if (ad !== bd) return ad > bd ? a : b
  } else if (aDel || bDel) {
    const del = aDel ? a : b
    const live = aDel ? b : a
    const dt = tombstoneStampOf(del)
    // Stamp-less tombstone (legacy peer delete without a deletedAt): an explicit delete
    // event no live age can refute. Reading its stamp as 0 used to let ANY live entry with
    // a positive updatedAt outrank it — and since the retention filter read 0 as 30-days
    // stale, the tombstone was then pruned on the spot, the peer's live copy resurrected
    // the entry on the next union round, and the two peers ping-ponged forever.
    if (dt == null) return del
    const lt = Number(live.updatedAt)
    if (!Number.isFinite(lt)) return del // stamp-less live entry: the explicit delete wins
    return lt > dt ? live : del // delete holds ties (>=)
  }
  return preferEntry(a, b)
}

function preferEntry (localEntry, incomingEntry) {
  const lt = Number(localEntry && localEntry.updatedAt)
  const it = Number(incomingEntry && incomingEntry.updatedAt)
  if (Number.isFinite(lt) && Number.isFinite(it) && it !== lt) return it > lt ? incomingEntry : localEntry
  const ls = JSON.stringify(localEntry)
  const is = JSON.stringify(incomingEntry)
  return ls === is ? incomingEntry : (is > ls ? incomingEntry : localEntry)
}

/** Sort key per blob family: milestones order by `date` (saveMilestones contract), docs by
 *  `updatedAt` (ProjectDocs sortedDocs contract). Tolerant: garbage reads as 0 instead of
 *  poisoning the comparator with NaN. */
function sortKeyOf (key, entry) {
  const field = String(key).startsWith('projectDocs:') ? 'updatedAt' : 'date'
  const n = Number(entry[field])
  return Number.isFinite(n) ? n : 0
}

/**
 * Union-merge the two blob values. @param localVal raw local JSON string (non-empty)
 * @param incomingVal raw inbound JSON string (non-empty) @returns merged JSON string, or null
 * when either side is not a clean id-addressable array (caller falls back to whole-key LWW).
 */
export function mergeBlobMetaValue (key, localVal, incomingVal) {
  if (!isUnionMergeMetaKey(key)) return null
  const local = parseList(localVal)
  const incoming = parseList(incomingVal)
  if (!local || !incoming) return null
  const merged = new Map()
  for (const m of local) merged.set(String(m.id), m)
  for (const m of incoming) {
    const k = String(m.id)
    merged.set(k, merged.has(k) ? resolveEntry(merged.get(k), m) : m)
  }
  // W49 F2: prune tombstones past the retention window (see the resolveEntry docstring) —
  // coarse-grained by design (day-level horizon). W89 F3: the horizon is content-derived
  // (contentHorizonOf above), NOT local Date.now() — wall-clock pruning broke the
  // byte-identical convergence contract for peers on different days.
  const horizon = contentHorizonOf(merged)
  const out = [...merged.values()]
    // Stamp-less tombstones are NEVER prunable: their stamp is not "epoch" (0), it is
    // unknown — pruning on 0 would resurrect them via the peer's live copy forever
    // (see resolveEntry). Only a positive deletedAt ages out through the window.
    .filter(m => {
      if (!isTombstoneEntry(m)) return true
      const st = tombstoneStampOf(m)
      return st == null || horizon - st <= TOMBSTONE_RETENTION_MS
    })
    .sort((a, b) => {
    const d = sortKeyOf(key, a) - sortKeyOf(key, b)
    // W7 (2026-10-23): the bare numeric compare is not a TOTAL order — entries with EQUAL sort
    // keys (same-date milestones are the norm, not the edge case) ordered by Array.prototype.sort
    // insertion stability, which follows the Map iteration order = local-then-incoming. That made
    // the serialized output argument-order dependent (merge(A,B) !== merge(B,A) as bytes), so the
    // two peers converged on differently ORDERED blobs and re-echoed forever. Tiebreak on the id —
    // unique per side (parseList rejects duplicates) and identical after the union — restores a
    // total order and byte-identical convergence.
    return d !== 0 ? d : (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0)
    })
  return JSON.stringify(out)
}

/** D2 fix (2026-10-21): the union seam's no-op check — true when localVal already carries,
 *  content-wise, exactly what the merged result holds (same ids, every entry deep-equal). The
 *  old byte compare (`merged === localVal`) only caught already-canonical local blobs; a LEGACY
 *  serialization (same entries, different JSON key order / formatting) byte-differed and wrote
 *  a per-round echo (setMeta → oplog → push → peer → push back). Content compare
 *  (isDeepStrictEqual, key order insensitive) recognizes it as already-applied; a genuine merge
 *  (new entry or a different same-id winner) still differs per entry and lands normally. */
export function isUnionMergeContentNoOp (merged, localVal) {
  try {
    const a = JSON.parse(merged)
    const b = JSON.parse(localVal)
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    const byId = new Map(b.map(m => [String(m && m.id), m]))
    return a.every(m => { const k = String(m && m.id); return byId.has(k) && isDeepStrictEqual(byId.get(k), m) })
  } catch { return false }
}
