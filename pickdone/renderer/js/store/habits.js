/** Habit check-ins + countdown/memorial dates — localStorage (instantly available on first paint) + main DB meta table (durable source of truth, covered by auto backup)
 *  habit: { id, name, color, createdAt, records: { 'YYYY-MM-DD': true },
 *           frequency: { type: 'daily'|'weekdays'|'interval', weekdays: [1,3,5], intervalN: 2 } }
 *  moment: { id, name, date(YYYY-MM-DD), kind: 'countdown' | 'memorial' } */
import { commit as commitCommand } from "../utils/commandBus.js"

const LS_KEY = 'habitsState'
/** DB meta key MUST carry the `db.` prefix: the v6 sync-schema bridge (src/main/db-sync-schema.js
 *  SYNC_BLOB_KEYS) only mirrors `db.settingsState` / `db.habitsState` into settings_rows — the bare
 *  legacy `habitsState` row never synced. One-time migration: initFromDb reads `db.habitsState`
 *  falling back to the legacy key, and (on fallback) copies the blob to the new key; the legacy row
 *  is left in place during the transition (a later schema migration may sweep it). */
const META_KEY = 'db.habitsState'
const LEGACY_META_KEY = 'habitsState'
/** Aux→main relay ping: aux windows can't call setMeta (MAIN_WINDOW_ONLY_OP); they write LS + this ping,
 *  and the main window's storage listener below re-persists the blob to the DB on its behalf. */
const SYNC_KEY = 'habitsSyncPing'
/** Persistence blob format version: readers treat old unstamped data as v1 (behavior unchanged) */
const SCHEMA_V = 1
const PALETTE = ['#0f9d8f', '#f76e6e', '#f2a63b', '#7ac74f', '#5aa9e6', '#9d8df1', '#eb96c3']

/** Records/tombstone merge domain moved verbatim to habits/records-merge.js
 *  (structure-size ratchet): normalization, staleness predicate, union-max records/tombstone
 *  merges, moments union-merge and the superseded-tombstone prune. store/habits.js re-exports
 *  the public names so every importer/test surface stays byte-identical. */
import {
  normalizeHabitRecords, isStaleExternalRound, mergeHabitRecords, unionMoments,
  mergeHabitTombstones, applyHabitTombstones, pruneSupersededTombstones,
  mergeMomentTombstones, applyMomentTombstones,
} from './habits/records-merge.js'
export {
  normalizeHabitRecords, isStaleExternalRound, unionMaxRecords, unionUncheckedAt,
  unionMoments, mergeHabitTombstones, applyHabitTombstones,
  mergeMomentTombstones, applyMomentTombstones,
} from './habits/records-merge.js'

/** W77-F1 fix4 (LOW-M): downgrade-drown latch. readLs refuses a future-schema blob (returns null →
 *  empty defaults) but persist used to have no schema floor — a future blob + one local edit erased
 *  the future-version data from LS AND the durable DB meta row (the exact downgrade-drown shape the
 *  replaceAll W8 guard blocks at the restore boundary). Once a foreign future blob is seen this
 *  session, every persist refuses until the upgraded app version consumes the blob. */
let _futureBlobLatched = false
export function habitsFutureBlobLatched () { return _futureBlobLatched }
/** Test seam: the latch is one-way by design; tests need to reset it between cases. */
export function _resetFutureBlobLatch () { _futureBlobLatched = false }

function readLs () {
  try {
    const d = JSON.parse(localStorage.getItem(LS_KEY))
    if (d && Array.isArray(d.habits)) {
      // Format-version tolerance: old unstamped data treated as v1 (behavior unchanged)
      if ((d.schemaV || 1) > SCHEMA_V) { _futureBlobLatched = true; return null }
      normalizeHabitRecords(d.habits); return d
    }
  } catch {}
  return null
}

/** First-paint state: localStorage takes precedence (synchronously available); newer values from the main DB are merged by initFromDb at startup */
function load () {
  const d = readLs()
  if (d) return { habits: d.habits, moments: d.moments || [], savedAt: d.savedAt || 0, deleted: d.deleted || [], deletedMoments: d.deletedMoments || [] }
  return { habits: [], moments: [], savedAt: 0, deleted: [], deletedMoments: [] }
}

/** Aux-window detection: same judgment as dbMirror's writeNow (float / quick-add hashes).
 *  setMeta is a MAIN_WINDOW_ONLY_OP — an aux window's direct dbCall is rejected by the main process,
 *  which previously left the aux window's LS edit never reaching the durable DB copy.
 *  Review P3 (2026-09-22): the helper is centralized in utils/auxWindow.js (shared with
 *  todoBackup/settings); re-exported here for the existing habits-specific importers. */
