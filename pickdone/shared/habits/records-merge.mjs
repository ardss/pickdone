/** Pure records/tombstone merge helpers for the habits domain (single source of truth shared by
 *  desktop renderer store/habits.js, desktop main cross-platform repo, shared dto-service,
 *  web sync-engine, and mobile sync-cycle). No state, no persistence. */

function plainMap (m) {
  return (m && typeof m === 'object' && !Array.isArray(m)) ? m : {}
}

/** Records-map normalization: habits restored from old backups may lack the records field entirely; the
 *  streakOf/last30/toggleCheck getters assume it exists (`h.records[k]` throws -> render crash). Coerce every
 *  habit to a plain object map on load. */
export function normalizeHabitRecords (habits) {
  for (const h of (Array.isArray(habits) ? habits : [])) {
    if (!h || typeof h !== 'object') continue
    if (!h.records || typeof h.records !== 'object' || Array.isArray(h.records)) h.records = {}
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
 *  rounds — TIES REJECT (prior writer wins, `<=`). */
export function isStaleExternalRound (incomingSavedAt, currentSavedAt) {
  return (Number(incomingSavedAt) || 0) <= (Number(currentSavedAt) || 0)
}

/** D-wave (2026-10-14): union-max merge of two check-in records maps. Check-ins are monotonically
 *  INCREASING events, so for each day key we keep the LARGER value (a boolean `true` counts as 1). */
export function unionMaxRecords (incoming, local) {
  const out = Object.assign({}, plainMap(incoming))
  const loc = plainMap(local)
  for (const day of Object.keys(loc)) {
    const l = Number(loc[day]) || 0
    const cur = Number(out[day]) || 0
    if (l > cur) out[day] = loc[day]
  }
  return out
}

/** [W8 fix] per-day union-max over the un-check tombstone maps (and recordsAt stamp maps). */
export function unionUncheckedAt (incoming, local) {
  const a = plainMap(incoming)
  const b = plainMap(local)
  const out = Object.assign({}, a)
  for (const day of Object.keys(b)) {
    if ((Number(b[day]) || 0) > (Number(out[day]) || 0)) out[day] = b[day]
  }
  return out
}

/** [W8 fix, W96-adjudicated] inbound-record filter for the un-check tombstones: a day's union-max'd check-in is
 *  dropped when its tombstone is NEWER THAN OR EQUAL TO the check-in's own write time
 *  (`recordsAt[day]`). A check-in written strictly AFTER the un-check survives its stale tombstone.
 *  The >= tie is deliberate (W96 triage reverted a brief ">" probe): a same-millisecond check-in
 *  + un-check resolves toward the un-check — the later intent — which also keeps a stampless
 *  legacy peer copy from resurrecting the day (w8-store F2.5 pins both halves). */
export function filterUncheckedDays (habit) {
  if (!habit || !habit.uncheckedAt || typeof habit.uncheckedAt !== 'object') return habit
  const at = plainMap(habit.recordsAt)
  for (const day of Object.keys(habit.uncheckedAt)) {
    if (habit.records && habit.records[day] !== undefined &&
        (Number(habit.uncheckedAt[day]) || 0) >= (Number(at[day]) || 0)) {
      delete habit.records[day]
    }
  }
  return habit
}

/** Match incoming habits against the local array by id and fold the LOCAL check-ins that the
 *  incoming blob never saw into the incoming records (union-max), plus per-day un-check
 *  tombstone arbitration. */
export function mergeHabitRecords (incomingHabits, localHabits) {
  const localById = new Map((localHabits || []).filter(h => h && h.id != null).map(h => [h.id, h]))
  for (const h of incomingHabits) {
    const local = h && h.id != null ? localById.get(h.id) : null
    if (local && local.records && typeof local.records === 'object') {
      h.records = unionMaxRecords(h.records, local.records)
    }
    if (local) {
      h.uncheckedAt = unionUncheckedAt(h.uncheckedAt, local.uncheckedAt)
      h.recordsAt = unionUncheckedAt(h.recordsAt, local.recordsAt)
    }
    filterUncheckedDays(h)
  }
  return incomingHabits
}

/** [F2 2026-10-19 P2] moments union-merge by id. */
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

/** [F3 fix] delete tombstones union-max by id ({ id, deletedAt }). */
export function mergeHabitTombstones (local, incoming) {
  const out = new Map((local || []).filter(t => t && t.id != null).map(t => [t.id, Number(t.deletedAt) || 0]))
  for (const t of (incoming || [])) {
    if (!t || t.id == null) continue
    const at = Number(t.deletedAt) || 0
    if (!out.has(t.id) || at > (out.get(t.id) || 0)) out.set(t.id, at)
  }
  return Array.from(out, ([id, deletedAt]) => ({ id, deletedAt }))
}

/** Drop tombstoned ids from an inbound habits array. */
export function applyHabitTombstones (habits, tombstones) {
  const dead = new Set((tombstones || []).filter(t => t && t.id != null).map(t => t.id))
  if (!dead.size) return habits
  return habits.filter(h => !(h && h.id != null && dead.has(h.id)))
}

/** [W11 2026-10-26 P2] prune tombstones superseded by an inbound round carrying the id alive
 *  with deletedAt predating inboundSavedAt. */
export function pruneSupersededTombstones (tombstones, inboundIds, inboundSavedAt) {
  if (!Array.isArray(tombstones)) return tombstones
  const list = tombstones
  const at = Number(inboundSavedAt) || 0
  if (!at || !list.length || !inboundIds || !inboundIds.size) return list
  const out = list.filter(t => !(t && t.id != null && inboundIds.has(t.id) && (Number(t.deletedAt) || 0) < at))
  return out.length === list.length ? list : out
}

export const mergeMomentTombstones = mergeHabitTombstones
export const applyMomentTombstones = applyHabitTombstones

// ---- Per-row cross-platform sync merge (shared by desktop dto-service, web, and mobile) ----

function mapsEqual (a, b) {
  const ma = plainMap(a)
  const mb = plainMap(b)
  const ka = Object.keys(ma).filter(k => ma[k] !== undefined)
  const kb = Object.keys(mb).filter(k => mb[k] !== undefined)
  if (ka.length !== kb.length) return false
  for (const k of ka) {
    if (ma[k] !== mb[k]) return false
  }
  return true
}

/** True when two habit rows carry identical check-in records, recordsAt, and uncheckedAt maps. */
export function habitRecordMapsEqual (a, b) {
  return mapsEqual(a && a.records, b && b.records) &&
    mapsEqual(a && a.recordsAt, b && b.recordsAt) &&
    mapsEqual(a && a.uncheckedAt, b && b.uncheckedAt)
}

function mergeMapsPair (incoming, local) {
  const box = {
    records: unionMaxRecords(incoming && incoming.records, local && local.records),
    recordsAt: unionUncheckedAt(incoming && incoming.recordsAt, local && local.recordsAt),
    uncheckedAt: unionUncheckedAt(incoming && incoming.uncheckedAt, local && local.uncheckedAt)
  }
  filterUncheckedDays(box)
  return box
}

/**
 * Adjudicate and merge one inbound cross-platform habit row against a local habit row.
 * Config fields (name, color, frequency, deletion) follow updatedAt LWW with conflict surfacing
 * for delete-vs-edit collisions; check-in maps (records, recordsAt, uncheckedAt) ALWAYS union-merge
 * with uncheck-tombstone arbitration so concurrent check-ins on two devices never erase each other.
 *
 * Returns { apply: boolean, verdict: string, row?: object } where verdict matches VERDICTS values.
 */
export function mergeHabitRow (local, incoming, { now = Date.now() } = {}) {
  if (!incoming || incoming.id == null || incoming.id === '') {
    return { apply: false, verdict: 'rejected' }
  }
  const inStamp = Number(incoming.updatedAt) || 0
  const inDeleted = Boolean(incoming.deleted)

  if (!local) {
    const maps = mergeMapsPair(incoming, null)
    const row = {
      ...incoming,
      id: String(incoming.id),
      ...maps,
      deleted: inDeleted ? 1 : 0,
      deletedAt: inDeleted ? (Number(incoming.deletedAt) || inStamp || now) : 0,
      updatedAt: inStamp || now
    }
    return { apply: true, verdict: 'applied', row }
  }

  const localStamp = Number(local.updatedAt) || 0
  const localDeleted = Boolean(local.deleted)

  if (localDeleted && inDeleted) {
    if (localStamp === inStamp) return { apply: false, verdict: 'idempotent_skip' }
    if (localStamp > inStamp) return { apply: false, verdict: 'stale_skip' }
    return {
      apply: true,
      verdict: 'applied',
      row: {
        ...local,
        ...incoming,
        id: String(incoming.id),
        deleted: 1,
        deletedAt: Math.max(Number(local.deletedAt) || 0, Number(incoming.deletedAt) || inStamp || now),
        updatedAt: inStamp || now
      }
    }
  }

  if (localDeleted !== inDeleted) {
    if (localStamp > inStamp) return { apply: false, verdict: 'stale_skip' }
    if (!localDeleted && inDeleted) {
      return {
        apply: true,
        verdict: 'conflict_tombstone_wins',
        row: {
          ...local,
          ...incoming,
          id: String(incoming.id),
          deleted: 1,
          deletedAt: Number(incoming.deletedAt) || inStamp || now,
          updatedAt: inStamp || now
        }
      }
    }
    // localDeleted && !inDeleted (inStamp >= localStamp): revive habit with normalized maps
    const maps = mergeMapsPair(incoming, local)
    return {
      apply: true,
      verdict: 'conflict_edit_wins',
      row: {
        ...local,
        ...incoming,
        id: String(incoming.id),
        ...maps,
        deleted: 0,
        deletedAt: 0,
        updatedAt: inStamp || now
      }
    }
  }

  // Both live: config follows updatedAt LWW; check-in maps always union-merge.
  const maps = mergeMapsPair(incoming, local)
  const localUnchanged = habitRecordMapsEqual(local, maps)

  if (localStamp === inStamp) {
    if (localUnchanged) return { apply: false, verdict: 'idempotent_skip' }
    const incomingHasAll = habitRecordMapsEqual(incoming, maps)
    const nextStamp = incomingHasAll ? inStamp : Math.max(localStamp + 1, now)
    return {
      apply: true,
      verdict: 'applied',
      row: {
        ...incoming,
        ...local,
        id: String(local.id),
        ...maps,
        deleted: 0,
        deletedAt: 0,
        updatedAt: nextStamp
      }
    }
  }

  if (localStamp > inStamp) {
    if (localUnchanged) return { apply: false, verdict: 'stale_skip' }
    // Local config stays authoritative, but incoming check-in / uncheck facts are folded in.
    return {
      apply: true,
      verdict: 'applied',
      row: {
        ...incoming,
        ...local,
        id: String(local.id),
        ...maps,
        deleted: 0,
        deletedAt: 0,
        updatedAt: localStamp
      }
    }
  }

  // inStamp > localStamp: incoming config wins, check-in maps union-merged.
  return {
    apply: true,
    verdict: 'applied',
    row: {
      ...local,
      ...incoming,
      id: String(incoming.id),
      ...maps,
      deleted: 0,
      deletedAt: 0,
      updatedAt: inStamp || now
    }
  }
}

/** Pure immutable toggle of a single YYYY-MM-DD check-in day on a habit row (matches desktop
 *  store/habits.js toggleCheck semantics: recordsAt on check-in, uncheckedAt tombstone on un-check). */
export function toggleHabitCheckIn (habit, dayKey, now = Date.now()) {
  if (!habit || typeof habit !== 'object') throw new TypeError('toggleHabitCheckIn: habit object required')
  if (!dayKey || typeof dayKey !== 'string') throw new TypeError('toggleHabitCheckIn: YYYY-MM-DD dayKey required')
  const records = { ...plainMap(habit.records) }
  const recordsAt = { ...plainMap(habit.recordsAt) }
  const uncheckedAt = { ...plainMap(habit.uncheckedAt) }
  const ts = Math.max(Number(now) || Date.now(), (Number(habit.updatedAt) || 0) + 1)
  if (records[dayKey]) {
    delete records[dayKey]
    uncheckedAt[dayKey] = ts
  } else {
    records[dayKey] = true
    recordsAt[dayKey] = ts
    delete uncheckedAt[dayKey]
  }
  // Callers hand in a Vue reactive row straight from the template; IndexedDB refuses to store a
  // Proxy ("could not be cloned"), so the result is deep-copied into plain JSON data. Habit rows
  // hold only JSON types.
  const next = {
    ...habit,
    records,
    recordsAt,
    uncheckedAt,
    deleted: 0,
    deletedAt: 0,
    updatedAt: ts
  }
  return JSON.parse(JSON.stringify(next))
}
