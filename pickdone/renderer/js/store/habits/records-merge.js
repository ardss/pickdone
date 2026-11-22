/** Pure records/tombstone merge helpers for the habits store (moved verbatim from
 *  store/habits.js, structure-size ratchet). No state, no persistence — every inbound
 *  boundary in store/habits.js routes through these so the merge semantics stay single-source. */

/** Records-map normalization: habits restored from old backups may lack the records field entirely; the
 *  streakOf/last30/toggleCheck getters assume it exists (`h.records[k]` throws → render crash). Coerce every
 *  habit to a plain object map on load. */
export function normalizeHabitRecords (habits) {
  for (const h of (Array.isArray(habits) ? habits : [])) {
    if (!h || typeof h !== 'object') continue
    if (!h.records || typeof h.records !== 'object') h.records = {}
    // [W8 fix] per-day un-check tombstones + check-in stamps ride INSIDE the habit object (not new
    // blob top-level keys — the main process's db-sync-schema HABITS_BLOB_OWNED only enumerates
    // blob top-level keys, so anything nested in `habits` syncs verbatim with no main-process
    // registration).
    if (h.uncheckedAt !== undefined && (h.uncheckedAt === null || typeof h.uncheckedAt !== 'object' || Array.isArray(h.uncheckedAt))) h.uncheckedAt = {}
    if (h.recordsAt !== undefined && (h.recordsAt === null || typeof h.recordsAt !== 'object' || Array.isArray(h.recordsAt))) h.recordsAt = {}
  }
  return habits
}

/** D15-B9 (2026-10-03, unit-tested): the module's ONE staleness predicate for inbound external
 *  rounds — TIES REJECT (prior writer wins, `<=`). applyExternalPatch used to hand-roll `<` and
 *  accept a same-ms LAN fold round, letting a tie round rewrite whole habits/moments arrays over
 *  state that had already recorded an equal-stamp write; its sibling applyExternal already used
 *  `<=` (D14-B15). Every inbound boundary below routes through this predicate so the semantics
 *  can never drift apart again. (replaceAll keeps the DB-restore tie-goes-to-DB contract and is
 *  deliberately NOT routed here — see its comment.) */
export function isStaleExternalRound (incomingSavedAt, currentSavedAt) {
  return (Number(incomingSavedAt) || 0) <= (Number(currentSavedAt) || 0)
}

/** D-wave (2026-10-14): union-max merge of two check-in records maps. Check-ins are monotonically
 *  INCREASING events, so for each day key we keep the LARGER value (a boolean `true` counts as 1).
 *  This is the semantics trade-off: a count-up style habit that was corrected DOWN on one device
 *  can be resurrected by an older peer copy — we accept losing a decrement rather than silently
 *  losing the other device's check-in, which the previous whole-array LWW replace did on EVERY
 *  concurrent check-in (the LAN fold channel is one blob, unlike settings' per-field rows). */
export function unionMaxRecords (incoming, local) {
  const out = Object.assign({}, incoming || {})
  for (const day of Object.keys(local || {})) {
    const l = Number(local[day]) || 0
    const cur = Number(out[day]) || 0
    if (l > cur) out[day] = local[day]
  }
  return out
}

/** [W8 fix] per-day union-max over the un-check tombstone maps: an un-check (like a check-in) is a
 *  per-day fact either device may record, so the LATEST tombstone per day survives the merge and
 *  propagates to peers (otherwise the peer's stale blob union-max re-resurrects the check-in). */
export function unionUncheckedAt (incoming, local) {
  const a = (incoming && typeof incoming === 'object' && !Array.isArray(incoming)) ? incoming : {}
  const b = (local && typeof local === 'object' && !Array.isArray(local)) ? local : {}
  const out = Object.assign({}, a)
  for (const day of Object.keys(b)) {
    if ((Number(b[day]) || 0) > (Number(out[day]) || 0)) out[day] = b[day]
  }
  return out
}

