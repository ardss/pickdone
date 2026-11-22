/**
 * db/ domain directory facade (Lane 3 consolidation, 2026-11-22).
 *
 * The DB layer is organized as high-cohesion domain modules under src/main/db/:
 *   rows.js (row mapping + content normalization) · schema.js stays flat (gate-pinned) ·
 *   migrations.js · oplog.js · revisions.cjs / revisions-ops.js · tomato-ops.js ·
 *   categories stay flat (db-category-ops.js, gate-pinned) · bulk-ops.js · plans.js ·
 *   filters.js (flat, wired by db.js) · episodes.cjs · stats-ops.js · key-read.js ·
 *   enc-copy.js / enc-migrate.cjs · meta-gc.cjs · recovery-attachments.cjs ·
 *   sync-schema.js / sync-ops.js / write-ops.cjs stay flat (frozen-gate fragment pins).
 *
 * The engine itself (connection, init, call dispatch, OPS table) remains
 * src/main/db.js — frozen gates (check-schema-manifests / check-ipc-op-coverage /
 * check-command-bus) read its content at that exact path, so it cannot be a shim.
 * This index.js is the convenient single import point for the domain modules.
 */
module.exports = {
  /** The db engine facade (same object as require('../db')). */
  engine: require('../db'),
  rows: require('./rows'),
  migrations: require('./migrations'),
  oplog: require('./oplog'),
  revisions: require('./revisions.cjs'),
  revisionsOps: require('./revisions-ops'),
  tomatoOps: require('./tomato-ops'),
  bulkOps: require('./bulk-ops'),
  plans: require('./plans'),
  episodes: require('./episodes.cjs'),
  statsOps: require('./stats-ops'),
  keyRead: require('./key-read'),
  encCopy: require('./enc-copy'),
  encMigrate: require('./enc-migrate.cjs'),
  metaGc: require('./meta-gc.cjs'),
  recoveryAttachments: require('./recovery-attachments.cjs')
}
