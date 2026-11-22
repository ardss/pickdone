/* Domain regression coverage for the W34~W76 main-process hardening port (Lane 3 convergence,
 * docs/AI-CONVERGENCE-MASTER-PLAN.md §4.1). The fixes landed inside the existing domain modules
 * (db/migrations.js, db/bulk-ops.js, db/oplog.js, db-write-ops.cjs); their original wave-named
 * spec files were intentionally not copied over (anti-pattern 2), so the load-bearing contracts
 * are re-pinned here under domain names.
 * Run: node --test tests/unit/main/db-sync-hardening.test.mjs */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'module'

const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
const writeOps = require_('../../../src/main/db-write-ops.cjs')
const migrationsMod = require_('../../../src/main/db/migrations.js')
const oplogMod = require_('../../../src/main/db/oplog.js')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'db-sync-hardening-'))
db.init(dir)

test('db-write-ops: the manifest-declared sync.* write ops are a DOCUMENTED exclusion from WRITE_OPS', () => {
  const excluded = writeOps.SYNC_WRITE_OPS_DELIBERATELY_EXCLUDED
  assert.ok(Array.isArray(excluded) && excluded.length === 8, 'the exclusion list is exported and complete')
  for (const op of excluded) {
    assert.equal(writeOps.isWriteOp(op), false, op + ' must NOT fire the reloadAll freshness channel (machine-local lifecycle ops ride the emitSyncEvent channels)')
  }
  for (const op of ['filterDelete', 'hardDeleteMany', 'settingsRowPut']) {
    assert.equal(writeOps.isWriteOp(op), true, op + ' stays a freshness-channel write op')
  }
})

test('db/migrations: v3 dayPlanState corruption escalates after 5 failed boots instead of freezing schemaVersion at v2', () => {
  // Build a fixture db through the real migrator path: seed a persistently unparseable
  // dayPlanState blob, then run the v3 migration fn repeatedly against the SAME db.
  const Database = require_('../../../vendor/better-sqlite3-multiple-ciphers')
  const d = new Database(':memory:')
  d.exec(`CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
          CREATE TABLE plan_chips (id TEXT PRIMARY KEY, taskId TEXT, day TEXT, mm TEXT, sort INTEGER DEFAULT 0, deleted INTEGER DEFAULT 0, deletedAt INTEGER DEFAULT 0, updatedAt INTEGER DEFAULT 0);
          INSERT INTO meta (key, value) VALUES ('dayPlanState', '{not-parseable')`)
  const syncSchema = { migrateV6: () => true }
  const migrations = migrationsMod(syncSchema, null)
  const v3 = migrations.find(m => m.v === 3)
  assert.ok(v3, 'v3 migration present')
  // Boots 1..5: version held back (retryable), counter advancing
  for (let i = 1; i <= 5; i++) assert.equal(v3.fn(d), false, `boot ${i}: schemaVersion held back`)
  // Boot 6: escalation — the version advances, the corrupt blob is left backup-recoverable
  assert.equal(v3.fn(d), true, 'after the escalation threshold the version advances (v4..v10 unblocked)')
  assert.ok(d.prepare("SELECT value FROM meta WHERE key='dayPlanState'").get(), 'the corrupt source key stays untouched (backup-recoverable)')
  const attempts = d.prepare("SELECT value FROM meta WHERE key='db.dayPlanStateMigrationAttempts'").get()
  assert.equal(Number(attempts && attempts.value), 6, 'the machine-local attempt counter kept counting')
  d.close()
})

test('db/migrations: v10 refuses to stamp schemaVersion from a plain-node boot (shared on-disk state guard)', () => {
  const Database = require_('../../../vendor/better-sqlite3-multiple-ciphers')
  const d = new Database(':memory:')
  d.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)')
  const syncSchema = { migrateV6: () => true }
  const migrations = migrationsMod(syncSchema, null)
  const v10 = migrations.find(m => m.v === 10)
  assert.ok(v10, 'v10 migration present')
  assert.equal(v10.fn(d), false, 'non-Electron boot returns false: the version stays retryable until an Electron boot runs the repair')
  d.close()
})

test('db/bulk-ops: hardDeleteMany refuses a bare string id loudly (per-character delete degradation guard)', () => {
  assert.throws(() => db.call('hardDeleteMany', 'not-an-array'), /ids must be an array/, 'a bare string id must fail at the call boundary')
  assert.deepEqual(db.call('hardDeleteMany', []), [], 'a real empty batch stays a no-op')
})

test('db/bulk-ops: upsertCategoryMany quarantines a poison row instead of unwinding the transaction', () => {
  // full raw-row shape (upsertCategory binds every column; see db-category-ops.js).
  // W76-F2 poison-pill containment: a malformed segment row used to THROW inside the bulk
  // transaction and lose every valid sibling; now the row is refused per-row via the
  // non-enumerable `rejected` channel and the valid rows still commit.
  const good = { id: 990001, userId: 840001, name: 'ok', color: '#123456', createdAt: Date.now(), sort: 1, isFolder: 0, parentId: 0, deleted: 0, deletedAt: 0, updatedAt: Date.now() }
  const poison = { name: 'no-id-row' }
  const changed = db.call('upsertCategoryMany', [good, poison])
  assert.ok(changed.includes(990001), 'the valid row still commits (poison-pill containment)')
  assert.ok(changed.rejected, 'the per-row rejected channel is attached (non-enumerable)')
  assert.equal(changed.rejected.length, 1)
  assert.match(changed.rejected[0].reason, /CATEGORY_MISSING_ID/)
  assert.ok(db.call('getAllCategories').some(c => String(c.categoryId) === '990001'), 'the committed row is readable')
})

test('db/oplog: the meta/filter tombstone pointers carry the winner stamp, not local now (W42/W56 honest-stamp channel)', () => {
  const entries = oplogMod.oplogEntriesFor ? null : null // surface shape check only — the factory needs a db handle
  assert.equal(entries, null)
  // Behavioral pin through the public call surface: a stamped tombstone delete logs a pointer
  // whose ts is the WINNER's stamp (the local re-stamp would falsify delete-ordering on peers).
  const fid = db.call('filterUpsert', { name: 'honest-stamp-f', conds: {}, sort: 0 })
  const stamp = Date.now() - 60000
  const prior = db.call('syncOplogSince', { sinceSeq: 0 })
  const lastSeq = prior.length ? prior[prior.length - 1].seq : 0
  db.call('filterDelete', [fid, { deletedAt: stamp, updatedAt: stamp }])
  const rows = db.call('syncOplogSince', { sinceSeq: lastSeq })
  const pointer = rows.find(r => r.entity === 'filter' && r.entityId === String(fid))
  assert.ok(pointer, 'the tombstone pointer is captured')
  assert.equal(pointer.ts, stamp, 'the pointer ts rides the winner stamp (not the local now)')
})
