/**
 * [db facade] src/main/db/index.js — the single import point for the db/ domain modules
 * (Lane 3 consolidation). It has no logic of its own beyond wiring, so the contract to pin
 * is exact: every documented key is exported, each one IS the module it claims to be
 * (identity with a direct require, so a renamed/moved domain file cannot silently diverge),
 * and the engine entry is the same object src/main/db.js exports.
 *
 * Requiring the facade pulls the db engine, which only opens a connection when initDb is
 * called — at module load it just wires factory closures, so this stays a unit test (no
 * SQLite driver is loaded, nothing touches disk).
 *
 * Run: node --test tests/unit/main/db-domain-facade.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const require_ = createRequire(import.meta.url)

const facade = require_(path.join(ROOT, 'src/main/db/index.js'))

test('the facade exports exactly the documented domain entries (no more, no fewer)', () => {
  assert.deepEqual(
    Object.keys(facade).sort(),
    [
      'bulkOps', 'encCopy', 'encMigrate', 'engine', 'episodes', 'keyRead', 'metaGc',
      'migrations', 'oplog', 'plans', 'recoveryAttachments', 'revisions', 'revisionsOps',
      'rows', 'statsOps', 'tomatoOps'
    ].sort()
  )
})

test('every domain entry is the module it claims to be (identity, not a re-export copy)', () => {
  assert.equal(facade.engine, require_(path.join(ROOT, 'src/main/db.js')), 'engine is the db.js facade object itself')
  assert.equal(facade.rows, require_(path.join(ROOT, 'src/main/db/rows.js')))
  assert.equal(facade.migrations, require_(path.join(ROOT, 'src/main/db/migrations.js')))
  assert.equal(facade.oplog, require_(path.join(ROOT, 'src/main/db/oplog.js')))
  assert.equal(facade.revisions, require_(path.join(ROOT, 'src/main/db/revisions.cjs')))
  assert.equal(facade.revisionsOps, require_(path.join(ROOT, 'src/main/db/revisions-ops.js')))
  assert.equal(facade.tomatoOps, require_(path.join(ROOT, 'src/main/db/tomato-ops.js')))
  assert.equal(facade.bulkOps, require_(path.join(ROOT, 'src/main/db/bulk-ops.js')))
  assert.equal(facade.plans, require_(path.join(ROOT, 'src/main/db/plans.js')))
  assert.equal(facade.episodes, require_(path.join(ROOT, 'src/main/db/episodes.cjs')))
  assert.equal(facade.statsOps, require_(path.join(ROOT, 'src/main/db/stats-ops.js')))
  assert.equal(facade.keyRead, require_(path.join(ROOT, 'src/main/db/key-read.js')))
  assert.equal(facade.encCopy, require_(path.join(ROOT, 'src/main/db/enc-copy.js')))
  assert.equal(facade.encMigrate, require_(path.join(ROOT, 'src/main/db/enc-migrate.cjs')))
  assert.equal(facade.metaGc, require_(path.join(ROOT, 'src/main/db/meta-gc.cjs')))
  assert.equal(facade.recoveryAttachments, require_(path.join(ROOT, 'src/main/db/recovery-attachments.cjs')))
})

test('shape pins: factory-backed domains are functions, data domains are plain export objects', () => {
  // factory modules: db.js wires these with { getDb, log, ... } closures
  assert.equal(typeof facade.migrations, 'function')
  assert.equal(typeof facade.oplog, 'function')
  assert.equal(typeof facade.revisions, 'function')
  assert.equal(typeof facade.revisionsOps, 'function')
  assert.equal(typeof facade.bulkOps, 'function')
  assert.equal(typeof facade.encCopy, 'function')
  assert.equal(typeof facade.metaGc, 'function')
  assert.equal(typeof facade.recoveryAttachments, 'function')
  // plain export objects of db-bound helpers
  assert.equal(typeof facade.tomatoOps, 'object')
  assert.equal(typeof facade.plans, 'object')
  assert.equal(typeof facade.episodes, 'object')
  assert.equal(typeof facade.statsOps, 'object')
})

test('the facade is usable for real work: pure helpers on the domain modules behave', () => {
  // rows: content normalization is the first hop of every row write
  assert.equal(facade.rows.normalizeContent('a\t\tb'), 'ab', 'control/tab characters are stripped')
  assert.equal(facade.rows.normalizeContent('multi   space'), 'multi space', 'whitespace runs collapse')
  assert.equal(facade.rows.normalizeContent(123), 123, 'non-string values pass through untouched')
  assert.equal(facade.rows.KEYWORD_SCAN_CEILING > 0, true, 'the keyword scan ceiling is a positive bound')
  // key-read: the transient-unreadable marker is the coded retry contract
  assert.equal(facade.keyRead.DB_KEY_TRANSIENT_UNREADABLE, 'DB_KEY_TRANSIENT_UNREADABLE')
  assert.equal(typeof facade.keyRead.readDbKeyWithRetry, 'function')
  // episodes: role/actor vocabularies are closed sets
  assert.equal(facade.episodes.isKnownRole('human'), true)
  assert.equal(facade.episodes.isKnownRole('editor'), false)
  assert.equal(facade.episodes.isKnownActorType('agent'), true)
  assert.equal(facade.episodes.isKnownActorType('ghost'), false)
  // stats: day bounds are [start-of-from-day, end-of-to-day] in the LOCAL zone — assert the
  // shape timezone-independently (the span is between one and two days)
  const [f, t] = facade.statsOps._dayBounds({ from: '20260102', to: '20260103' })
  assert.ok(f < t, 'the from bound precedes the to bound')
  assert.ok(t - f > 24 * 3600 * 1000 && t - f < 48 * 3600 * 1000, 'the span is the two-day window, local-midnight bounded')
})