/** [W8 fix] inbound-record filter for the un-check tombstones: a day's union-max'd check-in is
 *  dropped when its tombstone is NEWER than the check-in's own write time (`recordsAt[day]`, a
 *  per-day stamp written by toggleCheck/setCheck on every check-in — records values themselves
 *  carry no timestamp). An un-check that happened after the check-in we know about cannot be
 *  resurrected by the union-max; conversely a check-in written AFTER the un-check (a re-check on
 *  another device) survives its stale tombstone. The tombstone keeps propagating
 *  (unionUncheckedAt), so the peer's stale copy is suppressed there too. Legacy records without a
 *  `recordsAt` stamp read as 0 → the tombstone wins (sticky default, same doctrine as the
 *  habits `deleted` array). Same-stamp ties go to the un-check (the later op in sequence; the
 *  D15-B9 "ties reject" doctrine). */
function filterUncheckedDays (habit) {
  if (!habit || !habit.uncheckedAt || typeof habit.uncheckedAt !== 'object') return habit
  const at = (habit.recordsAt && typeof habit.recordsAt === 'object' && !Array.isArray(habit.recordsAt)) ? habit.recordsAt : {}
  for (const day of Object.keys(habit.uncheckedAt)) {
    if (habit.records && habit.records[day] !== undefined &&
        (Number(habit.uncheckedAt[day]) || 0) >= (Number(at[day]) || 0)) {
      delete habit.records[day]
    }
  }
  return habit
}

/** Match incoming habits against the local array by id and fold the LOCAL check-ins that the
 *  incoming blob never saw into the incoming records (union-max). Config fields (name/color/
 *  frequency/deletion) still follow the blob-level savedAt LWW: habits absent from the incoming
 *  array stay absent, incoming config values win — only the records map is conservatively merged.
 *  [W8 fix] per-day un-check tombstones are union-max'd alongside (unionUncheckedAt) and then
 *  filter the merged records (filterUncheckedDays) — an un-check on either side cannot be
 *  resurrected by the union-max (sticky, same doctrine as the `deleted` array). */
export function mergeHabitRecords (incomingHabits, localHabits) {
  const localById = new Map((localHabits || []).filter(h => h && h.id != null).map(h => [h.id, h]))
  for (const h of incomingHabits) {
    const local = h && h.id != null ? localById.get(h.id) : null
    if (local && local.records && typeof local.records === 'object') {
      h.records = unionMaxRecords(h.records, local.records)
    }
    if (local) {
      // per-day max for BOTH timestamp maps (same semantics): the latest un-check and the latest
      // check-in each survive the merge so the tombstone-vs-record arbitration stays global
      h.uncheckedAt = unionUncheckedAt(h.uncheckedAt, local.uncheckedAt)
      h.recordsAt = unionUncheckedAt(h.recordsAt, local.recordsAt)
    }
    filterUncheckedDays(h)
  }
  return incomingHabits
}

/** [F2 2026-10-19 P2] moments union-merge (same family as unionMaxRecords): an inbound blob only
 *  carries the moments its author KNOWS about, so the previous whole-array LWW replace silently
 *  deleted the other device's countdowns/anniversaries on every concurrent edit. Merge by id:
 *  ids present on either side survive; for an id on both sides the incoming copy wins, and
 *  undefined fields backfill from the local copy (records' per-key union-max analog). */
export function unionMoments (incoming, local) {
  const out = (incoming || []).filter(m => m && m.id != null).map(m => ({ ...m }))
  const byId = new Map(out.map(m => [m.id, m]))
  for (const m of (local || [])) {
    if (!m || m.id == null) continue
    const cur = byId.get(m.id)
    if (!cur) { out.push({ ...m }); byId.set(m.id, out[out.length - 1]) }
    else for (const k of Object.keys(m)) if (cur[k] === undefined) cur[k] = m[k]
  }
  return out
}

