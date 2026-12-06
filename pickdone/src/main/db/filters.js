/**
 * Saved-filter ops extracted verbatim from db.js (structure-size ratchet). Pure relocation:
 * db.js keeps thin delegates in OPS so every db.call surface and return shape is unchanged.
 */
// D4 2026-09-24: conds whitelist/parse moved to shared/filter-core.mjs (single source with
// cli/lib.js applyViewConds and renderer FilterView.vue — the three copies could drift silently)
const { normConds, parseConds } = require('../../../shared/filter-core.mjs') // require(esm) — Node >= 22.12
const { isBlankishName } = require('../blankish-name.cjs')
const { tombstoneStamps, positiveMs } = require('../tombstone.js')

// W76-F2 (LOW-M): structured guard-refusal surface, mirroring db-category-ops
// lastCategoryGuardError. Cleared on every invocation, set only on blank-name INSERT refusals.
exports.lastFilterGuardError = null

// ===== Saved filters (smart lists): conds stores the condition JSON (catId/priority/dateMode) =====
// Deletes are tombstones (P1 sync groundwork): a soft-deleted filter row must survive to propagate
// to other devices; the recycle semantics stay invisible because filterList filters deleted=0.
// F3b (2026-09-20): updatedAt exposed — the sync LWW gate needs the row's age, otherwise a
// filter edit from a peer was refused for any filter this device already had (ageUnknown).
exports.filterList = db => db.prepare('SELECT * FROM filters WHERE deleted = 0 ORDER BY sort, id').all().map(r => ({ id: r.id, name: r.name, conds: parseConds(r.conds), sort: r.sort, updatedAt: r.updatedAt || 0 }))

