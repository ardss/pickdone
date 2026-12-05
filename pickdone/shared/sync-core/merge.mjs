/**
 * PickDone sync-core: deterministic merge rules (design doc §4.2, roadmap §9 P2).
 *
 * TRANSPORT-ADAPTER BOUNDARY — read this before wiring a new transport:
 *   shared/sync-core/merge.mjs and shared/sync-core/segment.mjs are the ONLY
 *   sync semantics. Per docs/sync §8, both the P3a LAN adapter and the P3b
 *   cloud adapter must consume exactly these modules and nothing else from the
 *   app: they pack local oplog rows with segment.pack(), ship bytes over their
 *   own channel, and feed peer bytes through segment.unpack() + the merge*
 *   functions here. No adapter may re-implement conflict resolution or reach
 *   into db/renderer code — that is how the "merge is on-device, server is
 *   content-blind" principle (§3) stays enforceable on every platform
 *   (Electron / mobile / future TS extraction of @pickdone/sync-core).
 *
 * Rules implemented (§4.2 table):
 *   - todos / plan_chips: row-level LWW on updatedAt (seq as tiebreak);
 *     delete-wins: a tombstone beats a live row when deletedAt > updatedAt;
 *     the losing row's full content is returned as a conflict copy (never
 *     silently dropped — surfaces in the recycle bin).
 *   - tomato ledger: append-only, same tomatoId keeps the row with the larger
 *     focusDuration (billing: prefer recording MORE focus); tie -> later
 *     updatedAt.
 *
 * Determinism: every comparison uses only seq/updatedAt/deletedAt (and a
 * deviceId tiebreak for fully-identical keys). No Date.now(), no Math.random.
 * Pure ESM, zero Node/Electron imports.
 */

export const SYNC_SCHEMA_VERSION = 1

/**
 * Total-order recency key. Tombstones carry deletedAt as their effective
 * timestamp, which makes "delete wins iff deletedAt > live.updatedAt" a plain
 * LWW over a total order (hence transitive and chaos-convergent).
 */
function effectiveTs(row) {
  return row.deleted ? (row.deletedAt ?? row.updatedAt) : row.updatedAt
}

/**
 * Deterministic winner selection: later updatedAt wins; tie -> later seq;
 * full tie -> lexicographically greater deviceId (stable across peers).
 * Returns >0 if a is newer, <0 if b is newer, 0 if fully identical keys.
 */
function compareRecency(a, b) {
  const ta = effectiveTs(a)
  const tb = effectiveTs(b)
  if (ta !== tb) return ta > tb ? 1 : -1
  const sa = a.seq ?? 0
  const sb = b.seq ?? 0
  if (sa !== sb) return sa > sb ? 1 : -1
  const da = a.deviceId ?? ''
  const db = b.deviceId ?? ''
  if (da !== db) return da > db ? 1 : -1
  return 0
}

/** Content identity: every field except bookkeeping (updatedAt/seq/deletedAt markers/deviceId/id)
 *  and `userId` (an account identifier, not user content — peers stamp rows with their own local
 *  account id, so a userId-only difference must never count as a content conflict).
 *  W35 (P3 2026-11-04): `ts`/`entity` are transport/capture-shape stamps some producers attach
 *  to the row envelope (oplog capture ts, entity tag) — the live call shape passes rows carrying
 *  them, and they were NOT in the skip set, so two CONTENT-IDENTICAL rows differed only in ts and
 *  contentDiffers reported a conflict, minting a junk conflictCopy (the contract "identical
 *  content → null copy" broke; it only stayed invisible because sync-apply-content has its own
 *  second guard). Same bookkeeping class as updatedAt/seq: never user content. */
const BOOKKEEPING = new Set(['id', 'updatedAt', 'seq', 'deviceId', 'deletedAt', 'userId', 'author', 'ts', 'entity'])
/** Key-order-insensitive JSON: peers build the payload object with different key insertion
 *  orders, so a content compare must sort keys recursively (round-3 fix). */