export { isAuxWindow } from '../utils/auxWindow.js'
import { isAuxWindow } from '../utils/auxWindow.js'
// B7 (daily 2026-09-24): reuse dbMirror's read sentinel — same fix family as F-C4 on the
// settings side. The old inline getMeta + silent catch collapsed "read FAILED" into "no
// mirror": a transient getMeta rejection at startup left the stale LS blob in place and the
// NEXT persist() drowned the (newer) durable DB copy under it.
import { restoreFromDb, DB_MIRROR_ERROR, consumeUnflushed } from '../utils/dbMirror.js'
import { preserveCorrupt } from '../utils/corrupt-quarantine.js'
// F-C7 (maint/dw wave3): local day-key from the shared module — was hand-rolled twice below
import { localDayKey } from '../../../shared/date-key.mjs'

/** Dual write: localStorage (synchronous fallback) + main DB meta table (source of truth, included in auto backup).
 *  Aux windows: LS write + relay ping only — the main window's storage listener persists to the DB on their behalf. */
function persist (state) {
  // W77-F1 fix4: refuse while a future-schema blob is latched — writing now would replace the
  // foreign blob in LS and (main window) mirror that replacement into the DB meta row, erasing
  // data this older version cannot even read. Loud, not silent.
  if (_futureBlobLatched) {
    console.error('[habits] persist REFUSED: a future-schema habits blob was seen in localStorage this session — writing would drown newer-version data (upgrade the app to consume it)')
    return
  }
  // [F3 fix] the blob now carries the deletion tombstones (additive field — old readers/blobs
  // without it behave unchanged)
  const blob = { schemaV: SCHEMA_V, habits: state.habits, moments: state.moments || [], savedAt: Date.now(), deleted: state.deleted || [], deletedMoments: state.deletedMoments || [] }
  state.savedAt = blob.savedAt
  try { localStorage.setItem(LS_KEY, JSON.stringify(blob)) } catch {}
  try {
    if (!window.todoAPI || !window.todoAPI.dbCall) return
    if (isAuxWindow()) {
      try { localStorage.setItem(SYNC_KEY, String(Date.now()) + ':' + Math.random().toString(36).slice(2)) } catch (e) { /* empty */ }
      return
    }
    // 2026-09-12: silent .catch(() => {}) hid meta write failures (DB is the durable source of truth) — log them
    return commitCommand("meta", "put", [META_KEY, JSON.stringify(blob)]).catch(e => console.error('[habits] setMeta failed:', e))
  } catch (e) { /* empty environment */ }
}

// Main window relay: an aux window's habits edit arrives via LS + ping; the main window re-reads the
// blob, feeds it into the main window's Vuex state (applyExternal — otherwise the next main-window
// persist would overwrite the aux edit with stale state) and writes the durable DB meta row on its
// behalf (storage events only fire in the OTHER windows, so the writer never relays itself).
let externalApplier = null
let liveState = null // [W22 P1] live Vuex state (state factory capture): lets the relay persist the MERGED state; null until a store exists → legacy raw-blob write
/** Hook for main.js: register a callback receiving every external (aux-window) habits blob so it can
 *  be applied to the main window's Vuex store. U-10: the callback must RETURN whether the blob was
 *  accepted (same savedAt guard as applyExternal) — the relay only persists accepted blobs to the DB. */
export function onExternalHabitBlob (fn) { externalApplier = typeof fn === 'function' ? fn : null }

/** Test seam: the relay runs from the module-level storage listener; behavior tests invoke it directly. */
export const _testInternals = { relayAuxBlob }