exports.filterUpsert = (db, f) => {
  exports.lastFilterGuardError = null
  // W63-F2: code-point-safe name clamp — a bare UTF-16 .slice could split a surrogate pair at
  // the boundary (lone-surrogate residue defeated the W51-F2 no-op equality, emitting a ghost
  // oplog delta on every identical re-save).
  let name = require('../sanitize').clipCodePoints(String(f && f.name || ''), 50)
  const conds = JSON.stringify(normConds(f && f.conds))
  // W90 F3 (P3): normalize sort ONCE at entry. The no-op suppression compare used raw
  // `(f.sort || 0)` while the write path below writes the same raw value into the INTEGER
  // sort column — a string-sort caller ("5") never compared equal to the stored numeric 5
  // ("5" !== 5), so every identical re-save re-aged the LWW stamp and minted a phantom
  // oplog delta: exactly the fake-delta class the P2 2026-09-17 suppression here kills.
  // One normalized number is used in BOTH the compare and every write.
  const sort = Number(f.sort) || 0
  // W51 F2 (P3): mirror the upsertCategory blank-name UPDATE guard. The UPDATE below wrote
  // name=? unguarded — a degraded writer `{id, name:''}` (whitespace/zero-width included)
  // blanked an existing smart list's name and fanned the blanking out via the oplog. When a
  // live current row exists, a blank incoming name keeps cur.name for that field (filter
  // UPDATE always sets deleted=0, so there is no tombstone exemption to carve out here).
  const blankName = isBlankishName(name)
  if (f.id) {
    // P2 2026-09-17 no-op suppression (same rule as upsertCategory): re-saving identical content
    // used to overwrite updatedAt=now (faking LWW freshness) and emit a fake oplog delta per save.
    // Un-deletes on conflict are intentional, so a resurrected tombstone still writes.
    const cur = db.prepare('SELECT name, conds, sort, deleted, updatedAt FROM filters WHERE id = ?').get(f.id)
    // W51 F2 (P3): resolve the guarded name BEFORE the no-op compare, so a blank-name echo of
    // identical content is suppressed (not re-stamped) and the UPDATE below never writes ''.
    const writeName = (cur && blankName) ? cur.name : name
    name = writeName
    if (cur && cur.deleted === 0 && cur.name === name && cur.conds === conds && cur.sort === sort) return false
    // M2 (2026-09-20): preserve an explicit updatedAt (sync apply carries the peer row's LWW age)
    // instead of re-stamping now() — same rationale as planAddMany above. Renderer callers omit it and get now().
    // W37 (2026-11-06): the explicit stamp used to bypass the monotonic guard entirely — a sync
    // replay of an OLD stamp landed verbatim, violating the D20 strictly-monotonic contract (two
    // same-ms writes must still advance LWW; an old replay must never rewind the row's age).
    // Adopted only when it is >= the guard (now vs cur.updatedAt+1); otherwise the guard wins.
    const guard = Math.max(Date.now(), ((cur && cur.updatedAt) || 0) + 1) // D20: strictly monotonic vs the row's own stamp — two same-ms edits must still advance LWW (F3b red on fast CI disks)
    const explicit = Number(f.updatedAt) > 0 ? Number(f.updatedAt) : null
    const stamp = explicit != null && explicit >= guard ? explicit : guard
    const info = db.prepare('UPDATE filters SET name=?, conds=?, sort=?, deleted=0, deletedAt=0, updatedAt=? WHERE id=?').run(name, conds, sort, stamp, f.id)
    // Round-1 P0 (2026-09-21): sync apply passes an explicit id — when the row does not exist
    // locally the UPDATE matched 0 rows, yet the oplog still logged a phantom pointer and the
    // next egress fabricated a fresh tombstone for it (delete-wins LWW then deleted the
    // SOURCE's live filter). INSERT fallback mirrors planAddMany/upsertCategory upsert
    // semantics: an explicit id that is absent locally is created, never tombstoned.
    if (info.changes === 0) {
      // W76-F2: absent-row INSERT fallback refuses a blank name too (same structured refusal
      // surface as the no-id INSERT path below — bulk/sync callers read lastFilterGuardError).
      if (blankName) {
        exports.lastFilterGuardError = { code: 'FILTER_BLANK_NAME', message: 'FILTER_BLANK_NAME: an absent filter row refuses a blank/whitespace-only name (explicit-id INSERT fallback)' }
        return false
      }
      db.prepare('INSERT INTO filters (id, name, conds, sort, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)')
        .run(f.id, name, conds, sort, stamp, stamp)
    }
    return f.id
  }
  // W37 (2026-11-06): same guard as the UPDATE path above — an explicit stamp from the sync
  // channel is adopted only when it is >= now; an OLD replayed stamp must not land verbatim.
  // (The UPDATE path above guards against the row's own stamp instead — that is where peer ages
  // must survive verbatim.)
  // W41-F2 (P3): blank-name INSERT guard — the no-id INSERT had zero validation, so a degraded
  // writer minted junk rows with name='' that fanned out via the oplog and, carrying a fresh
  // auto-increment id, could never be LWW-deduped by peers. Same caliber as the upsertCategory
  // P1-2026-10-08 choke-point guard (blankish includes zero-width spellings). House no-op
  // convention: refuse the write, return false, no row, no oplog delta — bulk/sync loops stay
  // intact. Sync-inbound writes always carry an explicit id, so the LWW-dedupable UPDATE path
  // above is untouched.
  if (isBlankishName(name)) {
    exports.lastFilterGuardError = { code: 'FILTER_BLANK_NAME', message: 'FILTER_BLANK_NAME: a new filter row refuses a blank/whitespace-only name' }
    return false
  }
  const guard = Date.now()
  const explicit = Number(f && f.updatedAt) > 0 ? Number(f.updatedAt) : null
  const stamp = explicit != null && explicit >= guard ? explicit : guard
  const r = db.prepare('INSERT INTO filters (name, conds, sort, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)').run(name, conds, sort, stamp, stamp) // W40-F2: createdAt reuses `stamp` — a second now() could invert the pair (createdAt > updatedAt)
  return Number(r.lastInsertRowid)
}

// R7 P1-2: opts {deletedAt, updatedAt} (sync apply path) preserve the winner's tombstone stamps —
// a local re-stamp replaced the true deletion time and re-won LWW on the origin (echo bounce).
// Idempotent: an already-deleted row is left untouched (no re-stamp, no phantom oplog delta).
exports.filterDelete = (db, id, opts = {}) => {
  // db.call passes params verbatim: the sync path sends [id, {deletedAt, updatedAt}] as one arg
  if (Array.isArray(id)) { opts = id[1] || {}; id = id[0] }
  const now = Date.now()
  // Stamp resolution lives in tombstone.js (one rule for all delete paths — same as plan
  // chips / tomato ledger, plans.js + tomato-ops.js). The raw `opts.deletedAt || now` guard
  // used to let the STRING "0" (or a negative / garbage value — all truthy) land verbatim in
  // the INTEGER tombstone column: the row then read as epoch-old and lost LWW against every
  // peer live copy. A tombstone stamp is a POSITIVE epoch-ms or it is absent.
  const o = opts && typeof opts === 'object' ? opts : {}
  const dAt = tombstoneStamps(o, { deletedAt: now }).deletedAt ?? now
  const updatedAt = positiveMs(o.updatedAt) ?? dAt
  const r = db.prepare('UPDATE filters SET deleted=1, deletedAt=?, updatedAt=? WHERE id = ? AND deleted=0').run(dAt, updatedAt, id)
  return r.changes > 0
}