export function stableStringify(v) {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`
  if (v && typeof v === 'object') {
    const keys = Object.keys(v).sort()
    return `{${keys.map(k => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`
  }
  return JSON.stringify(v)
}

/** Content fingerprint: stableStringify with `userId` keys omitted at EVERY nesting level.
 *  Loop fix (2026-09-18 live incident): the todo payload carries data.userId, and each device
 *  re-stamps it to its OWN local account on write — so the two machines' stored copies of the
 *  same row permanently differ in data.userId. Comparing payloads with userId included made
 *  every round see "different content", re-materialize the loser as a fresh -conflict-
 *  recycle-bin copy, and bounce the re-captured winner back: a perpetual per-round conflict
 *  loop. userId (at any depth) is an account identifier, never user content. */
export function contentFingerprint(v) {
  if (Array.isArray(v)) return `[${v.map(contentFingerprint).join(',')}]`
  if (v && typeof v === 'object') {
    // userId: per-device account stamp. syncAuthor (protocol v3): per-device provenance stamp —
    // both are bookkeeping, never user content; a stamp-only difference must not read as a
    // content conflict.
    const keys = Object.keys(v).filter(k => k !== 'userId' && k !== 'syncAuthor').sort()
    return `{${keys.map(k => `${JSON.stringify(k)}:${contentFingerprint(v[k])}`).join(',')}}`
  }
  return JSON.stringify(v)
}

function contentDiffers(a, b) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const k of keys) {
    if (BOOKKEEPING.has(k)) continue
    // `deleted` is part of state but not user content; skipping it here means
    // a stale tombstone losing to a live edit still yields no conflict copy.
    if (k === 'deleted') continue
    const va = a[k]
    const vb = b[k]
    if (va === vb) continue
    // Payload objects (row.data) compare by CONTENT, not reference or key order —
    // transport adapters rebuild the payload object per ingest, so reference
    // equality would report a conflict for byte-identical content (round-3 fix).
    if (va && vb && typeof va === 'object' && typeof vb === 'object') {
      // Payloads (row.data) compare by CONTENT, key-order-insensitive, with per-device
      // account stamps (userId at any depth) excluded — see contentFingerprint above.
      if (contentFingerprint(va) !== contentFingerprint(vb)) return true
      continue
    }
    return true
  }
  return false
}

function loserCopy(loser) {
  return { ...loser, conflictOf: loser.id, conflictAt: loser.updatedAt }
}

/**
 * Merge two versions of the same todo row (same id).
 * @returns {{ row: object, conflictCopy: object|null }}
 *   row = surviving version; conflictCopy = preserved full content of the
 *   loser when its user-visible content differs from the winner (null when
 *   the outcome is a pure tombstone/identical-content result).
 */
export function mergeTodoRows(local, remote) {
  if (!local) return { row: remote, conflictCopy: null }
  if (!remote) return { row: local, conflictCopy: null }
  const c = compareRecency(local, remote)
  if (c === 0) return { row: local, conflictCopy: null }
  const winner = c > 0 ? local : remote
  const loser = c > 0 ? remote : local
  // Provenance (protocol v3, 2026-09-29): `author` = the device whose write produced that
  // version. Same author on BOTH sides means the loser is a STALE PRIOR VERSION of the same
  // writer's line (a peer that simply had not received the newer edit yet) — there is no
  // divergent edit to preserve, so no conflict copy. Different OR unknown authors = possibly
  // divergent edits; mint the copy (conservative: a junk copy can be ignored, a lost edit
  // cannot be recovered). This is the root fix for the junk-copy class — the stale base of
  // every edit used to materialize once per not-yet-synced peer and sync back to the editor.
  const sameLineage = !!winner.author && !!loser.author && winner.author === loser.author
  const conflictCopy = contentDiffers(winner, loser) && !loser.deleted && !sameLineage ? loserCopy(loser) : null
  return { row: winner, conflictCopy }
}

/**
 * plan_chips: row-level LWW + tombstone, identical rules to todos (doc §4.2:
 * `day` is a plain calendar string and takes no part in comparison).
 */
export function mergeChipRows(local, remote) {
  return mergeTodoRows(local, remote)
}

/**
 * Tomato ledger: append-only merge for the same tomatoId. Never deletes by CONTENT; the
 * row with the LARGER focusDuration wins (billing: over-record focus rather than
 * under-record); equal duration -> later updatedAt; then seq/deviceId.
 *
 * B1 (daily 2026-09-24): tombstones now participate — mergeTomatoRows used to ignore the
 * deleted flags entirely, so a LOCALLY deleted focus record was resurrected by ANY peer
 * live row (even an older one), contradicting the X1 ingress intent (sync-apply already
 * supplies the local tomato tombstone as localRow) and the §4.2 delete-wins rule. Same
 * shape as mergeTodoRows: a tombstone beats a live row iff deletedAt > live.updatedAt;
 * two tombstones resolve by recency; only when NEITHER side is deleted does the
 * focusDuration billing rule apply.
 * @returns {{ row: object }} no conflict copy — ledger rows are additive.
 */
export function mergeTomatoRows(local, remote) {
  if (!local) return { row: remote }
  if (!remote) return { row: local }
  if (local.deleted && !remote.deleted) {
    // Local tombstone vs peer live row: resurrect ONLY if the peer edit is strictly newer
    // than the deletion (same total-order rule as todos).
    return effectiveTs(remote) > effectiveTs(local) ? { row: remote } : { row: local }
  }
  if (!local.deleted && remote.deleted) {
    // Local live edit vs peer tombstone: the edit survives iff it is newer than the deletion.
    return effectiveTs(local) > effectiveTs(remote) ? { row: local } : { row: remote }
  }
  if (local.deleted && remote.deleted) {
    // W37 (2026-11-06): two tombstones resolve by RECENCY (updatedAt/deletedAt total order,
    // same rule as todos — see the module header and the B1 note above). The branch used to
    // fall through to the focusDuration billing rule, so the tombstone carrying the LARGER
    // focusDuration won even when it was the OLDER deletion: a newer deletedAt was overwritten
    // by a stale one and the resurrect path then aged the winner wrongly.
    const c = compareRecency(local, remote)
    return { row: c >= 0 ? local : remote }
  }
  if (local.focusDuration !== remote.focusDuration) {
    // KNOWN PRODUCT-SEMANTICS DECISION (W25-family merge doctrine, adjudicated and held for
    // 拍板/backlog — do NOT "fix" casually): winner selection IGNORES the succeed flag. An
    // ABANDONED peer row (succeed=0) with a longer focusDuration can therefore flip a completed
    // record's succeed=1 → 0, and stats-ops' `WHERE succeed=1` aggregation then silently drops
    // that day's focus. This is a documented trade-off of "prefer MORE focus duration" billing
    // (over-record rather than under-record), not an accident. A succeed-flag participation fix
    // was explicitly rejected / deferred pending product sign-off.
    return local.focusDuration > remote.focusDuration ? { row: local } : { row: remote }
  }
  const c = compareRecency(local, remote)
  return { row: c >= 0 ? local : remote }
}

/** Apply one incoming row into an in-memory Map store via the rules above. */
export function applyRow(store, incoming, { kind = 'todo' } = {}) {
  const merge = kind === 'tomato' ? mergeTomatoRows : mergeTodoRows
  const existing = store.get(incoming.id) ?? null
  const { row, conflictCopy } = merge(existing, incoming)
  store.set(incoming.id, row)
  return { row, conflictCopy }
}
