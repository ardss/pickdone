/**
 * db/bump-snow.cjs — the OPS.bumpSnow focus-ledger op (moved verbatim from db.js,
 * structure-size ratchet). Factory binds the prepared statements, the live handle and the
 * attribution/pruning seams so the delegate always hits the current handle.
 */
const LIMITS = require('../../../shared/limits.mjs') // focus-duration clamp constants (single source, audit item 4)

module.exports = function makeBumpSnow ({ getDb, stmts, selfSyncAuthor, pruneSnowDedupPastCap }) {
  return ({ taskId, minutes, dedupKey } = {}) => {
    const db = getDb()
    // W7-R (2026-10-23): a dedupKey prefixed undo: is the renderer succeed->false compensation
    // (the exact reverse of a prior credit). It takes a NEGATIVE-only clamp mirrored on the
    // credit-side FOCUS_MAX cap; an undo: key can never credit (positive clamps to 0). Every
    // other caller keeps the original positive-only clamp (the renderer, incl. the float window,
    // must not tamper with the focus ledger; a single focus session capped at 600 minutes).
    const undoRollback = typeof dedupKey === 'string' && dedupKey.startsWith('undo:')
    const m = undoRollback
      ? Math.max(-LIMITS.FOCUS_MAX_MINUTES, Math.min(0, Math.floor(Number(minutes) || 0)))
      : Math.max(0, Math.min(LIMITS.FOCUS_MAX_MINUTES, Math.floor(Number(minutes) || 0)))
    // P3 2026-10-09: m===0 is a zero-content no-op (the old path still touched updatedAt/status/oplog/sync) — short-circuit before any row touch.
    if (m === 0) return { ok: true, minutes: 0 }
    // P1 2026-09-20 idempotency contract: the renderer replays bumpSnow on an AMBIGUOUS failure
    // (timeout / IPC drop where the write may or may not have landed); without a dedup fence the
    // replay re-runs the blind `+=` and double-credits the ledger. Optional `dedupKey` installs a
    // once-guard under `snowDedup:<taskId>:<dedupKey>` — check + increment + stamp run in ONE
    // transaction, so the first call credits and stamps, any later call with the same key returns
    // { ok:true, minutes:0, deduped:true }. Keys are stamped with creation time; past
    // SNOW_DEDUP_CAP keys, entries older than SNOW_DEDUP_MAX_AGE_MS are pruned (replay protection
    // only needs recent keys). Callers that send no dedupKey keep the legacy non-idempotent behavior.
    if (dedupKey != null && dedupKey !== '') {
      const key = `snowDedup:${taskId}:${dedupKey}`
      const tr = db.transaction(() => {
        if (stmts.getMeta.get(key)) return { ok: true, minutes: 0, deduped: true }
        const r0 = stmts.bumpSnow.run({ taskId, minutes: m, now: Date.now(), author: selfSyncAuthor() })
        if (r0.changes === 0) {
          const row = stmts.getById.get(taskId)
          return { ok: false, reason: row ? 'deleted' : 'missing' }
        }
        stmts.setMeta.run(key, String(Date.now()))
        return { ok: true, minutes: m }
      })
      const out = tr()
      // W96 F2 (finding 4c): the ok:false asymmetry above is INTENTIONAL — when the bump misses
      // (changes=0, reason 'deleted'/'missing') the dedup fence is NOT installed, so a retry with
      // the same dedupKey can still succeed once the row is restored/recreated. Conversely the
      // deduped:true replay short-circuits before any write. Both are no-ops for the ledger, so
      // (finding 3) the per-bump dedup-key prune is skipped on them: it only makes sense after a
      // bump that actually wrote a fence row. Prune outside the bump transaction (best-effort,
      // never fails the bump); lives in db-meta-gc.cjs with the other snowDedup key-family helpers.
      try { if (out.ok && !out.deduped) pruneSnowDedupPastCap() } catch { /* best-effort */ }
      return out
    }
    const r = stmts.bumpSnow.run({ taskId, minutes: m, now: Date.now(), author: selfSyncAuthor() })
    // Structured result: changes=0 used to collapse "missing" and "soft-deleted" into a bare false, so callers silently dropped focus credit; name the reason
    if (r.changes === 0) {
      const row = stmts.getById.get(taskId)
      return { ok: false, reason: row ? 'deleted' : 'missing' }
    }
    return { ok: true, minutes: m }
  }
}