/** [F3 fix] delete tombstones: delHabit records `{ id, deletedAt }` in the blob's `deleted` array,
 *  so a peer blob that still carries the habit (its savedAt may even be newer) can no longer
 *  resurrect it through mergeHabitRecords/applyExternal/applyExternalPatch. Backward compatible:
 *  blobs without a `deleted` field behave exactly as before (field optional, old readers ignore it,
 *  old blobs merge to an empty list).
 *  Cross-device caliber (minimal correct version): a tombstone WINS regardless of savedAt —
 *  deletion is sticky. Rationale: a habit id is `Date.now() + random suffix`, so a "re-created"
 *  habit with the same id is impossible by construction; any id reappearing in an inbound blob is
 *  a stale peer copy, and re-adding through addHabit mints a fresh id that no tombstone shadows.
 *  Records maps of surviving habits keep the d846a3e3 union-max merge — untouched.
 *  [W11 2026-10-26 recalibration] the "WINS regardless of savedAt" caliber above proved too
 *  blunt in multi-device setups: it let a peer's stale fold round carrying fields.deleted:[X]
 *  re-infect the tombstone after an upstream UN-DELETE and silently re-delete the revived
 *  habit on every inbound boundary. Inbound rounds now prune tombstones whose id arrives ALIVE
 *  in the habits/moments arrays with deletedAt predating the round's savedAt (see
 *  pruneSupersededTombstones); ids absent from the inbound arrays keep the full stickiness
 *  described above (old backups still cannot resurrect). */
export function mergeHabitTombstones (local, incoming) {
  const out = new Map((local || []).filter(t => t && t.id != null).map(t => [t.id, Number(t.deletedAt) || 0]))
  for (const t of (incoming || [])) {
    if (!t || t.id == null) continue
    const at = Number(t.deletedAt) || 0
    if (!out.has(t.id) || at > (out.get(t.id) || 0)) out.set(t.id, at)
  }
  return Array.from(out, ([id, deletedAt]) => ({ id, deletedAt }))
}

/** Drop tombstoned ids from an inbound habits array (returns the array unchanged when nothing is
 *  tombstoned). Applied at every inbound boundary so a peer blob can never resurrect a deletion. */
export function applyHabitTombstones (habits, tombstones) {
  const dead = new Set((tombstones || []).filter(t => t && t.id != null).map(t => t.id))
  if (!dead.size) return habits
  return habits.filter(h => !(h && h.id != null && dead.has(h.id)))
}

/** [W11 2026-10-26 P2] prune tombstones SUPERSEDED by an inbound round: if the inbound blob/patch
 *  POSTDATES the delete (`deletedAt < inboundSavedAt`) AND still carries the id ALIVE in its
 *  habits/moments array, the delete was undone upstream — the incoming alive row outranks the
 *  stale tombstone. Rationale: mergeHabitTombstones is a union that only ADDS, so in any
 *  multi-device setup a peer's fold round carrying `fields.deleted:[X]` re-infected the tombstone
 *  after the W10 force-restore had pruned it locally, silently re-deleting the just-undone habit
 *  on this device. Ids NOT present in the inbound array keep FULL stickiness (a peer that never
 *  saw the habit is not evidence of an un-delete — an old backup without the id must not clear
 *  the tombstone). Returns the SAME array when nothing is pruned (callers rely on reference
 *  identity to avoid spurious `changed` flags). */
export function pruneSupersededTombstones (tombstones, inboundIds, inboundSavedAt) {
  // non-array input (e.g. a state without the optional tombstone fields) passes through
  // UNCHANGED — callers key their `changed` flags on reference identity
  if (!Array.isArray(tombstones)) return tombstones
  const list = tombstones
  const at = Number(inboundSavedAt) || 0
  if (!at || !list.length || !inboundIds || !inboundIds.size) return list
  const out = list.filter(t => !(t && t.id != null && inboundIds.has(t.id) && (Number(t.deletedAt) || 0) < at))
  return out.length === list.length ? list : out
}

/** [W7-R 2026-10-23 P2] moments deletion tombstones — same shape and stickiness caliber as the
 *  habits `deleted` array above. delMoment used to only filter the local array, so a peer blob
 *  (or a synced round with an equal/newer savedAt) whose `moments` still carried the deleted id
 *  resurrected it through the unionMoments merge at every inbound boundary (union-merge keeps
 *  ids present on EITHER side — exactly the resurrection vector). `deletedMoments` rides the
 *  blob top level next to `deleted`; both the tombstone-shape helpers above are id-generic
 *  ({ id, deletedAt }), so they are reused as-is (aliases exported for readability/tests). */
export const mergeMomentTombstones = mergeHabitTombstones
export const applyMomentTombstones = applyHabitTombstones
