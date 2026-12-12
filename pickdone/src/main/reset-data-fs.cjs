/**
 * Reset-data file destruction — extracted from index.js (F1 2026-10-17 size-ratchet trim; pure fs
 * over the userData path, testable in isolation).
 *
 * Root cause carried here (F1 2026-10-17): the deletion list used to miss the recovery-pending
 * sentinel and the critical-state disaster backup — after "reset data" the next boot's
 * cleanInitReplayDecision (sentinel + parseable critical-state-backup.json) replayed the JSON
 * restore and RESURRECTED the data the user had just destroyed. The list now covers both, and the
 * ACTIVE default-root copy (<userData>/backups/critical-state-backup.json — where the replay
 * actually reads it, backup-roots.cjs defaultBackupRootCandidates[0]; legacy roots resolve through
 * the same criticalBackupPath function) is swept best-effort after the in-userData loop.
 * W70 F2 (2026-11-20): that tail sweep resolved only the FIRST existing backup root, so a
 * surviving snapshot in a legacy/alternate root could resurrect pre-reset data via the
 * recovery chain — the sweep now enumerates EVERY default backup root (W50 F2 pattern) and
 * also takes the snapshot's att-manifest attachment sidecar with it.
 */
const fs = require('fs')
const path = require('path')
const fixUtil = require('./fix-util')

function deleteResetTargets (ud, ts, onFailure) {
  const failures = []
  const report = (name, err) => {
    failures.push(name + ': ' + (err && err.message || err))
    if (typeof onFailure === 'function') onFailure(name, err && err.message || err)
  }
  for (const f of ['todos.db', 'todos.db-wal', 'todos.db-shm', 'db.key', 'todos.db.plain-bak',
    'recovery-pending.json', 'critical-state-backup.json']) {
    const p = path.join(ud, f)
    try {
      fs.unlinkSync(p)
    } catch (err) {
      try {
        fs.renameSync(p, path.join(ud, fixUtil.pendingDeleteName(f, ts)))
      } catch (err2) { report(f, err2) }
    }
  }
  // W70 F2 (2026-11-20): the post-loop sweep used dbRecovery.criticalBackupPath(ud), which
  // resolves to the FIRST EXISTING candidate — a surviving copy in a legacy/alternate backup
  // root was left on disk and could resurrect pre-reset data through the recovery chain
  // (criticalBackupPath's reader falls back through every candidate). Follow the W50 F2 sibling
  // sweep (sweepEmptyCriticalBackups): enumerate ALL default backup roots and sweep the critical
  // snapshot PLUS its attachment sidecar manifest (att-manifest-critical-state-backup.json,
  // written by handlers/backup.js writeAttachmentSidecar) in every root, including the legacy
  // in-userData root for pre-fork layouts.
  const { defaultBackupRootCandidates } = require('./backup-roots.cjs')
  const critNames = ['critical-state-backup.json', 'att-manifest-critical-state-backup.json']
  const roots = new Set([...defaultBackupRootCandidates(ud).map(r => path.resolve(r)), path.resolve(ud)])
  for (const root of roots) {
    for (const f of critNames) {
      const p = path.join(root, f)
      if (!fs.existsSync(p)) continue
      try {
        fs.unlinkSync(p)
      } catch (err) {
        try { fs.renameSync(p, path.join(ud, fixUtil.pendingDeleteName(f, ts))) } catch (err2) { report(f, err2) }
      }
    }
  }
  return failures
}

module.exports = { deleteResetTargets, RESET_TARGET_FILES: ['todos.db', 'todos.db-wal', 'todos.db-shm', 'db.key', 'todos.db.plain-bak', 'recovery-pending.json', 'critical-state-backup.json'] }