function relayAuxBlob () {
  // 2026-10-09 P3: distinguish "no blob at all" (consume the ping — nothing to relay) from "blob
  // present but corrupt" (KEEP the ping). The old `if (!d) removeItem(SYNC_KEY)` collapsed both:
  // a corrupt LS blob (quota-corrupt JSON / shape junk) silently consumed every aux check-in ping
  // — the float window's check-ins were dropped forever with no trace. Corrupt bytes go through
  // the codebase's quarantine-first contract (preserveCorrupt) so they can be recovered, the
  // error is loud, and the ping stays on its retry channel.
  let raw = null
  try { raw = localStorage.getItem(LS_KEY) } catch (e) { raw = null }
  if (raw == null) { try { localStorage.removeItem(SYNC_KEY) } catch (e) { /* empty */ } return }
  const d = readLs()
  if (!d) {
    console.error('[habits] relay: LS blob corrupt — ping KEPT for retry (aux check-in not dropped)')
    try { preserveCorrupt('habits.relay', LS_KEY, raw) } catch (e) { console.error('[habits] relay: corrupt-blob quarantine failed:', e) }
    return
  }
  try {
    // U-10 (2026-09-20): the durable DB write only happens when the applier ACCEPTED the blob (a
    // stale round must not clobber newer DB state). No applier (headless/test) → `d` IS the
    // freshest state known to this window: write it directly.
    let accepted = true
    if (externalApplier) {
      accepted = false
      try { accepted = externalApplier(d) === true } catch (e) { console.error('[habits] external blob apply failed:', e) }
    }
    if (!accepted) return
    // [W22 P1 durability fix] applyExternal merged `d` into live state (union-max records, tombstones,
    // moments) but deliberately does NOT persist (no-echo contract); the relay used to write the RAW
    // aux blob — a restart replayed it via initFromDb → replaceAll, erasing the merged check-ins from LS+DB+memory.
    const settlePing = p => Promise.resolve(p).then(() => { try { localStorage.removeItem(SYNC_KEY) } catch (e) { /* empty */ } }, err => console.error('[habits] relay setMeta failed — ping kept for retry:', err))
    if (liveState) { // merged-state persist (above); no echo — no ping is written, LS events skip the writer window
      let p = null; try { p = persist(liveState) } catch (e) { console.error('[habits] relay persist failed — ping kept for retry:', e) }
      settlePing(p); return
    }
    if (typeof window !== 'undefined' && window.todoAPI && window.todoAPI.dbCall) settlePing(commitCommand("meta", "put", [META_KEY, JSON.stringify(d)])) // no live state (headless): `d` is the freshest state known here (U-10)
  } catch (err) { /* empty */ }
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !isAuxWindow()) {
  window.addEventListener('storage', e => {
    if (!e || e.key !== SYNC_KEY) return
    relayAuxBlob()
  })
  // Residual delivery: a ping written while no main window was listening (main window was closed/
  // reloading when the aux window saved) is relayed once at registration, then cleared.
  try { if (localStorage.getItem(SYNC_KEY)) relayAuxBlob() } catch (e) { /* empty */ }
}

/** Habit domain day reads are owned by the REACTIVE store.todo.todayTimestamp (refreshed by the
 *  60s day-rollover loop via store/todo.js setTodayTs). The former `todayKey()` read the wall
 *  clock through window.dayjs() with no reactive dependency, so streakOf's due-but-unchecked
 *  leniency kept answering with YESTERDAY's day key after midnight until an unrelated state
 *  change. Getters below derive the day key from localDayKey(rootState.todo.todayTimestamp) —
 *  one definition (shared/date-key.mjs), reactively refreshed. */

/** Reactive day owner, with a wall-clock fallback for direct getter calls without rootState (unit tests) */
function reactiveTodayTs (rootState) {
  return (rootState && rootState.todo && rootState.todo.todayTimestamp) || Date.now()
}

/** Whether a date is a check-in day for the habit (frequency filter) */
export function isDueOn (habit, dateKey) {
  const f = habit.frequency || { type: 'daily' }
  if (f.type === 'daily') return true
  const d = new Date(dateKey + 'T12:00:00')
  const dow = d.getDay() // 0=Sun
  const mon0 = (dow + 6) % 7 // 0=Mon
  if (f.type === 'weekdays') return (f.weekdays || []).includes(mon0)
  if (f.type === 'interval') {
    const created = new Date(habit.createdAt || Date.now())
    created.setHours(12, 0, 0, 0)
    const diff = Math.round((d.getTime() - created.getTime()) / 86400000)
    return diff >= 0 && diff % (f.intervalN || 1) === 0
  }
  return true
}

