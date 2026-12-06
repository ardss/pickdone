/**
 * db/plain-bak.cjs — todos.db.plain-bak retention (W72-F2, moved verbatim from db.js,
 * structure-size ratchet). Binds the module-owned live handle + logger via a factory so the
 * delegates always hit the current db (close/re-init safe).
 */
const path = require('path')
const fs = require('fs')

module.exports = function makePlainBak ({ getDb, log }) {
  // ===== W72-F2 (2026-11-21): todos.db.plain-bak retention =====
  // migratePlainToEncrypted keeps the plaintext pre-migration snapshot as todos.db.plain-bak
  // forever. For folders that sync userData (LAN/relay/cloud drives), that file nullifies the
  // at-rest encryption for the WHOLE library: the plaintext copy travels with the encrypted one.
  // Retention policy (deliberate, documented here):
  //   - The plaintext snapshot is a disaster-recovery asset ONLY until one fully-successful
  //     encrypted boot has proven the encrypted library readable. That boot stamps a durable
  //     marker in the (now-encrypted) meta table: 'enc.plainBakMigratedAt'.
  //   - A GRACE WINDOW of 30 days is measured from that stamp, so a user who boots once after
  //     migration and then stays away for months still finds the snapshot if they come back to
  //     a broken encrypted library. Config-driven escape hatch: PICKDONE_PLAINBAK_GRACE_MS env
  //     (>= 0), test seam __setPlainBakGraceForTests.
  //   - Purge NEVER runs on a boot where init did not reach the very end of initInner: a failed
  //     open / decrypt probe / schema run means the previous boot's recovery chain is still
  //     relevant, so the snapshot must survive (and the stamp must not have been written yet —
  //     it is only written by this same end-of-init call).
  //   - A poisoned (non-numeric) marker keeps the snapshot: fail-safe over fail-destruktiv.
  //   - Per-file purge failures (EPERM/AV hold) are best-effort; the marker stays so the sweep
  //     retries on the next successful boot.
  const PLAINBAK_MARKER_KEY = 'enc.plainBakMigratedAt'
  const PLAINBAK_DEFAULT_GRACE_MS = 30 * 24 * 60 * 60 * 1000
  let plainBakGraceMsOverride = null
  /** Test-only grace override (W72-F2): never set in production. */
  function __setPlainBakGraceForTests (ms) {
    const n = Number(ms)
    plainBakGraceMsOverride = Number.isFinite(n) && n >= 0 ? n : null
  }
  function plainBakGraceMs () {
    if (plainBakGraceMsOverride != null) return plainBakGraceMsOverride
    const env = Number(process.env.PICKDONE_PLAINBAK_GRACE_MS)
    if (Number.isFinite(env) && env >= 0) return env
    return PLAINBAK_DEFAULT_GRACE_MS
  }
  /** Called ONCE at the end of a fully successful initInner (encrypted library open, probe,
   *  pragmas and schema all healthy). No-op when no snapshot exists (fresh installs never make one). */
  function maybeRetirePlainBak (file, now = Date.now()) {
    const db = getDb()
    const bak = file + '.plain-bak'
    try {
      if (!fs.existsSync(bak)) return
      let raw = null
      try { raw = db.prepare('SELECT value FROM meta WHERE key = ?').get(PLAINBAK_MARKER_KEY) } catch { return }
      if (!raw || !raw.value) {
        // First fully-successful encrypted boot after the migration: arm the grace clock here,
        // NOT inside migratePlainToEncrypted — if THIS boot later fails recovery, the snapshot
        // must survive and no stamp must exist.
        db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(PLAINBAK_MARKER_KEY, String(now))
        log.info('[TodoDB] plain-bak retention armed: plaintext pre-migration snapshot kept for the grace window (' + Math.round(plainBakGraceMs() / 86400000) + 'd) before purge')
        return
      }
      const stampedAt = Number(raw.value)
      if (!Number.isFinite(stampedAt)) { log.warn('[TodoDB] plain-bak retention marker poisoned — snapshot kept (fail-safe)'); return }
      if (now - stampedAt < plainBakGraceMs()) return
      for (const f of [bak, bak + '-wal', bak + '-shm']) {
        try { fs.rmSync(f, { force: true }) } catch (e) { log.warn('[TodoDB] plain-bak purge failed for ' + path.basename(f) + ' (retried next successful boot):', e && (e.message || e)) }
      }
      log.info('[TodoDB] plain-bak grace expired — plaintext pre-migration snapshot purged (at-rest encryption now covers the whole folder)')
    } catch (e) { log.warn('[TodoDB] plain-bak retirement check failed (snapshot kept):', e && (e.message || e)) }
  }
  return { maybeRetirePlainBak, plainBakGraceMs, __setPlainBakGraceForTests }
}