export default {
  namespaced: true,
  state: () => { liveState = load(); return liveState }, // [W22 P1] live-state capture for the relay
  getters: {
    streakOf: (s, g, rootState) => id => {
      const h = s.habits.find(x => x.id === id)
      if (!h) return 0
      let streak = 0
      // Walk back day by day from the REACTIVE today (2026-10-03: the walk used to start at the
      // `new Date()` wall clock, so after midnight the lenient-today exclusion below was
      // evaluated against yesterday's day key until an unrelated state change).
      // Non-due days (frequency filter) are skipped without breaking the streak.
      // P2 root fix: the loop used to ignore isDueOn, so a Mon/Wed/Fri habit "broke" on an idle Sunday.
      // Today being due-but-unchecked doesn't break either (same lenient semantics as before).
      const d = new Date(reactiveTodayTs(rootState))
      const todayKey = localDayKey(d)
      const createdKey = h.createdAt ? localDayKey(h.createdAt) : null
      // G1 hard cap: `frequency:{type:'weekdays',weekdays:[]}` with a missing createdAt used to make both
      // loop-exit conditions unreachable (no due day ever breaks, no createdKey guard) → infinite loop,
      // frozen renderer. Two years of look-back is far beyond any meaningful streak.
      for (let guard = 0; guard < 730; guard++) {
        const k = localDayKey(d) // F-C7: shared/date-key.mjs — was the third hand-rolled copy of the same concatenation
        if (h.records[k]) { streak++ } else if (k !== todayKey && isDueOn(h, k)) break
        if (createdKey && k < createdKey) break // walked back before the habit's creation: nothing earlier can be due (loop guard)
        d.setDate(d.getDate() - 1)
      }
      return streak
    },
    last30: (s, g, rootState) => id => {
      const h = s.habits.find(x => x.id === id)
      const out = []
      const d = new Date(reactiveTodayTs(rootState)); d.setDate(d.getDate() - 29)
      for (let i = 0; i < 30; i++) {
        const k = localDayKey(d) // F-C7: shared/date-key.mjs
        out.push({ key: k, on: !!(h && h.records[k]) })
        d.setDate(d.getDate() + 1)
      }
      return out
    },
    /** Whether a habit is due on a date (frequency filter) */
    isDue: s => (id, dateKey) => {
      const h = s.habits.find(x => x.id === id)
      if (!h) return false
      return isDueOn(h, dateKey)
    }
  },
  mutations: {
    /** On startup, a newer main DB value overwrites local (last-write-wins by savedAt).
     *  Round-2 P1 F6 (2026-09-21): the restore-backup path passes {force:true} — a backup with an
     *  OLDER savedAt must still apply (the user explicitly chose to restore), and the restored
     *  blob must reach the durable DB meta row via persist(). Without force+persist the restore
     *  silently no-opped whenever local savedAt was newer and never reached DB/sync. */
    replaceAll (s, blob) {
      if (!blob || !Array.isArray(blob.habits)) return
      // [W8 fix] downgrade protection, same caliber as settings.js initFromDb: a blob stamped by a
      // FUTURE schema version must be refused outright (no state write, no LS rewrite, no mirror
      // write-back) — old code misreading new-shape data can silently corrupt it; leave it for the
      // upgraded version to consume.
      if ((blob.schemaV || 1) > SCHEMA_V) return
      const force = blob.force === true
      if (!force && (blob.savedAt || 0) < (s.savedAt || 0)) return
      normalizeHabitRecords(blob.habits) // DB archive is the restore path for old backups — same missing-records guard as readLs
      // [F3 fix] deletion is sticky across restores too: merge the blob's tombstones with the
      // local ones, then drop tombstoned ids from the incoming array (an old backup without the
      // `deleted` field cannot resurrect a habit deleted after it was taken).
      // [W10 2026-10-27 live-probe fix] the UNDO path (force restore) previously resurrected
      // NOTHING: delHabit's persist had just minted a tombstone for the id, the merge below kept
      // it, and applyHabitTombstones then filtered the just-restored habit back out — force:true
      // alone was not enough (caught by the e2e-journeys habit-undo trip, not by unit tests,
      // which never had a tombstone in state). A FORCE restore is the user saying "this state is
      // authoritative", so habits/moments present in the incoming blob outrank local tombstones:
      // prune those tombstones (sync follows — the pruned tombstone + present habit re-propagates
      // via the next persist, un-deleting on peers). Non-force restores keep full stickiness.
      const incomingHabitIds = new Set(blob.habits.map(h => h && h.id).filter(Boolean))
      const incomingMomentIds = new Set((blob.moments || []).map(m => m && m.id).filter(Boolean))
      const pruneRevived = list => (Array.isArray(list) ? list : []).filter(t => !(t && (incomingHabitIds.has(t.id) || incomingMomentIds.has(t.id))))
      if (force) {
        s.deleted = pruneRevived(s.deleted)
        s.deletedMoments = pruneRevived(s.deletedMoments)
      }
      // force 时 blob 自带的墓碑同样不得含复活 id（旧快照理论上不含，防御性对齐）
      s.deleted = mergeHabitTombstones(s.deleted, force ? pruneRevived(blob.deleted) : blob.deleted)
      // [W11 2026-10-26] non-force restores prune too: a restore blob with savedAt newer than the
      // delete and the id alive in its array proves the delete was undone upstream — its stale
      // local tombstone must not filter the alive row back out. Force keeps the unconditional
      // pruneRevived above (authoritative snapshot; savedAt may be OLDER than the delete).
      const inboundIds = new Set([...incomingHabitIds, ...incomingMomentIds])
      if (!force) {
        s.deleted = pruneSupersededTombstones(s.deleted, inboundIds, blob.savedAt)
      }
      s.habits = applyHabitTombstones(blob.habits, s.deleted)
      // [W7-R P2] sticky tombstone merge for moments too (same caliber as the `deleted` line
      // above): an old backup without `deletedMoments` cannot resurrect a moment deleted after
      // the backup was taken; the inbound array is filtered before it lands.
      s.deletedMoments = mergeMomentTombstones(s.deletedMoments, force ? pruneRevived(blob.deletedMoments) : blob.deletedMoments)
      if (!force) s.deletedMoments = pruneSupersededTombstones(s.deletedMoments, inboundIds, blob.savedAt) // [W11] after the merge, same re-infection ordering as the habits side
      s.moments = applyMomentTombstones(blob.moments || [], s.deletedMoments)
      s.savedAt = blob.savedAt || 0
      // 2026-10-09 P3: `force` is an INTERNAL control flag (restore-backup override), not blob
      // content — strip it from the persisted copy so it never reaches LS/DB or the sync fan-out
      // (same internal-field discipline as todo.js's deleting flag strip).
      const clean = Object.assign({}, blob); delete clean.force
      clean.deleted = s.deleted // tombstones survive the LS rewrite (see persist()'s blob shape)
      clean.deletedMoments = s.deletedMoments
      // [W87 F1] persist the TOMBSTONE-FILTERED arrays, not the raw restore blob's: load() seeds
      // from LS without re-filtering, so writing `blob.habits` back resurrected habits deleted
      // between the backup and this restore on the next boot
      clean.habits = s.habits
      clean.moments = s.moments
      try { localStorage.setItem(LS_KEY, JSON.stringify(clean)) } catch {}
      if (force) persist(s) // dual-write: durable DB meta row (single writer discipline kept — persist() IS the store's writer)
    },
    /** G1: an aux window's habits edit relayed through the main window — update the main window's Vuex
     *  state so its next persist doesn't resurrect stale data and clobber the aux edit (LS already holds
     *  the blob; no persist here to avoid an echo loop). Last-write-wins guard; D14-B15 (2026-10-01):
     *  TIES now reject (prior writer wins, `<=` not `<`), aligning this boundary with the
     *  settings.js initFromDb LWW doctrine (D13-B15: an equal stamp never lets a late-arriving copy
     *  re-write state that already recorded it). Note replaceAll deliberately KEEPS `<`: it is the
     *  DB-restore boundary where settings' doctrine resolves ties in the DB blob's favor — applying
     *  the DB blob on a tie IS the aligned behavior there, no change needed. */
    applyExternal (s, blob) {
      if (!blob || !Array.isArray(blob.habits)) return
      if (isStaleExternalRound(blob.savedAt, s.savedAt)) return
      normalizeHabitRecords(blob.habits)
      // D-wave (2026-10-14): the blob still wins as a whole (config LWW), but its records maps are
      // union-max merged with the local ones first — two devices checking in different days must
      // not lose either side just because the newer blob replaced the whole array.
      // [F3 fix] tombstones first (merged from the peer blob AND local), then filter the inbound
      // array — a peer blob that still carries a deleted habit can no longer resurrect it.
      s.deleted = mergeHabitTombstones(s.deleted, blob.deleted)
      // [W11 2026-10-26 P2] force-restore un-delete must survive peer fold rounds: the W10 prune
      // ran only inside the force path, and the tombstone merges above only ADD, so any peer
      // round whose `deleted` still carried a just-undone id re-infected the tombstone and
      // applyHabitTombstones below silently re-deleted the revived habit. After the merge, prune
      // tombstones whose id is present ALIVE in the inbound arrays and whose deletedAt predates
      // the inbound round's savedAt (the round postdating the delete proves the undo propagated
      // upstream). Ids absent from the inbound arrays keep full stickiness.
      const inboundIds = new Set([
        ...blob.habits.map(h => h && h.id).filter(v => v != null),
        ...(blob.moments || []).map(m => m && m.id).filter(v => v != null)
      ])
      s.deleted = pruneSupersededTombstones(s.deleted, inboundIds, blob.savedAt)
      // moment tombstone merge must happen BEFORE the prune (same re-infection vector as above)
      s.deletedMoments = mergeMomentTombstones(s.deletedMoments, blob.deletedMoments)
      s.deletedMoments = pruneSupersededTombstones(s.deletedMoments, inboundIds, blob.savedAt)
      s.habits = mergeHabitRecords(applyHabitTombstones(blob.habits, s.deleted), s.habits)
      // [W7-R P2] moments: merge the peer's deletion tombstones first, then filter the inbound
      // array BEFORE the union-merge — unionMoments keeps ids present on either side, so an
      // unfiltered deleted moment would be resurrected by the local copy every round. (Its
      // merge + prune moved above, next to the habits tombstone handling — same W11 ordering.)
      // F2 2026-10-19: same union-merge as records — a newer peer blob must not erase this
      // device's moments (countdowns/anniversaries) it never saw.
      s.moments = unionMoments(applyMomentTombstones(blob.moments, s.deletedMoments), s.moments)
      s.savedAt = Math.max(blob.savedAt || 0, s.savedAt || 0)
    },
    /** F2 (2026-09-20): LAN-sync habits fold channel — S1's main process emits
     *  'external-habits-changed' with { fields: { habits?, moments? }, savedAt }. Merge the peer
     *  fields into state WITHOUT persisting: the incoming savedAt is recorded as applied, so the
     *  next persist (triggered only by a real user edit) writes the merged state once and the
     *  applied echo is dropped by the monotonic savedAt guard — no feedback loop. Partial fields
     *  are allowed (a round that only touched moments must not need a habits array). */
    applyExternalPatch (s, payload) {
      if (!payload || typeof payload !== 'object') return
      const fields = (payload.fields && typeof payload.fields === 'object' && !Array.isArray(payload.fields))
        ? payload.fields
        : payload // tolerate the bare blob shape { habits, moments, savedAt }
      const savedAt = Number(payload.savedAt) || Number(fields.savedAt) || 0
      // [patch-savedat-guard fix] a missing/0 savedAt used to bypass the staleness guard and apply
      // unconditionally; siblings replaceAll/applyExternal treat missing savedAt as 0 and reject
      // against a saved local state. Same rule via the shared predicate (D15-B9): an unsaved or
      // tied patch is stale — drop it (ties previously slipped through `<`).
      if (isStaleExternalRound(savedAt, s.savedAt)) return // stale/tied peer round — already superseded
      let changed = false
      // D-wave (2026-10-14): same conservative records merge as applyExternal — the LAN fold
      // channel used to swap the whole habits array, silently dropping the other device's
      // concurrent check-in whenever the incoming savedAt was newer.
      // [F3 fix] the peer round may also carry deletion tombstones (fields.deleted, or top-level
      // on the bare-blob shape): merge them first, then filter the inbound array so a peer copy
      // still holding a deleted habit cannot resurrect it.
      const tombs = Array.isArray(fields.deleted) ? fields.deleted : (Array.isArray(payload.deleted) ? payload.deleted : null)
      if (tombs) { s.deleted = mergeHabitTombstones(s.deleted, tombs); changed = true }
      // [W7-R P2] moment tombstones ride the same two shapes as habit tombstones
      const momentTombs = Array.isArray(fields.deletedMoments) ? fields.deletedMoments : (Array.isArray(payload.deletedMoments) ? payload.deletedMoments : null)
      if (momentTombs) { s.deletedMoments = mergeMomentTombstones(s.deletedMoments, momentTombs); changed = true }
      // [W11 2026-10-26 P2] force-restore un-delete must survive peer fold rounds: the merges
      // above only ADD tombstones, so a peer round still carrying `deleted:[X]` for a habit that
      // was undone upstream re-infected the tombstone and applyHabitTombstones below silently
      // re-deleted the just-revived habit on every fold. Prune tombstones whose id arrives ALIVE
      // in this round's arrays with deletedAt predating the round's savedAt (the round postdates
      // the delete → the delete was undone upstream); ids absent from this round keep full
      // stickiness. Run before the inbound arrays are tombstone-filtered.
      const patchHabitIds = new Set((Array.isArray(fields.habits) ? fields.habits : []).map(h => h && h.id).filter(v => v != null))
      const patchMomentIds = new Set((Array.isArray(fields.moments) ? fields.moments : []).map(m => m && m.id).filter(v => v != null))
      const combinedPatchIds = new Set([...patchHabitIds, ...patchMomentIds])
      const prunedDeleted = pruneSupersededTombstones(s.deleted, combinedPatchIds, savedAt)
      const prunedMomentTombs = pruneSupersededTombstones(s.deletedMoments, combinedPatchIds, savedAt)
      if (prunedDeleted !== s.deleted) { s.deleted = prunedDeleted; changed = true }
      if (prunedMomentTombs !== s.deletedMoments) { s.deletedMoments = prunedMomentTombs; changed = true }
      if (Array.isArray(fields.habits)) {
        normalizeHabitRecords(fields.habits)
        s.habits = mergeHabitRecords(applyHabitTombstones(fields.habits, s.deleted), s.habits)
        changed = true
      }
      // F2 2026-10-19: union-merge, same caliber as applyExternal above — inbound moments are
      // tombstone-filtered first so a peer copy of a deleted moment cannot resurrect it.
      if (Array.isArray(fields.moments)) { s.moments = unionMoments(applyMomentTombstones(fields.moments, s.deletedMoments), s.moments); changed = true }
      if (!changed) return // nothing applicable: no state change, no savedAt bump
      s.savedAt = savedAt || s.savedAt
      // Deliberately NO persist() here — same no-echo contract as applyExternal above.
    },
    addHabit (s, { name, frequency }) {
      // Millisecond-precision Date.now() alone can collide (rapid double-add), breaking delete/check-in by id
      const now = Date.now()
      const id = now + '-' + Math.random().toString(36).slice(2, 7)
      s.habits.push({
        id,
        name,
        color: PALETTE[s.habits.length % PALETTE.length],
        createdAt: now,
        updatedAt: now,
        frequency: frequency || { type: 'daily' },
        records: {},
        uncheckedAt: {},
        recordsAt: {}
      })
      // [F3 fix] defensive: a deliberately re-added id (import/restore with a fixed id) clears its
      // tombstone — addHabit always mints a fresh id in practice, so this is a no-op normally
      s.deleted = (s.deleted || []).filter(t => t.id !== id)
      persist(s)
    },
    renameHabit (s, { id, name }) {
      const h = s.habits.find(x => x.id === id)
      if (h) { h.name = name; h.updatedAt = Date.now() }
      persist(s)
    },
    delHabit (s, id) {
      s.habits = s.habits.filter(x => x.id !== id)
      // [F3 fix] record a delete tombstone so any peer blob (or older backup) that still carries
      // this habit id can no longer resurrect it via applyExternal/applyExternalPatch/replaceAll.
      s.deleted = mergeHabitTombstones(s.deleted, [{ id, deletedAt: Date.now() }])
      persist(s)
    },
    toggleCheck (s, { id, day }) {
      const h = s.habits.find(x => x.id === id); if (!h) return
      const now = Date.now()
      if (h.records[day]) {
        delete h.records[day]
        // [W8 fix] un-check tombstone: the union-max inbound merge would otherwise resurrect this
        // day's check-in from a peer blob that still carries it — and the un-check itself (a pure
        // key delete) can never propagate to re-suppress it there. The per-day timestamp records
        // WHEN the un-check happened so the inbound filter (filterUncheckedDays) can arbitrate
        // against the peer's blob stamp, and a later re-check clears it (see below).
        if (!h.uncheckedAt || typeof h.uncheckedAt !== 'object') h.uncheckedAt = {}
        h.uncheckedAt[day] = now
      } else {
        h.records[day] = true
        // [W8 fix] check-in stamp: the per-day write time the tombstone arbitration compares
        // against (filterUncheckedDays); a re-check clears the tombstone — the day's un-check is
        // superseded by a newer check-in
        if (!h.recordsAt || typeof h.recordsAt !== 'object') h.recordsAt = {}
        h.recordsAt[day] = now
        if (h.uncheckedAt && typeof h.uncheckedAt === 'object') delete h.uncheckedAt[day]
      }
      h.updatedAt = now
      persist(s)
    },
    /** [A6 fix] set a specific day to an explicit value (not a toggle): the check-in Undo must
     *  restore the PRE-action snapshot, not re-toggle (a toggle double-fired by a stray second
     *  click or an interleaved action would corrupt the day's state). */
    setCheck (s, { id, day, on }) {
      const h = s.habits.find(x => x.id === id); if (!h) return
      const now = Date.now()
      // [W8 fix] tombstone/stamp parity with toggleCheck: un-check records the tombstone,
      // check stamps recordsAt and clears it
      if (on) {
        h.records[day] = true
        if (!h.recordsAt || typeof h.recordsAt !== 'object') h.recordsAt = {}
        h.recordsAt[day] = now
        if (h.uncheckedAt && typeof h.uncheckedAt === 'object') delete h.uncheckedAt[day]
      } else {
        delete h.records[day]
        if (!h.uncheckedAt || typeof h.uncheckedAt !== 'object') h.uncheckedAt = {}
        h.uncheckedAt[day] = now
      }
      h.updatedAt = now
      persist(s)
    },
    addMoment (s, { name, date, kind }) {
      const id = Date.now() + '-' + Math.random().toString(36).slice(2, 7)
      s.moments.push({ id, name, date, kind })
      // [W7-R P2] defensive parity with addHabit: a deliberately re-added identical id clears its tombstone
      s.deletedMoments = (s.deletedMoments || []).filter(t => t.id !== id)
      persist(s)
    },
    delMoment (s, id) {
      s.moments = s.moments.filter(x => x.id !== id)
      // [W7-R P2] record a deletion tombstone so peer blobs (and old backups) still carrying the
      // moment id cannot resurrect it through the union-merge inbound boundaries.
      s.deletedMoments = mergeMomentTombstones(s.deletedMoments, [{ id, deletedAt: Date.now() }])
      persist(s)
    },
    /** [W11 2026-10-26 P2] targeted un-delete for the delete-toast Undo: splice ONLY the deleted
     *  entry back and clear its tombstone. The W10 undo force-restored the WHOLE pre-delete blob
     *  via replaceAll, so any interleaved edit during the toast window (a check-in on another
     *  habit, an added moment, a rename) was rolled back AND written to LS/DB by the force
     *  persist — silent data loss. Here: the habit goes back at its snapshot shape (records
     *  deep-copied by the caller), everything else in state is untouched. Idempotent if the id
     *  already reappeared (peer sync/addHabit) — its live row wins, only the tombstone is
     *  cleared. Tombstone removal is id-matched on BOTH lists (ids never collide by construction). */
    reviveHabit (s, { habit } = {}) {
      if (!habit || habit.id == null) return
      // W38-F1: stamp maps deep-copied too (filterUncheckedDays reads recordsAt/uncheckedAt — missing maps read as stamp 0, so a tombstone would silently eat the revived check-ins).
      const entry = { ...habit, updatedAt: Date.now(), records: { ...(habit.records || {}) }, recordsAt: { ...(habit.recordsAt || {}) }, uncheckedAt: { ...(habit.uncheckedAt || {}) } }
      normalizeHabitRecords([entry])
      if (!s.habits.some(x => x && x.id === habit.id)) s.habits.push(entry)
      s.deleted = (s.deleted || []).filter(t => t.id !== habit.id)
      s.deletedMoments = (s.deletedMoments || []).filter(t => t.id !== habit.id)
      persist(s)
    },
    /** [W11 2026-10-26 P2] moments twin of reviveHabit — see the comment above for the why. */
    reviveMoment (s, { moment } = {}) {
      if (!moment || moment.id == null) return
      if (!s.moments.some(x => x && x.id === moment.id)) s.moments.push({ ...moment })
      s.deletedMoments = (s.deletedMoments || []).filter(t => t.id !== moment.id)
      s.deleted = (s.deleted || []).filter(t => t.id !== moment.id)
      persist(s)
    }
  },
  actions: {
    /** Restore from the main DB at startup: replaceAll already does last-write-wins by savedAt (the DB archive is the fallback when LS is cleared)
     *  B7 (daily 2026-09-24): a DB READ ERROR is not "no mirror" — restoreFromDb surfaces the
     *  DB_MIRROR_ERROR sentinel and this cycle warns and SKIPS both the restore and any later
     *  write-back, so a transient getMeta failure can no longer leave stale LS state that the
     *  next persist() would mirror over the newer durable DB copy (F-C4 parity, settings side). */
    async initFromDb ({ state, commit }) {
      try {
        if (!window.todoAPI?.dbCall) return
        // [D13 #12] unflushed-mirror parking: the previous session gave up mirroring this key —
        // the LS copy is newer than whatever the DB holds. Skip the restore (LS state is already
        // live) and re-mirror it via persist() (fresh savedAt + meta write) instead of letting
        // the stale DB blob drown it (DB-precedence assumes the mirror actually landed).
        const parked = consumeUnflushed(META_KEY)
        if (parked && parked.blob) { persist(state); return }
        let blob = await restoreFromDb(META_KEY)
        if (blob === DB_MIRROR_ERROR) {
          console.warn('[habits] initFromDb: DB mirror read failed this startup — skipping the restore (and the write-back) so the DB copy is preserved')
          return
        }
        let legacy = false
        if (!blob) {
          // One-time migration source: pre-rename installs persisted under the bare 'habitsState' key
          blob = await restoreFromDb(LEGACY_META_KEY)
          if (blob === DB_MIRROR_ERROR) {
            console.warn('[habits] initFromDb: legacy DB mirror read failed this startup — skipping the restore so the DB copy is preserved')
            return
          }
          legacy = !!blob
        }
        if (blob) {
          commit('replaceAll', blob)
          if (legacy) {
            // Copy the legacy blob to the db.-prefixed key so the sync bridge picks it up; the legacy
            // row is kept (read path no longer depends on it after this write succeeds)
            await commitCommand("meta", "put", [META_KEY, JSON.stringify(blob)])
          }
        }
      } catch { /* empty environment */ }
    }
  }
}
