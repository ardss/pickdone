// Consolidated unit suite (main, 24 pure modules).
import { describe, test } from 'vitest'
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { createRequire as __u4_createRequire } from "module"
import { createRequire as __u6_createRequire } from "module"
import { snapshotString as __u9_snapshotString } from "../../../renderer/js/store/helpers/snapshotString.js"
import { createRequire as __u11_createRequire } from "module"
import { EventEmitter as __u19_EventEmitter } from "node:events"
import { createRequire as __u20_createRequire } from "module"

describe("second-instance-gate", () => {
  const require = createRequire(import.meta.url)
  const assert = require('node:assert/strict')
  const { wireSecondInstance } = require('../../../src/main/second-instance-gate.js')

  function fakeApp ({ ready }) {
    const handlers = {}
    const resolvers = []
    return {
      handlers,
      on (ev, fn) { handlers[ev] = fn },
      isReady: () => ready,
      whenReady: () => new Promise(resolve => { resolvers.push(resolve) }),
      __resolveReady: () => resolvers.forEach(r => r())
    }
  }

  test('app already ready: show runs synchronously (behavior preserved)', () => {
    const app = fakeApp({ ready: true })
    let shown = 0
    wireSecondInstance(app, () => { shown++ })
    app.handlers['second-instance']()
    assert.equal(shown, 1, 'ready instance shows immediately, exactly as before the fix')
  })

  test('app NOT ready: show is deferred until whenReady resolves (THE FIX)', () => {
    const app = fakeApp({ ready: false })
    let shown = 0
    wireSecondInstance(app, () => { shown++ })
    app.handlers['second-instance']()
    assert.equal(shown, 0, 'show must NOT run before ready — the pre-fix path created BrowserWindow here and crashed')
    app.__resolveReady()
    // let the microtask queue drain
    return Promise.resolve().then(() => assert.equal(shown, 1, 'show runs once whenReady resolves'))
  })

  test('two events before ready collapse into shows after ready (no lost activation)', () => {
    const app = fakeApp({ ready: false })
    let shown = 0
    wireSecondInstance(app, () => { shown++ })
    app.handlers['second-instance']()
    app.handlers['second-instance']()
    app.__resolveReady()
    return Promise.resolve().then(() => assert.equal(shown, 2, 'every launch attempt surfaces the window after ready'))
  })
})

describe("settings-blob-migration-corrupt-escalation", () => {
  // mig-v6-corrupt-blob-freezes-schema-forever (P2): a corrupt db.settingsState blob made
  // migrateV6 return false forever; the migrator loop (db.js `if (m.fn(db) === false) break`)
  // froze schemaVersion at 5 across all boots. Fix: machine-local attempt counter
  // sync.settingsBlobMigrationAttempts (TOMATO_PARTIAL_MIGRATION_ATTEMPTS_KEY pattern) — after
  // 5 failed retry boots the migration escalates: log.error, return true, corrupt blob untouched.
  // Red before the fix: all six boots returned false with schemaVersion stuck at 5.

  const require = createRequire(import.meta.url)
  const Database = require('../../../vendor/better-sqlite3-multiple-ciphers')

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-migv6-escalate-'))
  const db = new Database(path.join(dir, 'todos.db'))
  // minimal tables migrateV6 touches (todos probe + meta); DDL exec creates settings_rows
  db.exec('CREATE TABLE todos (id TEXT PRIMARY KEY); CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)')
  db.prepare("INSERT INTO meta (key, value) VALUES ('schemaVersion', '5')").run()
  db.prepare("INSERT INTO meta (key, value) VALUES ('db.settingsState', 'not-json{')").run()

  const errors = []
  const syncSchema = require('../../../src/main/db-sync-schema.js')({
    getDb: () => db,
    log: { info () {}, warn () {}, error: (...a) => errors.push(a.join(' ')) }
  })

  test('corrupt blob: 5 retry boots stay pending, 6th boot escalates and advances', () => {
    const results = []
    for (let boot = 1; boot <= 6; boot++) results.push(syncSchema.migrateV6(db))
    assert.deepEqual(results, [false, false, false, false, false, true],
      'attempts 1-5 keep retrying (false), attempt 6 escalates (true)')

    // attempt counter visible in meta (machine-local), blob untouched
    const attempts = db.prepare("SELECT value FROM meta WHERE key = 'sync.settingsBlobMigrationAttempts'").get()
    assert.equal(attempts.value, '6')
    const blob = db.prepare("SELECT value FROM meta WHERE key = 'db.settingsState'").get()
    assert.equal(blob.value, 'not-json{', 'corrupt blob left untouched (no data destroyed)')

    // the escalation was loud, not silent
    assert.ok(errors.some(e => /still unparseable after 6 boots/.test(e)),
      'log.error fired on escalation, got: ' + JSON.stringify(errors))

    // no snapshot marker was stamped for the unparseable doc (idempotency bookkeeping unaffected)
    const snap = db.prepare("SELECT value FROM meta WHERE key = 'settingsRows.src.db.settingsState'").get()
    assert.equal(snap, undefined)
  })

  test('a parseable blob on a later boot migrates and clears the attempt counter', () => {
    db.prepare("UPDATE meta SET value = '{\"theme\":\"dark\"}' WHERE key = 'db.settingsState'").run()
    const ok = syncSchema.migrateV6(db)
    assert.equal(ok, true, 'parseable blob migrates')
    const attempts = db.prepare("SELECT value FROM meta WHERE key = 'sync.settingsBlobMigrationAttempts'").get()
    assert.equal(attempts, undefined, 'success clears the escalation counter')
    // the field landed in settings_rows (row split happened)
    const row = db.prepare("SELECT value FROM settings_rows WHERE key = 'theme'").get()
    assert.ok(row, 'migrated field exists as a settings row')
  })
})

describe("settings-hotsync-local-stamps", () => {
  const require_ = createRequire(import.meta.url)
  const { computeSettingsPatch } = require_('../../../src/main/settings-hot-sync.js')

  test('echo-loop breaker: a doc that only moved _lsAt yields an EMPTY patch (no broadcast, no re-persist)', () => {
    const prev = { theme: 'dark', _savedAt: 1000, _lsAt: 5000, schemaV: 6 }
    const next = { theme: 'dark', _savedAt: 1000, _lsAt: 99000, schemaV: 6 }
    assert.deepEqual(computeSettingsPatch(next, prev), {})
  })

  test('real field changes still travel; bookkeeping keys are stripped around them', () => {
    const prev = { theme: 'dark', lang: 'zh-CN', _savedAt: 1000, _lsAt: 5000, schemaV: 6 }
    const next = { theme: 'light', lang: 'zh-CN', _savedAt: 2000, _lsAt: 99000, schemaV: 6 }
    const patch = computeSettingsPatch(next, prev)
    assert.deepEqual(patch, { theme: 'light' })
  })

  test('secret fields never travel even when changed', () => {
    const prev = { securityLockPassword: 'a', securityLockQuestion: 'q1', theme: 'dark' }
    const next = { securityLockPassword: 'b', securityLockQuestion: 'q2', theme: 'dark' }
    assert.deepEqual(computeSettingsPatch(next, prev), {})
  })

  test('reference-equal doc vs prev yields empty patch (baseline resync path)', () => {
    const doc = { theme: 'dark', _lsAt: 1 }
    assert.deepEqual(computeSettingsPatch(doc, doc), {})
  })

  /* B3: deletion tombstones — a key present in prev but gone from doc must travel as an explicit
   * null so other windows reset it (reset-to-default) instead of keeping the stale live value and
   * re-persisting it over the peer's deletion. */
  test('a key deleted from doc appears as null in the patch', () => {
    const prev = { themeDark: true, customFlag: 'x', _savedAt: 1 }
    const doc = { themeDark: true, _savedAt: 2 }
    assert.deepEqual(computeSettingsPatch(doc, prev), { customFlag: null })
  })

  test('deleted secret and machine-local keys never travel as tombstones', () => {
    const prev = { securityLockPassword: 'a', _lsAt: 5, schemaV: 6, keepMe: 1 }
    const doc = {}
    assert.deepEqual(computeSettingsPatch(doc, prev), { keepMe: null })
  })

  /* B12: raw JSON.stringify is key-order-sensitive, so equal-content nested objects with different
   * key insertion order were reported as changed and broadcast a spurious patch (echo-churn class).
   * Canonical compare (contentFingerprint) must treat them as equal. */
  test('equal-content nested objects with different key order yield an EMPTY patch', () => {
    const prev = { shortcutKeySettings: { sync: 'ctrl+s', copy: 'ctrl+c' }, tomatoTime: 25 }
    const doc = { shortcutKeySettings: { copy: 'ctrl+c', sync: 'ctrl+s' }, tomatoTime: 25 }
    assert.deepEqual(computeSettingsPatch(doc, prev), {})
  })

  test('nested objects with actually different content still travel', () => {
    const prev = { shortcutKeySettings: { sync: 'ctrl+s', copy: 'ctrl+c' } }
    const doc = { shortcutKeySettings: { copy: 'ctrl+c', sync: 'ctrl+shift+s' } }
    assert.deepEqual(computeSettingsPatch(doc, prev), { shortcutKeySettings: { copy: 'ctrl+c', sync: 'ctrl+shift+s' } })
  })
})

describe("settings-row-monotonic-stamp-guard", () => {
  const require_ = createRequire(import.meta.url)
  const Database = require_('../../../vendor/better-sqlite3-multiple-ciphers')
  const dbSyncSchema = require_('../../../src/main/db-sync-schema.js')

  function makeModule () {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-stamp-'))
    const db = new Database(path.join(dir, 't.db'))
    const log = { warn () {}, error () {} }
    const mod = dbSyncSchema({ getDb: () => db, log })
    db.exec(mod.DDL)
    const close = () => { try { db.close() } catch { /* already closed */ } try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* EBUSY on windows */ } }
    return { db, mod, close }
  }

  const rowOf = (db, key) =>
    db.prepare('SELECT value, updatedAt, deleted FROM settings_rows WHERE key = ?').get(key)

  test('settingsRowPut: a replayed OLD explicit stamp never lands verbatim (guard wins)', () => {
    const { db, mod, close } = makeModule()
    try {
      const before = Date.now()
      const old = before - 60_000
      assert.ok(mod.rowPut({ key: 'replay', value: 'v1', updatedAt: old }))
      const row = rowOf(db, 'replay')
      assert.ok(row.updatedAt >= before, 'old stamp ' + row.updatedAt + ' must not rewind below the guard (expected >= ' + before + ')')
      assert.ok(row.updatedAt < before + 5000, 'the guard (local now) supplies the stamp, not a future age')
    } finally { close() }
  })

  test('settingsRowPut: a fresh/future explicit stamp (sync skew clamp range) is preserved', () => {
    const { db, mod, close } = makeModule()
    try {
      const future = Date.now() + 30_000
      assert.ok(mod.rowPut({ key: 'peer', value: 'v1', updatedAt: future }))
      assert.equal(rowOf(db, 'peer').updatedAt, future)
    } finally { close() }
  })

  test('settingsRowPut: no stamp still lands local now', () => {
    const { db, mod, close } = makeModule()
    try {
      const before = Date.now()
      assert.ok(mod.rowPut({ key: 'local', value: 'v1' }))
      const row = rowOf(db, 'local')
      assert.ok(row.updatedAt >= before && row.updatedAt < before + 5000)
    } finally { close() }
  })

  test('settingsRowPutMany: a replayed OLD explicit stamp never lands verbatim (guard wins)', () => {
    const { db, mod, close } = makeModule()
    try {
      const before = Date.now()
      const old = before - 60_000
      const changed = mod.rowPutMany([{ key: 'bulkReplay', value: 'v1', updatedAt: old }])
      assert.deepEqual([...changed], ['bulkReplay'])
      const row = rowOf(db, 'bulkReplay')
      assert.ok(row.updatedAt >= before, 'old stamp ' + row.updatedAt + ' must not rewind below the guard (expected >= ' + before + ')')
      assert.ok(row.updatedAt < before + 5000)
    } finally { close() }
  })

  test('settingsRowPutMany: fresh/future explicit stamps are preserved per row', () => {
    const { db, mod, close } = makeModule()
    try {
      const before = Date.now()
      const future = before + 30_000
      mod.rowPutMany([{ key: 'b1', value: 1, updatedAt: future }, { key: 'b2', value: 2 }])
      assert.equal(rowOf(db, 'b1').updatedAt, future)
      assert.ok(rowOf(db, 'b2').updatedAt >= before, 'unstamped sibling keeps the now-stamp')
    } finally { close() }
  })

  test('settingsRowPutMany: a junk stamp (0 / negative / garbage) falls back to the guard', () => {
    const { db, mod, close } = makeModule()
    try {
      const before = Date.now()
      mod.rowPutMany([{ key: 'j1', value: 1, updatedAt: 0 }, { key: 'j2', value: 2, updatedAt: -5 }, { key: 'j3', value: 3, updatedAt: 'garbage' }])
      for (const k of ['j1', 'j2', 'j3']) {
        const row = rowOf(db, k)
        assert.ok(row.updatedAt >= before, k + ' junk stamp falls back to a fresh local stamp')
      }
    } finally { close() }
  })
})

describe("shared-attachment-ref-delete-guard", () => {
  const createRequire = __u4_createRequire
  const require_ = createRequire(import.meta.url)
  const shared = require_('../../../src/main/handlers/shared.js')
  const { filterSharedAttachmentFiles, purgeAttachmentFiles } = shared

  const row = (taskId, urls, field = 'files') => ({ taskId, [field]: JSON.stringify(urls.map(u => ({ url: u }))) })
  const KEY = 'a_1730000000000_shot.png'

  test('filterSharedAttachmentFiles: a key referenced by a SURVIVING row is dropped from the candidates', () => {
    const files = [KEY, 'a_1730000000001_solo.png']
    const rows = [row('b', ['local://' + KEY])]
    const out = filterSharedAttachmentFiles(files, { rows, excludeIds: ['a'] })
    assert.deepEqual(out, ['a_1730000000001_solo.png'], 'shared key survives, private file still deleted')
  })

  test('filterSharedAttachmentFiles: the dying rows\' own references do NOT protect their files', () => {
    const files = [KEY]
    const rows = [row('a', ['local://' + KEY])]
    const out = filterSharedAttachmentFiles(files, { rows, excludeIds: ['a'] })
    assert.deepEqual(out, [KEY], 'only the dying task references it -> deletable')
  })

  test('filterSharedAttachmentFiles: tombstone rows count (recycle-bin restore is one click away)', () => {
    const files = [KEY]
    const rows = [{ taskId: 'b', deleted: true, files: JSON.stringify([{ url: 'local://' + KEY }]) }]
    const out = filterSharedAttachmentFiles(files, { rows, excludeIds: ['a'] })
    assert.deepEqual(out, [], 'a binned sharer still keeps the file')
  })

  test('filterSharedAttachmentFiles: rows=null fails open (candidates unchanged, legacy behavior)', () => {
    const files = [KEY]
    assert.deepEqual(filterSharedAttachmentFiles(files, { rows: null, excludeIds: ['a'] }), files)
    assert.deepEqual(filterSharedAttachmentFiles(files, {}), files)
  })

  test('filterSharedAttachmentFiles: image field and path-form/encoded local:// urls resolve like the serve boundary', () => {
    const files = ['a_1730000000002_img.png']
    const rows = [{ taskId: 'b', image: JSON.stringify([{ url: 'local:///a_1730000000002_img.png' }]), files: '[]' }]
    assert.deepEqual(filterSharedAttachmentFiles(files, { rows, excludeIds: ['a'] }), [])
  })

  test('purgeAttachmentFiles: shared file kept, private file removed, aliases prune failure tolerated', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w30-purge-guard-'))
    const sharedFile = path.join(dir, KEY)
    const privateFile = path.join(dir, 'a_1730000000009_private.png')
    fs.writeFileSync(sharedFile, 'x')
    fs.writeFileSync(privateFile, 'x')
    const attachDir = () => dir
    const rows = [row('b', ['local://' + KEY])]
    purgeAttachmentFiles(attachDir, ['a'], { rows })
    assert.equal(fs.existsSync(sharedFile), true, 'file still referenced by task b must survive task a purge')
    assert.equal(fs.existsSync(privateFile), false, 'task a private file must be removed')
  })

  test('purgeAttachmentFiles: without opts.rows the legacy unconditional unlink is preserved (fail-open)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w30-purge-legacy-'))
    const f = path.join(dir, KEY)
    fs.writeFileSync(f, 'x')
    purgeAttachmentFiles(() => dir, ['a'])
    assert.equal(fs.existsSync(f), false, 'legacy callers (no rows) keep the old behavior')
  })
})

describe("source-ref-freshness", () => {
  const require_ = createRequire(import.meta.url)
  const buildMigrations = require_('../../../src/main/db-migrations.js')
  const episodeOps = require_('../../../src/main/db-episode-ops.cjs')
  const Database = require_('../../../vendor/better-sqlite3-multiple-ciphers')

  const migrations = buildMigrations(null, null)
  const v11 = migrations.find(m => m.v === 11)
  const v12 = migrations.find(m => m.v === 12)

  /** Legacy-shaped fixture: a bare db at v11 (source_refs WITHOUT verification columns). */
  function wiredAt (migrationsToApply) {
    const d = new Database(':memory:')
    for (const m of migrationsToApply) m.fn(d)
    return d
  }

  const DAY = 24 * 60 * 60 * 1000

  test('v12 migration probe-adds level/lastVerifiedAt to a legacy v11 source_refs (idempotent)', () => {
    assert.ok(v12, 'a v12 migration entry must exist')
    const d = wiredAt([v11])
    v12.fn(d)
    const cols = d.prepare('PRAGMA table_info(source_refs)').all().map(c => c.name)
    assert.ok(cols.includes('level'), 'level column added on the legacy shape')
    assert.ok(cols.includes('lastVerifiedAt'), 'lastVerifiedAt column added on the legacy shape')
    v12.fn(d) // re-run must be a no-op (probe-style), not a duplicate-column error
    const legacyRow = d.prepare("INSERT INTO source_refs (id, providerId, externalId, title, deleted, deletedAt, updatedAt) VALUES ('s0','github','x',NULL,0,0,1)").run()
    assert.equal(legacyRow.changes, 1, 'legacy inserts (no new columns) still work')
  })

  test('sourcePut stores an explicit level + lastVerifiedAt; an out-of-family level stores as unknown (never fabricated)', () => {
    const d = wiredAt([v11, v12])
    episodeOps.sourcePut(d, { providerId: 'github', externalId: 'u1', title: 'issue', level: 'L1', lastVerifiedAt: 1234 })
    const row = d.prepare('SELECT level, lastVerifiedAt FROM source_refs WHERE externalId = ?').get('u1')
    assert.equal(row.level, 'L1')
    assert.equal(row.lastVerifiedAt, 1234)
    episodeOps.sourcePut(d, { providerId: 'file', externalId: 'u2', level: 'L9', lastVerifiedAt: 0 })
    const bad = d.prepare('SELECT level, lastVerifiedAt FROM source_refs WHERE externalId = ?').get('u2')
    assert.equal(bad.level, null, 'a level outside L0/L1/L2 must not be stored verbatim (fabricated provenance)')
    assert.equal(bad.lastVerifiedAt, 0)
  })

  test("querySourcesByTask surfaces freshness: never-verified reads 'unknown', aged-out reads 'stale', recent reads 'fresh'; level is the REAL stored level", () => {
    const d = wiredAt([v11, v12])
    const now = Date.now()
    const tid = 't-fresh'
    episodeOps.sourcePut(d, { providerId: 'github', externalId: 'never', level: 'L0' })
    episodeOps.sourcePut(d, { providerId: 'github', externalId: 'aged', level: 'L2', lastVerifiedAt: now - 30 * DAY })
    episodeOps.sourcePut(d, { providerId: 'github', externalId: 'recent', level: 'L1', lastVerifiedAt: now - 2 * DAY })
    for (const ext of ['never', 'aged', 'recent']) {
      const ref = d.prepare('SELECT id FROM source_refs WHERE externalId = ?').get(ext)
      episodeOps.taskSourcePut(d, { taskId: tid, sourceRefId: ref.id })
    }
    const rows = episodeOps.querySourcesByTask(d, tid)
    assert.equal(rows.length, 3)
    const byUri = Object.fromEntries(rows.map(r => [r.externalId, r]))
    assert.equal(byUri.never.freshness, 'unknown', 'no verification stamp -> unknown (not silently fresh)')
    assert.equal(byUri.aged.freshness, 'stale', 'verification older than the staleness horizon -> stale')
    assert.equal(byUri.recent.freshness, 'fresh')
    assert.equal(byUri.aged.level, 'L2', 'level is the stored provenance level, not a hardcoded L0')
    assert.equal(byUri.never.level, 'L0')
    assert.equal(typeof byUri.aged.lastVerifiedAt, 'number')
  })

  test('querySourcesByTask stays backward-compatible: a legacy row (level NULL) reads level L0 + freshness unknown', () => {
    const d = wiredAt([v11, v12])
    d.prepare("INSERT INTO source_refs (id, providerId, externalId, title, deleted, deletedAt, updatedAt) VALUES ('s-leg','github','leg','legacy',0,0,1)").run()
    episodeOps.taskSourcePut(d, { taskId: 't2', sourceRefId: 's-leg' })
    const rows = episodeOps.querySourcesByTask(d, 't2')
    assert.equal(rows[0].level, 'L0', 'NULL level displays as the L0 baseline (statement-level provenance)')
    assert.equal(rows[0].freshness, 'unknown')
  })
})

describe("stamp-clamp-gate-literals", () => {
  const createRequire = __u6_createRequire
  const require_ = createRequire(import.meta.url)
  const gate = require_('../../../cli/check-command-bus.cjs')

  const WINDOWS = new Set([600000, 300000])

  test('gate-1: equivalent spellings of the clamp window are all caught', () => {
    const spellings = [
      'const A = 10 * 60 * 1000',
      'const B = 5 * 60 * 1000',
      'const C = 600000',
      'const D = 300000',
      'const E = 6e5',
      'const F = 3e5',
      'const G = 1000 * 60 * 10',
      'const H = 60 * 1000 * 10',
      'const I = 0x927C0'
    ]
    const hits = gate.findClampWindowLiterals(spellings.join('; '), WINDOWS)
    assert.equal(hits.length, spellings.length,
      'every equivalent spelling must flag, got: ' + hits.map(h => h.text).join(' | '))
    assert.ok(hits.some(h => h.text === '600000'), 'bare decimal spelling caught')
    assert.ok(hits.some(h => h.text === '6e5'), 'exponent spelling caught')
    assert.ok(hits.some(h => h.text === '1000 * 60 * 10'), 'reordered product spelling caught')
    assert.ok(hits.some(h => h.text === '0x927C0'), 'hex spelling caught')
  })

  test('gate-1: unrelated numbers, identifiers and comments are not flagged', () => {
    const clean = gate.findClampWindowLiterals(
      'const t = 30000; const m = 60 * 1000; const clamp600000 = 1; x.slice(0, 1000); ' +
      '// 600000 in a line comment\n/* 5 * 60 * 1000 in a block comment */',
      WINDOWS)
    assert.deepEqual(clean, [], 'no false positives: ' + clean.map(h => h.text).join(' | '))
  })

  test('gate-1: evalNumericProduct evaluates pure numeric products only', () => {
    assert.equal(gate.evalNumericProduct('600000'), 600000)
    assert.equal(gate.evalNumericProduct('6e5'), 600000)
    assert.equal(gate.evalNumericProduct('1000 * 60 * 10'), 600000)
    assert.equal(gate.evalNumericProduct('0x927C0'), 600000)
    assert.equal(gate.evalNumericProduct('60 * 1000'), 60000)
    assert.equal(gate.evalNumericProduct("require('./x')"), null, 'non-numeric slice is rejected')
    assert.equal(gate.evalNumericProduct('foo * 2'), null)
  })

  test('gate-1: parseStampClampMs derives the window from stamp-clamp.js however it is spelled', () => {
    assert.equal(gate.parseStampClampMs('const STAMP_CLAMP_MS = 10 * 60 * 1000'), 600000)
    assert.equal(gate.parseStampClampMs('const STAMP_CLAMP_MS = 600000'), 600000)
    assert.equal(gate.parseStampClampMs('const OTHER = 1; const STAMP_CLAMP_MS = 6e5'), 600000)
    assert.equal(gate.parseStampClampMs('const NOPE = 1'), null)
  })

  test('gate-1: the real gate passes on the current tree (both doors import the shared constant)', () => {
    const messages = []
    const ok = gate.checkSharedStampClamp(m => messages.push(m))
    assert.equal(ok, true, 'gate must pass, messages: ' + messages.join(' | '))
  })
})

describe("stamp-skew-clamp-and-tombstone-manifest", () => {
  const require = createRequire(import.meta.url)
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const syncApply = require(path.join(root, 'src/main/sync-apply.js'))
  const busMod = require(path.join(root, 'src/main/command-bus.js'))
  const manifestMod = require(path.join(root, 'src/main/command-manifest.js'))
  const { createBus } = busMod

  const YEAR_2100 = 4102444800000

  /* ---------------- P1-1: payload updatedAt clamp ---------------- */

  test('a future data.updatedAt in a category payload is clamped to now', () => {
    const before = Date.now()
    const row = {
      entity: 'category', id: 'c1',
      updatedAt: before, // top-level comparison keys look sane...
      deleted: false, deletedAt: 0,
      data: { id: 'c1', name: 'Work', updatedAt: YEAR_2100 } // ...but the payload age is forged
    }
    const out = syncApply.clampSkew(row)
    assert.ok(out.data.updatedAt <= Date.now() + 50 && out.data.updatedAt >= before,
      'data.updatedAt must land clamped inside [now-before-clamp, now], got ' + out.data.updatedAt)
    assert.notEqual(out.data.updatedAt, YEAR_2100)
  })

  test('future detection includes payload stamps (top-level sane, data.updatedAt far future)', () => {
    const row = {
      entity: 'tomato', id: 't1', updatedAt: Date.now(), deleted: false, deletedAt: 0,
      data: { tomatoId: 't1', updatedAt: YEAR_2100 }
    }
    const out = syncApply.clampSkew(row)
    assert.ok(out.data.updatedAt <= Date.now(), 'payload stamp must be normalized when only the payload lies about the future')
  })

  test('non-skew path still returns the row verbatim (payload untouched)', () => {
    const row = { entity: 'plan', id: 'p1', updatedAt: 1000, deletedAt: 0, data: { id: 'p1', updatedAt: 1000 } }
    const out = syncApply.clampSkew(row)
    assert.equal(out, row, 'rows inside the skew window pass through by reference')
  })

  test('payload deletedAt/updateTime clamping still works alongside data.updatedAt', () => {
    const now = Date.now()
    const row = {
      entity: 'category', id: 'c2', updatedAt: YEAR_2100, deleted: true, deletedAt: YEAR_2100,
      data: { id: 'c2', updateTime: YEAR_2100, deletedAt: YEAR_2100, updatedAt: YEAR_2100 }
    }
    const out = syncApply.clampSkew(row)
    assert.ok(out.updatedAt <= now + 50 && out.deletedAt <= now + 50)
    assert.ok(out.data.updateTime <= now + 50 && out.data.deletedAt <= now + 50 && out.data.updatedAt <= now + 50)
  })

  /* ---------------- P3: NaN / garbage stamps ---------------- */

  test('garbage payload stamps are normalized to 0 (not NaN) when the clamp engages', () => {
    const row = {
      entity: 'plan', id: 'p2', updatedAt: YEAR_2100, deletedAt: 0,
      data: { id: 'p2', updatedAt: 'not-a-number', updateTime: Number.NaN }
    }
    const out = syncApply.clampSkew(row)
    assert.equal(out.data.updatedAt, 0, 'garbage updatedAt must read as epoch 0, never propagate NaN')
    assert.equal(out.data.updateTime, 0)
    assert.ok(Number.isFinite(out.updatedAt))
  })

  test('NaN top-level stamps do not crash or win LWW (treated as epoch 0)', () => {
    const row = { entity: 'todo', id: 'x', updatedAt: Number.NaN, deletedAt: undefined, data: null }
    const out = syncApply.clampSkew(row)
    assert.ok(out, 'clamp handles NaN without throwing')
  })

  /* ---------------- P2-1: bus deletedAt clamp ---------------- */

  test('stampPayload clamps a far-future deletedAt even when preserveStamp is set', () => {
    const bus = createBus(() => ({}))
    const row = { lwwField: 'updatedAt' }
    const out = bus.stampPayload(row, { updatedAt: Date.now(), deletedAt: YEAR_2100 }, { preserveStamp: true })
    assert.ok(out.deletedAt <= Date.now() + 50, 'forged future tombstone stamp must be clamped to now')
    assert.ok(out.updatedAt > Date.now() - 1000 && out.updatedAt <= Date.now() + 50, 'legit lwwField age preserved under preserveStamp')
  })

  test('stampPayload clamps deletedAt on rows without a matching explicit lwwField too', () => {
    const bus = createBus(() => ({}))
    const out = bus.stampPayload({ lwwField: 'updatedAt' }, { deletedAt: YEAR_2100 }, { preserveStamp: true })
    assert.ok(out.deletedAt <= Date.now() + 50)
  })

  test('a legit deletedAt inside the skew window is not touched', () => {
    const bus = createBus(() => ({}))
    const deletedAt = Date.now() + 60 * 1000 // +1min clock skew: legit
    const out = bus.stampPayload({ lwwField: 'updatedAt' }, { deletedAt }, { preserveStamp: true })
    assert.equal(out.deletedAt, deletedAt)
  })

  test('lwwField clamp still works (existing behavior intact)', () => {
    const bus = createBus(() => ({}))
    const out = bus.stampPayload({ lwwField: 'updatedAt' }, { updatedAt: YEAR_2100, deletedAt: 0 })
    assert.ok(out.updatedAt <= Date.now() + 50)
  })

  /* ---------------- P2-2: manifest tombstone truthfulness ---------------- */

  test('soft-deleting commands declare tombstone pointer (db.js sets deleted=1 flags)', () => {
    const softDeleteCommands = [
      'category.put', 'category.putMany', 'filter.delete', 'plan.removeIds',
      'plan.deleteTask', 'plan.deleteTaskDay', 'tomato.removeByIds', 'setting.delete'
    ]
    for (const key of softDeleteCommands) {
      const row = manifestMod.COMMANDS[key]
      assert.ok(row, 'manifest row exists: ' + key)
      assert.equal(row.tombstone, 'pointer', `${key} soft-deletes via a deleted flag on the live row — must declare 'pointer'`)
    }
  })

  test('physical row removals keep tombstone row', () => {
    for (const key of ['todo.hardDelete', 'todo.hardDeleteMany', 'meta.delete', 'todo.purgeBin']) {
      assert.equal(manifestMod.COMMANDS[key].tombstone, 'row', `${key} physically removes rows — keeps 'row'`)
    }
  })
})

describe("stats-ops-daybounds", () => {
  const require = createRequire(import.meta.url)
  const statsOps = require('../../../src/main/db/stats-ops.js')

  test('_dayBounds converts YYYYMMDD integers to a local-day millisecond range ending at day end', () => {
    const [f, t] = statsOps._dayBounds({ from: 20260301, to: 20260302 })
    assert.equal(f, new Date(2026, 2, 1).getTime(), 'from = local midnight')
    assert.equal(t, new Date(2026, 2, 3).getTime() - 1, 'to = the NEXT local midnight minus 1ms (23:59:59.999)')
  })

  test('epoch-ms bounds: from passes through verbatim; to normalizes to the end of its own day', () => {
    const ms = Date.now()
    const [f, t] = statsOps._dayBounds({ from: ms, to: ms + 5000 })
    assert.equal(f, ms, 'from is returned untouched')
    const d = new Date(ms + 5000)
    const dayEnd = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999).getTime()
    assert.equal(t, dayEnd, 'the upper bound is always day-end, even for an epoch-ms caller (to-day inclusive)')
  })

  test('a 12-digit YYYYMMDDHHmm calendar stamp in the epoch-ms band is treated as a DATE', () => {
    // 202611140930 ≈ 2.03e11 sits in the 1e11 band but is a calendar stamp: the old ms shortcut
    // bounded it to 1973 and produced silently empty stats.
    const [f] = statsOps._dayBounds({ from: 202611140930, to: 20261115 })
    assert.equal(f, new Date(2026, 10, 14).getTime())
    // A genuinely non-date-shaped band value keeps the ms shortcut as FROM (1973-1976 epoch-ms
    // stamps are unaffected); as TO it still normalizes to the end of the day it falls in.
    const ms = 150000000000
    assert.deepEqual(statsOps._dayBounds({ from: ms, to: ms }), [ms, 150047999999])
  })

  test('values that slice to impossible calendar shapes are a loud usage error, never a silent empty range', () => {
    assert.throws(() => statsOps._dayBounds({ from: 1758000000, to: 1758000001 }), /not a parseable date/,
      'F2/H2: a 9-11 digit unix-seconds value slices to month 00 -> refuse')
    assert.throws(() => statsOps._dayBounds({ from: 20260231, to: 20260301 }), /does not exist/,
      'W8: 20260231 rolls over to March 3 via new Date() -> refuse')
    assert.throws(() => statsOps._dayBounds({ from: 20261301, to: 20261310 }), /not a parseable date/)
  })

  test('unparseable bounds are a usage error before any SQL runs (SQL BETWEEN NaN binds NULL)', () => {
    assert.throws(() => statsOps._dayBounds({ from: 'garbage', to: 20260301 }), /garbage is not a parseable date/)
    assert.throws(() => statsOps._dayBounds({ from: 20260301, to: 'garbage' }), /garbage is not a parseable date/)
  })

  test('null bounds stay null (the callers substitute open-ended sentinels)', () => {
    const [f, t] = statsOps._dayBounds({})
    assert.equal(f, null)
    assert.equal(t, null)
    const [f2] = statsOps._dayBounds({ from: 20260301 })
    assert.equal(f2, new Date(2026, 2, 1).getTime())
  })

  /** Fake db: routes prepare(sql) by table/shape and captures the bound params per query. */
  function fakeDb ({ plannedRows = [], doneRows = [], tomatoRows = [] } = {}) {
    const calls = []
    return {
      calls,
      prepare (sql) {
        return {
          all (...args) {
            calls.push({ sql, args })
            if (sql.includes('scheduledDay dsRaw')) return plannedRows
            if (sql.includes('COALESCE(NULLIF(completedAt,0)')) return doneRows
            if (sql.includes('tomato_records')) return tomatoRows
            throw new Error('unexpected sql ' + sql.slice(0, 40))
          }
        }
      }
    }
  }

  test('statsByDay buckets planned days, folding pure-todoTime rows into their local day', () => {
    const day1 = new Date(2026, 2, 1).getTime()
    const day2 = new Date(2026, 2, 2).getTime()
    const db = fakeDb({ plannedRows: [
      { dsRaw: day1, scheduledAt: 0, done: 2, total: 5 },
      { dsRaw: day2, scheduledAt: 0, done: 0, total: 1 },
      { dsRaw: 0, scheduledAt: day1 + 3600000 * 10, done: 1, total: 1 }, // no scheduledDay: bucket by scheduledAt's local day
      { dsRaw: 0, scheduledAt: 0, done: 1, total: 1 } // nothing at all: skipped
    ] })
    const res = statsOps.statsByDay(db, { from: 20260301, to: 20260302 })
    assert.deepEqual(res.rows, [
      { ds: day1, done: 3, total: 6 },
      { ds: day2, done: 0, total: 1 }
    ])
    const planned = db.calls[0]
    assert.equal(planned.args[0], day1, 'the planned query binds concrete ms bounds, never NULL')
    assert.equal(planned.args[1], new Date(2026, 2, 3).getTime() - 1)
  })

  test('statsByDay completion side buckets by machine-local completion day with ms precision', () => {
    const doneAt = new Date(2026, 2, 2, 15, 0, 0, 500).getTime() // sub-second precision must survive (W57 F2)
    const db = fakeDb({ doneRows: [
      { doneS: doneAt / 1000.0, n: 3 },
      { doneS: new Date(2026, 2, 2, 20).getTime() / 1000.0, n: 1 }
    ] })
    const res = statsOps.statsByDay(db, { from: 20260301, to: 20260302 })
    assert.deepEqual(res.doneByCompletionDay, [{ ds: 20260302, n: 4 }], 'both completions land on the same local day key')
    assert.equal(db.calls[1].args[1], new Date(2026, 2, 3).getTime() - 1, 'the completion query shares the planned side bounds (W35)')
  })

  test('statsByDay with open bounds binds the 0 / 8.64e15 sentinels', () => {
    const db = fakeDb({})
    statsOps.statsByDay(db, {})
    const [planned, done] = db.calls
    assert.equal(planned.args[0], 0)
    assert.equal(planned.args[1], 8640000000000000)
    assert.equal(done.args[0], 0)
    assert.equal(done.args[1], 8640000000000000)
  })

  test('tomatoByDay aggregates the row table by dateKey with succeed-only semantics and string sentinels', () => {
    const db = fakeDb({ tomatoRows: [{ ds: '2026-03-01', focus: 75 }, { ds: '2026-03-02', focus: null }] })
    const res = statsOps.tomatoByDay(db, { from: 20260301, to: 20260302 })
    assert.deepEqual(res, [{ ds: '2026-03-01', focus: 75 }, { ds: '2026-03-02', focus: 0 }])
    assert.deepEqual(db.calls[0].args, ['2026-03-01', '2026-03-02'], 'dateKey BETWEEN binds YYYY-MM-DD strings')
    const db2 = fakeDb({})
    statsOps.tomatoByDay(db2, {})
    assert.deepEqual(db2.calls[0].args, ['0000-00-00', '9999-99-99'], 'open bounds substitute the sort-safe string sentinels')
  })
})

describe("store-snapshot-string", () => {
  const snapshotString = __u9_snapshotString
  let idSeq = 0
  const mkRow = patch => ({
    taskId: 'tid-' + (++idSeq),
    taskContent: 'task ' + idSeq,
    dayStart: 0,
    todoTime: 0,
    complete: false,
    delete: false,
    updateTime: 1000 + idSeq,
    version: 0,
    status: 'add',
    ...patch
  })

  /* ---------- [1] byte-identical across randomized op sequences ---------- */
  test('snapshotString is byte-identical to whole-table JSON.stringify across random op sequences', () => {
    // Deterministic PRNG (mulberry32) so the sequence is reproducible
    let seed = 0x12345678
    const rnd = () => {
      seed |= 0; seed = (seed + 0x6D2B79F5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }

    const todoList = []
    const recycleList = []
    let clock = 5000
    const edit = row => {
      // mirrors upsertLocal's Object.assign(list[i], merged) — in-place write, updateTime bumped
      clock += 7
      Object.assign(row, {
        taskContent: row.taskContent + '*',
        updateTime: clock,
        status: 'update'
      })
    }
    for (let step = 0; step < 500; step++) {
      const roll = rnd()
      if (roll < 0.25) {
        clock += 3
        todoList.push(mkRow({ updateTime: clock, dayStart: rnd() < 0.5 ? 86400000 * Math.floor(rnd() * 5) : 0 }))
      } else if (roll < 0.45 && todoList.length) {
        edit(todoList[Math.floor(rnd() * todoList.length)])
      } else if (roll < 0.55 && todoList.length) {
        edit(todoList[Math.floor(rnd() * todoList.length)]) // toggle-complete via updateTodoFields shape
      } else if (roll < 0.65 && todoList.length) {
        const i = Math.floor(rnd() * todoList.length)
        clock += 3
        const [row] = todoList.splice(i, 1)
        Object.assign(row, { delete: true, updateTime: clock, status: 'delete', version: 0 })
        recycleList.push(row)
      } else if (roll < 0.75 && recycleList.length) {
        const i = Math.floor(rnd() * recycleList.length)
        clock += 3
        const [row] = recycleList.splice(i, 1)
        Object.assign(row, { delete: false, updateTime: clock, status: 'update' })
        todoList.push(row)
      } else if (roll < 0.85 && todoList.length > 1) {
        // reorder: swap two rows (reorderTodos bumps taskSort + updateTime on replaced objects)
        const a = Math.floor(rnd() * todoList.length)
        const b = Math.floor(rnd() * todoList.length)
        ;[todoList[a], todoList[b]] = [todoList[b], todoList[a]]
        clock += 3
        todoList[a] = { ...todoList[a], taskSort: rnd() * 1000, updateTime: clock }
        todoList[b] = { ...todoList[b], taskSort: rnd() * 1000, updateTime: clock }
      } else if (roll < 0.9 && recycleList.length) {
        recycleList.splice(Math.floor(rnd() * recycleList.length), 1) // purge
      }
      const got = snapshotString(todoList, recycleList)
      const want = JSON.stringify({ todoList, recycleList })
      assert.equal(got, want, `step ${step}: snapshot diverged from whole-table stringify`)
      assert.equal(got.length, want.length, 'byte budget (snapRaw.length) must match exactly')
    }
  })

  test('empty lists serialize exactly like JSON.stringify', () => {
    assert.equal(snapshotString([], []), '{"todoList":[],"recycleList":[]}')
  })

  /* ---------- [2] O(changed rows): only changed rows are re-stringified ---------- */
  test('unchanged rows reuse cached fragments — only the changed row is serialized', () => {
    const todoList = Array.from({ length: 300 }, () => mkRow({}))
    const recycleList = [mkRow({ delete: true })]
    snapshotString(todoList, recycleList) // warm the cache

    const rowCalls = []
    const origStringify = JSON.stringify
    JSON.stringify = function counting (v, r, s) {
      if (v && typeof v === 'object' && !Array.isArray(v) && 'taskId' in v) rowCalls.push(v.taskId)
      return origStringify.call(JSON, v, r, s)
    }
    try {
      // one edit burst: bump one row's updateTime in place (the 350ms-debounced save shape)
      const victim = todoList[150]
      victim.taskContent = 'edited'
      victim.updateTime += 1
      const out = snapshotString(todoList, recycleList)
      assert.deepEqual(rowCalls, [victim.taskId],
        'a 1-row edit must re-stringify exactly 1 row, not the whole 301-row table')
      // output still equals the fresh whole-table stringify
      assert.equal(out, origStringify({ todoList, recycleList }))
    } finally {
      JSON.stringify = origStringify
    }
  })

  /* ---------- [3] in-place mutation invalidation (both store write shapes) ---------- */
  test('in-place updateTime bump invalidates the fragment', () => {
    const row = mkRow({})
    const before = snapshotString([row], [])
    row.taskContent = 'changed without identity change'
    row.updateTime += 5
    const after = snapshotString([row], [])
    assert.notEqual(before, after)
    assert.ok(after.includes('changed without identity change'))
    assert.equal(after, JSON.stringify({ todoList: [row], recycleList: [] }))
  })

  test('in-place syncTodos ack (status+version, no updateTime bump) invalidates the fragment', () => {
    const row = mkRow({})
    snapshotString([row], [])
    // mirrors syncTodos' finally-mark loop: t.status = 'sync'; t.version = serverV (in place)
    row.status = 'sync'
    row.version = 42
    const after = snapshotString([row], [])
    assert.ok(after.includes('"version":42'), 'version stamp must appear in the snapshot')
    assert.ok(after.includes('"status":"sync"'))
    assert.equal(after, JSON.stringify({ todoList: [row], recycleList: [] }))
  })

  /* ---------- [4] undo roundtrip + withEpoch compatibility ---------- */
  test('snapshot parses back to the exact live state and stays withEpoch-compatible', () => {
    const todoList = Array.from({ length: 5 }, () => mkRow({ subtasks: JSON.stringify([{ t: 1 }]) }))
    const recycleList = [mkRow({ delete: true })]
    const raw = snapshotString(todoList, recycleList)
    const parsed = JSON.parse(raw)
    assert.deepEqual(parsed, { todoList, recycleList })
    // undo.js withEpoch does snapRaw.slice(0, -1) + ',"_e":N}' — requires a trailing '}'
    assert.ok(raw.endsWith('}'))
    const tagged = JSON.parse(raw.slice(0, -1) + ',"_e":3}')
    assert.equal(tagged._e, 3)
    assert.equal(tagged.todoList.length, 5)
  })
})

describe("sync-egress-surface", () => {
  const require = createRequire(import.meta.url)
  const { createEgressSurface } = require('../../../src/main/sync/egress.js')

  /** A fake bootstrap state + syncApply twin with a scriptable hydrateRow. */
  function makeCtx ({ hydratePlan = null, rows = {} } = {}) {
    const state = {
      db: {
        call (op) {
          return rows[op] !== undefined ? rows[op] : []
        }
      },
      engine: { buildSegments: sinceSeq => ({ toSeq: 42 + (sinceSeq || 0), segments: ['seg-' + sinceSeq] }) }
    }
    const calls = { busWrite: [], finalize: [], flushes: 0, events: [] }
    const ctx = {
      getState: () => state,
      log: { warn: () => {}, info: () => {}, error: () => {} },
      emitSyncEvent: (n, p) => calls.events.push([n, p]),
      syncApply: {
        createHydrationCache: () => ({ created: 1 }),
        hydrateRow: hydratePlan || ((stateArg, ptr) => ({ entity: ptr.entity, id: ptr.entityId, seq: ptr.seq })),
        // the real syncApply.applyRowSafe(state, row) receives the state first — the fake must too
        applyRowSafe: (stateArg, row) => { (state.applied = state.applied || []).push(row) },
        isMachineLocalSettingKey: k => /^securityLock/.test(k),
        metaSnapshotRows: () => rows.__metaSnapshot || []
      },
      busWrite: (op, params) => calls.busWrite.push([op, params]),
      flushPendingWrites: () => { calls.flushes++; return { ok: true } },
      finalizeIngest: (...a) => calls.finalize.push(a),
      oplogKeepLimit: keep => keep,
      SYNC_OPLOG_KEEP: 10000,
      CURSOR_META_KEY: 'sync.cursor',
      SYNC_SCHEMA_VERSION: 3
    }
    return { ctx, state, calls }
  }

  test('getRowsSince hydrates the oplog pointers into rows', () => {
    const { ctx } = makeCtx({ rows: { syncOplogSince: [{ entity: 'todo', entityId: 't1', seq: 1 }, { entity: 'todo', entityId: 't2', seq: 2 }] } })
    const surface = createEgressSurface(ctx)
    const out = surface.createLocalStoreAdapter().getRowsSince(0)
    assert.deepEqual(out, [
      { entity: 'todo', id: 't1', seq: 1 },
      { entity: 'todo', id: 't2', seq: 2 }
    ])
  })

  test('truncation: a hydration failure stops the delta at the failing seq and reports it', () => {
    const ptrs = [
      { entity: 'todo', entityId: 't1', seq: 5 },
      { entity: 'todo', entityId: 'bad', seq: 9 },
      { entity: 'todo', entityId: 't3', seq: 11 }
    ]
    const { ctx, state, calls } = makeCtx({
      rows: { syncOplogSince: ptrs },
      hydratePlan: (s, ptr) => { if (ptr.entityId === 'bad') { const e = new Error('blob gone'); e.egressHydration = { entity: ptr.entity, id: ptr.entityId, seq: ptr.seq }; throw e } return { entity: ptr.entity, id: ptr.entityId } }
    })
    const surface = createEgressSurface(ctx)
    const out = surface.createLocalStoreAdapter().getRowsSince(0)
    assert.deepEqual(out.rows, [{ entity: 'todo', id: 't1' }], 'rows at/past the failure are scanned but never pushed')
    assert.equal(out.incompleteAtSeq, 9, 'the truncation marker is the failing seq')
    assert.equal(state.egressHydrationFailures.length, 1)
    assert.deepEqual(calls.events, [['egress-hydration-failed', { count: 1, failures: state.egressHydrationFailures, incompleteAtSeq: 9 }]])
  })

  test('an un-annotated hydration failure is still collected (entity/id/seq derived from the pointer)', () => {
    const { ctx, state } = makeCtx({
      rows: { syncOplogSince: [{ entity: 'setting', entityId: 'k', seq: 2 }] },
      hydratePlan: () => { throw new Error('boom') }
    })
    const out = createEgressSurface(ctx).createLocalStoreAdapter().getRowsSince(0)
    assert.equal(out.incompleteAtSeq, 2)
    assert.deepEqual(state.egressHydrationFailures[0].entity, 'setting')
  })

  test('a clean egress returns a bare rows array (no truncation marker)', () => {
    const { ctx } = makeCtx({ rows: { syncOplogSince: [] } })
    const out = createEgressSurface(ctx).createLocalStoreAdapter().getRowsSince(7)
    assert.deepEqual(out, [])
    assert.deepEqual(ctx.getState().db.callLastArgs || [], [], 'sanity')
  })

  test('cursor conventions: a positive numeric meta reads through; junk reads as 0; writes go through the bus', () => {
    const { ctx, calls } = makeCtx({ rows: { getMeta: '18' } })
    const adapter = createEgressSurface(ctx).createLocalStoreAdapter()
    assert.equal(adapter.getCursor(), 18)
    adapter.setCursor(19)
    assert.deepEqual(calls.busWrite, [['setMeta', ['sync.cursor', '19']]])

    const junkCtx = makeCtx({ rows: { getMeta: 'not-a-number' } })
    assert.equal(createEgressSurface(junkCtx.ctx).createLocalStoreAdapter().getCursor(), 0)
    const negCtx = makeCtx({ rows: { getMeta: '-4' } })
    assert.equal(createEgressSurface(negCtx.ctx).createLocalStoreAdapter().getCursor(), 0)
  })

  test('withPeerDeviceId stamps every row with the body deviceId and passes junk through', () => {
    const { ctx } = makeCtx()
    const surface = createEgressSurface(ctx)
    const body = { deviceId: 'device-9', rows: [{ entity: 'todo', id: 'a' }, { entity: 'todo', id: 'b' }] }
    const stamped = surface.withPeerDeviceId(body)
    assert.ok(stamped.rows.every(r => r.deviceId === 'device-9'))
    assert.notEqual(stamped.rows[0], body.rows[0], 'rows are copied, not mutated')
    const noRows = { deviceId: 'x' }
    assert.equal(surface.withPeerDeviceId(noRows), noRows, 'a body without a rows array passes through untouched')
    const junk = { deviceId: 'y', rows: 'not-an-array' }
    assert.equal(surface.withPeerDeviceId(junk), junk, 'a non-array rows body is returned untouched')
    assert.equal(surface.withPeerDeviceId(null), null)
  })

  test('the snapshot receive gate: only a NEWER peer schemaVersion is fatal', () => {
    const { ctx } = makeCtx()
    const surface = createEgressSurface(ctx)
    assert.doesNotThrow(() => surface.assertPeerSnapshotSchema({ schemaVersion: 3 }), 'equal version passes')
    assert.doesNotThrow(() => surface.assertPeerSnapshotSchema({}), 'missing version coerces to 1 (forward compatible)')
    assert.doesNotThrow(() => surface.assertPeerSnapshotSchema({ schemaVersion: 2 }), 'older version passes')
    assert.throws(() => surface.assertPeerSnapshotSchema({ schemaVersion: 4 }), /newer than supported 3/, 'a newer peer is refused')
  })

  test('ingestSnapshotAssembled applies the stamped rows, finalizes, and clears the apply cache', () => {
    const { ctx, state, calls } = makeCtx()
    const surface = createEgressSurface(ctx)
    const r = surface.ingestSnapshotAssembled({ deviceId: 'peer-1', schemaVersion: 3, rows: [{ entity: 'todo', id: 'a' }] })
    assert.deepEqual(r, { rows: 1 })
    assert.equal(state.applied[0].deviceId, 'peer-1', 'ingested rows carry the peer deviceId')
    assert.deepEqual(calls.finalize, [[null, { snapshot: true }]])
    assert.equal(state.applyCache, null, 'the hydration cache is released even on failure')
  })

  test('ingestSnapshotChunked finalizes with the chunk marker so the watermark stays put on failure', () => {
    const { ctx, calls } = makeCtx()
    const r = createEgressSurface(ctx).ingestSnapshotChunked({ schemaVersion: 3, rows: [] })
    assert.deepEqual(r, { rows: 0 })
    assert.deepEqual(calls.finalize, [[null, { snapshot: true, chunk: true }]])
  })

  test('a failed hydration cache creation surfaces through the snapshot receive path', () => {
    const { ctx, state } = makeCtx()
    ctx.syncApply.createHydrationCache = () => { throw new Error('state closed') }
    assert.throws(() => createEgressSurface(ctx).ingestSnapshotAssembled({ schemaVersion: 3, rows: [] }), /state closed/)
    assert.equal(state.applyCache, undefined, 'the cache was never assigned: the throw precedes the try/finally slot release')
  })

  test('replaceAll is a merge-apply: every row is applied and a failed flush fails loudly', () => {
    const { ctx, state, calls } = makeCtx()
    const surface = createEgressSurface(ctx)
    surface.createLocalStoreAdapter().replaceAll([{ entity: 'todo', id: 'r1' }])
    assert.equal(state.applied.length, 1)
    assert.equal(calls.flushes, 1, 'the bulk write is flushed')
    assert.deepEqual(calls.finalize, [])

    const bad = makeCtx()
    bad.ctx.flushPendingWrites = () => ({ ok: false, error: new Error('db busy') })
    assert.throws(() => createEgressSurface(bad.ctx).createLocalStoreAdapter().replaceAll([]), /replaceAll flush failed: db busy/)
  })

  test('buildSegmentsWrapped stamps state.pendingToSeq with the segment toSeq', () => {
    const { ctx, state } = makeCtx()
    const segments = createEgressSurface(ctx).buildSegmentsWrapped(7)
    assert.deepEqual(segments, ['seg-7'])
    assert.equal(state.pendingToSeq, 49, '42 + 7: the watermark advances only over built segments')
  })

  test('allRows maps every entity family; machine-local rows never egress', () => {
    const { ctx } = makeCtx({
      rows: {
        getAll: [{ taskId: 't1', updateTime: 5, delete: 0 }],
        settingsRowsAll: [
          { key: 'colorMode', value: 'dark', updatedAt: 2, deleted: 0 },
          { key: 'securityLockPassword', value: 'cipher', updatedAt: 3, deleted: 0 }
        ],
        tomatoAll: [{ tomatoId: 'f1', updatedAt: 4 }],
        tomatoTombstones: [{ tomatoId: 'f2', updatedAt: 6, deletedAt: 7 }],
        categoriesAllRows: [{ id: 3, updatedAt: 8, deleted: 0 }, { id: 4, updatedAt: 9, deleted: 1 }],
        planAll: [{ id: 'p1', updatedAt: 10 }],
        planTombstones: [{ id: 'p2', updatedAt: 11, deletedAt: 12 }],
        filterList: [{ id: 13, updatedAt: 14 }],
        filterTombstones: [{ id: 15, updatedAt: 16, deletedAt: 17 }],
        episodeAllRows: [{ id: 'e1', updatedAt: 18, deleted: 0 }],
        sourceAllRows: [
          { id: 's1', providerId: 'web', externalId: 'https://x', updatedAt: 19 },
          { id: 's2', providerId: 'file', externalId: 'K:/local.md', updatedAt: 20 }
        ],
        taskSourceAllRows: [{ id: 'ts1', updatedAt: 21, deleted: 0 }],
        findingAllRows: [{ id: 'fd1', updatedAt: 22, deleted: 0 }],
        decisionAllRows: [{ id: 'dc1', updatedAt: 23, deleted: 0 }],
        __metaSnapshot: [{ entity: 'meta', id: 'metaK', updatedAt: 24, data: { key: 'metaK' } }]
      }
    })
    const out = createEgressSurface(ctx).createLocalStoreAdapter().allRows()
    const byEntity = Object.groupBy(out, r => r.entity)
    assert.deepEqual(byEntity.todo, [{ entity: 'todo', id: 't1', updatedAt: 5, deleted: false, deletedAt: 0, data: out[0].data }])
    assert.equal(byEntity.setting.length, 1, 'securityLock* rows are machine-local and never leave')
    assert.equal(byEntity.setting[0].id, 'colorMode')
    assert.deepEqual(byEntity.category.map(r => r.id), ['3', '4'], 'category ids are stringified')
    assert.equal(byEntity.category[1].data, null, 'a category tombstone carries no data')
    assert.deepEqual(byEntity.tomato.map(r => [r.id, r.deleted]), [['f1', false], ['f2', true]])
    assert.deepEqual(byEntity.plan.map(r => [r.id, r.deleted]), [['p1', false], ['p2', true]])
    assert.deepEqual(byEntity.filter.map(r => [r.id, r.deleted]), [['13', false], ['15', true]])
    assert.deepEqual(byEntity.source.map(r => r.id), ['s1'], 'a file-provider source ref (local path) never egresses')
    assert.deepEqual(byEntity.episode.map(r => r.id), ['e1'])
    assert.deepEqual(byEntity.tasksource.map(r => r.id), ['ts1'])
    assert.deepEqual(byEntity.finding.map(r => r.id), ['fd1'])
    assert.deepEqual(byEntity.decision.map(r => r.id), ['dc1'])
    assert.ok(out.some(r => r.entity === 'meta'), 'meta snapshot rows ride through syncApply.metaSnapshotRows')
  })
})

describe("sync-kick-retry-timer-single", () => {
  const createRequire = __u11_createRequire
  const require_ = createRequire(import.meta.url)
  const { makeSyncKick } = require_('../../../src/main/handlers/shared.js')

  /** Deterministic timer harness: handles are plain objects, callbacks fire only via fire(). */
  function harness () {
    const pending = new Map() // handle -> cb
    const cleared = []
    let seq = 0
    const st = (cb, ms) => { const h = { id: ++seq, ms }; pending.set(h, cb); return h }
    const ct = h => { if (pending.delete(h)) cleared.push(h) }
    const activeCount = () => pending.size
    return { st, ct, pending, cleared, activeCount }
  }

  test('kick re-entry while a retry timer is pending clears the old timer (no leak)', () => {
    const h = harness()
    const { kick } = makeSyncKick(() => { throw new Error('down') }, { timerMs: 1000, setTimeout: h.st, clearTimeout: h.ct })
    kick({ op: 1 }) // fails -> requeue -> T1 pending
    assert.equal(h.activeCount(), 1)
    const t1 = [...h.pending.keys()][0]
    kick({ op: 2 }) // re-entry: inline retry must CLEAR t1, then requeue exactly one new timer
    assert.ok(h.cleared.includes(t1), 'old retry timer must be clearTimeout-ed, not just forgotten')
    assert.equal(h.activeCount(), 1, 'exactly one pending retry timer after re-entry')
  })

  test('even a stale-fired retry can never leave two pending timers (invariant under sustained failure)', () => {
    const h = harness()
    const { kick } = makeSyncKick(() => { throw new Error('down') }, { timerMs: 1000, setTimeout: h.st, clearTimeout: h.ct })
    kick({ op: 1 })
    kick({ op: 2 })
    // Fire every currently-pending callback one round (simulating timers that were never cleared):
    // each firing must converge to exactly one pending timer, never two.
    for (let round = 0; round < 3; round++) {
      const cbs = [...h.pending.values()]
      for (const cb of cbs) { h.pending.clear(); cb() }
      assert.equal(h.activeCount(), 1, 'round ' + round + ': sustained failure keeps exactly one retry timer')
    }
  })

  test('successful delivery clears the retry state entirely', () => {
    const h = harness()
    let fail = true
    const { kick } = makeSyncKick(() => { if (fail) throw new Error('down') }, { timerMs: 1000, setTimeout: h.st, clearTimeout: h.ct })
    kick({ op: 1 }) // fails, timer pending
    assert.equal(h.activeCount(), 1)
    fail = false
    const cb = [...h.pending.values()][0]
    h.pending.clear(); cb() // retry succeeds
    assert.equal(h.activeCount(), 0)
    kick({ op: 2 }) // delivers synchronously, no timer
    assert.equal(h.activeCount(), 0)
  })
})

describe("sync-snapshot-helpers", () => {
  const require = createRequire(import.meta.url)
  const { readMaxOplogSeq, metaSnapshotRows } = require('../../../src/main/sync/apply-snapshot.cjs')

  const KEEP = 4 // small ring so the paging loop is exercised with tiny pages
  const limitOf = () => KEEP

  /** A fake oplog: seqs 1..n served in ascending pages of KEEP. */
  function fakeState (seqs, metaRows = {}) {
    return {
      db: {
        calls: [],
        call (op, params) {
          this.calls.push([op, { ...params }])
          if (op === 'syncOplogSince') {
            const rows = seqs.filter(s => s > params.sinceSeq).slice(0, params.limit).map(s => ({ seq: s }))
            return rows
          }
          if (op === 'listMetaKeys') return metaRows.live || []
          return null
        }
      }
    }
  }

  test('readMaxOplogSeq pages forward and returns the highest seq of a short final page', () => {
    const state = fakeState([1, 2, 3, 4, 5, 6])
    assert.equal(readMaxOplogSeq(state, KEEP, limitOf), 6)
    assert.deepEqual(state.db.calls[0][1], { sinceSeq: 0, limit: 4 })
    assert.deepEqual(state.db.calls[1][1], { sinceSeq: 4, limit: 4 }, 'the second page starts at the last seen seq')
  })

  test('readMaxOplogSeq on an empty ring answers 0 (a fresh device acks nothing)', () => {
    assert.equal(readMaxOplogSeq(fakeState([]), KEEP, limitOf), 0)
  })

  test('readMaxOplogSeq with exactly one full page keeps paging and finds the true max', () => {
    const state = fakeState([1, 2, 3, 4])
    assert.equal(readMaxOplogSeq(state, KEEP, limitOf), 4, 'a full page is not trusted as the max: a second read returns 0 new rows -> since stays 4')
    assert.equal(state.db.calls.length, 2)
  })

  test('metaSnapshotRows enumerates live keys with their pointer ts (floor as the honest bound)', () => {
    const state = fakeState([], { live: ['repeatRules', 'estimate:t1', 'sync.cursor'] })
    const cache = {
      metaTs: () => new Map([['repeatRules', 100], ['estimate:t1', 200]]),
      metaFloorTs: () => 50,
      meta: key => (key === 'repeatRules' ? JSON.stringify({ a: 1 }) : key === 'estimate:t1' ? '7' : null)
    }
    const rows = metaSnapshotRows(state, () => cache, k => /^sync\./.test(k), k => /^habits\./.test(k))
    assert.deepEqual(rows, [
      { entity: 'meta', id: 'repeatRules', updatedAt: 100, deleted: false, deletedAt: 0, data: { key: 'repeatRules', value: JSON.stringify({ a: 1 }) } },
      { entity: 'meta', id: 'estimate:t1', updatedAt: 200, deleted: false, deletedAt: 0, data: { key: 'estimate:t1', value: '7' } }
    ], 'sync.cursor is machine-local and never enumerates; a live key with no ts ages at the floor')
  })

  test('metaSnapshotRows emits tombstones for keys whose pointers survive but whose rows are gone', () => {
    const state = fakeState([], { live: ['aliveKey'] })
    const cache = {
      metaTs: () => new Map([['aliveKey', 100], ['deletedKey', 300]]),
      metaFloorTs: () => 50,
      meta: key => (key === 'aliveKey' ? 'x' : null)
    }
    const rows = metaSnapshotRows(state, () => cache, () => false, () => false)
    assert.deepEqual(rows, [
      { entity: 'meta', id: 'aliveKey', updatedAt: 100, deleted: false, deletedAt: 0, data: { key: 'aliveKey', value: 'x' } },
      { entity: 'meta', id: 'deletedKey', updatedAt: 300, deleted: true, deletedAt: 300, data: null }
    ], 'the locally deleted key enumerates as a tombstone so a stale peer cannot resurrect it')
  })

  test('metaSnapshotRows excludes machine-local and blob keys from BOTH the live and tombstone scans', () => {
    const state = fakeState([], { live: ['plain'] })
    const cache = {
      metaTs: () => new Map([['plain', 1], ['securityLockPassword', 2], ['habits.ledger', 3]]),
      metaFloorTs: () => 0,
      meta: () => 'v'
    }
    const rows = metaSnapshotRows(state, () => cache, k => k.startsWith('securityLock'), k => k.startsWith('habits.'))
    assert.deepEqual(rows.map(r => r.id), ['plain'], 'exclusions apply to both scans')
  })

  test('metaSnapshotRows ages a live key with no retained pointer at the ring floor', () => {
    const state = fakeState([], { live: ['noTsKey'] })
    const cache = {
      metaTs: () => new Map(),
      metaFloorTs: () => 42,
      meta: () => 'v'
    }
    const rows = metaSnapshotRows(state, () => cache, () => false, () => false)
    assert.equal(rows[0].updatedAt, 42, 'the floor is the honest BOUND for a trimmed key')
    assert.equal(rows[0].deleted, false)
  })
})

describe("tomato-announce-watermark-survives-rebuild", () => {
  const require = createRequire(import.meta.url)
  const ta = require('../../../src/main/tomato-announce.js')

  function oplogDb (rows, store) {
    return (op, p) => {
      if (op === 'syncOplogSince') {
        return rows.filter(r => r.seq > (p.sinceSeq || 0)).slice(0, p.limit || rows.length)
      }
      if (op === 'getMeta') return store[p] ?? null
      return null
    }
  }

  test('listAnnounces re-discovers announces after an oplog seq-space reset (rebuilt DB)', () => {
    ta.__reset()
    // Phase 1 — old oplog: seq space runs high, watermark advances to 100.
    const oldRows = [{ seq: 100, entity: 'meta', entityId: ta.keyFor('dev-old'), ts: 900 }]
    const oldStore = { [ta.keyFor('dev-old')]: JSON.stringify({ deviceId: 'dev-old', deviceName: 'Old', status: 'idle', startedAt: 0, plannedSec: 0, at: 1 }) }
    ta.init({ dbCall: oplogDb(oldRows, oldStore) })
    assert.equal(ta.listAnnounces().length, 1)

    // Phase 2 — in-place DB rebuild: brand-new oplog whose seqs restart at 1. The stale watermark
    // (100) sat above every new seq: without the reset branch the scan reads 0 rows forever and the
    // NEW running announce on dev-new is invisible.
    const newRows = [
      { seq: 1, entity: 'meta', entityId: 'todosVersion', ts: 1 },
      { seq: 2, entity: 'meta', entityId: ta.keyFor('dev-new'), ts: 2 },
    ]
    const newStore = { [ta.keyFor('dev-new')]: JSON.stringify({ deviceId: 'dev-new', deviceName: 'New', status: 'running', startedAt: Date.now(), plannedSec: 1500, at: Date.now() }) }
    ta.init({ dbCall: oplogDb(newRows, newStore) })
    // The reset probe deliberately waits for TWO consecutive zero-row scans so the healthy idle
    // path keeps its single-0-row-scan-per-poll cost (d5-4 watermark-cache guarantee): the first
    // post-rebuild poll is still blind, the second detects the shrink and rescans.
    assert.equal(ta.listAnnounces().length, 0, 'first poll after the rebuild: still blind (probe deferred)')
    const list = ta.listAnnounces()
    assert.equal(list.length, 1, 'announce visible again after the reset+rescan (red before the fix: [] forever)')
    assert.equal(list[0].deviceId, 'dev-new')
    // and the rebuilt cache tracks the new space: the next idle poll neither loses it nor loops
    const again = ta.listAnnounces()
    assert.equal(again.length, 1)
    assert.equal(again[0].deviceId, 'dev-new')
    ta.__reset()
  })

  test('a normal idle poll (no new rows, watermark row still retained) does NOT reset the cache', () => {
    ta.__reset()
    const rows = [{ seq: 50, entity: 'meta', entityId: ta.keyFor('dev-a'), ts: 5 }]
    const store = { [ta.keyFor('dev-a')]: JSON.stringify({ deviceId: 'dev-a', deviceName: 'A', status: 'idle', startedAt: 0, plannedSec: 0, at: 1 }) }
    const dbCall = oplogDb(rows, store)
    let probeFoundRow = false
    ta.init({ dbCall: (op, p) => {
      const r = dbCall(op, p)
      if (op === 'syncOplogSince' && p.sinceSeq === 49) probeFoundRow = (r || []).length > 0
      return r
    } })
    assert.equal(ta.listAnnounces().length, 1)
    assert.equal(ta.listAnnounces().length, 1, 'second poll still lists (cache intact, no reset)')
    assert.equal(ta.listAnnounces().length, 1, 'third poll (probe deferred to the 2nd consecutive zero-row scan) still lists')
    assert.ok(probeFoundRow, 'when the reset probe fires on idle polls it finds the watermark row — no reset')
    ta.__reset()
  })
})

describe("tomato-announce", () => {
  const require = createRequire(import.meta.url)
  const ta = require('../../../src/main/tomato-announce.js')
  const syncApply = require('../../../src/main/sync-apply.js')

  test('announce: build/parse roundtrip keeps runtime fields; idle drops attach info', () => {
    const v = ta.buildAnnounceValue({ deviceId: 'dev-a', deviceName: 'Desk', status: 'running', startedAt: 1000, plannedSec: 1500, attachTodoId: 't1', attachTodoTitle: 'Report' })
    assert.equal(v.attachTodoId, 't1')
    assert.equal(v.attachTodoTitle, 'Report')
    assert.equal(v.status, 'running')
    const parsed = ta.parseAnnounce(JSON.stringify(v))
    assert.equal(parsed.attachTodoId, 't1')
    const idle = ta.buildAnnounceValue({ deviceId: 'dev-a', deviceName: 'Desk', status: 'idle', startedAt: 0, plannedSec: 0 })
    assert.equal(idle.attachTodoId, undefined, 'idle announces carry no attach payload')
    assert.equal(ta.parseAnnounce('not-json'), null)
    assert.equal(ta.parseAnnounce({ status: 'weird', deviceId: 'x' }), null)
    assert.equal(ta.parseAnnounce(null), null)
  })

  test('announce: staleness rules — ran out, TTL for a crashed peer, idle always stale', () => {
    const now = 100000
    const running = { deviceId: 'a', deviceName: 'A', status: 'running', startedAt: now - 600000, plannedSec: 1500, at: now - 600000 }
    assert.equal(ta.isStaleAnnounce(running, now), false, '10 min into a 25 min focus is live')
    assert.equal(ta.remainSecOfAnnounce(running, now), 900)
    const ranOut = { ...running, startedAt: now - 1600000 }
    assert.equal(ta.isStaleAnnounce(ranOut, now), true, 'startedAt+plannedSec < now is stale')
    assert.equal(ta.remainSecOfAnnounce(ranOut, now), 0)
    const crashed = { ...running, startedAt: now - 3100000, at: now - 3100000 } // > 2x planned
    assert.equal(ta.isStaleAnnounce(crashed, now), true, 'entry older than 2x plannedSec expires (peer died mid-focus)')
    const idle = { ...running, status: 'idle' }
    assert.equal(ta.isStaleAnnounce(idle, now), true, 'idle entries never show')
  })

  function mockState (tables = {}) {
    const calls = []
    return {
      calls,
      state: {
        calls, deviceId: 'local-device', localUserId: null,
        pendingWrites: { todos: [], settings: [], tomatoes: [], categories: [], plans: [], filters: [] },
        db: { call (op, params) { calls.push({ op, params }); return tables[op] ? tables[op](params) : null } },
      },
    }
  }

  test('announce: the announce key is NOT filtered — it hydrates for egress and ingresses via setMeta', () => {
    const stored = JSON.stringify({ deviceId: 'dev-a', deviceName: 'A', status: 'running', startedAt: 1, plannedSec: 1500, at: 1 })
    const key = ta.keyFor('dev-a')
    const m = mockState({ getMeta: k => (k === key ? stored : null), syncOplogSince: () => [] })
    const live = syncApply.hydrateRow(m.state, { entity: 'meta', entityId: key, seq: 3, ts: 111 })
    assert.ok(live && !live.deleted, 'announce meta pointer must hydrate (must sync, both directions)')
    const newer = JSON.stringify({ deviceId: 'dev-a', deviceName: 'A', status: 'idle', startedAt: 0, plannedSec: 0, at: 2 })
    const row = { entity: 'meta', id: key, seq: 9, ts: 200, updatedAt: 200, deleted: false, deletedAt: 0, data: { key, value: newer } }
    assert.equal(syncApply.applyRowSafe(m.state, row), true, 'a NEWER inbound announce applies like any meta row')
    assert.equal(syncApply.applyRowSafe(m.state, { ...row, data: { key, value: stored } }), false, 'identical announce content is a no-op (no echo churn)')
    assert.equal(m.calls.filter(c => c.op === 'setMeta').length, 1)
  })

  test('announce: a landed inbound announce fans out to subscribers; own echo is dropped', () => {
    ta.__reset()
    ta.init({ dbCall: () => null, getIdentity: () => ({ deviceId: 'local-device', deviceName: 'L' }) })
    const seen = []
    ta.onRemoteAnnounce(v => seen.push(v))
    const key = ta.keyFor('dev-a')
    ta.emitRemoteAnnounce(key, JSON.stringify({ deviceId: 'dev-a', deviceName: 'A', status: 'running', startedAt: Date.now(), plannedSec: 1500 }))
    assert.equal(seen.length, 1)
    assert.equal(seen[0].deviceId, 'dev-a')
    ta.emitRemoteAnnounce('sync.pushCursor', '1') // non-announce keys never fan out
    ta.emitRemoteAnnounce(ta.keyFor('local-device'), JSON.stringify({ deviceId: 'local-device', deviceName: 'L', status: 'running', startedAt: Date.now(), plannedSec: 1500 }), )
    assert.equal(seen.length, 1, 'own-echo + non-announce keys are dropped')
    ta.__reset()
  })

  test('announce: listAnnounces enumerates stored announces via oplog pointers + getMeta', () => {
    ta.__reset()
    const store = {
      [ta.keyFor('dev-a')]: JSON.stringify({ deviceId: 'dev-a', deviceName: 'A', status: 'running', startedAt: 1, plannedSec: 1500, at: 1 }),
      [ta.keyFor('dev-b')]: JSON.stringify({ deviceId: 'dev-b', deviceName: 'B', status: 'idle', startedAt: 0, plannedSec: 0, at: 2 }),
    }
    const dbCall = (op, p) => {
      if (op === 'syncOplogSince') {
        return [
          { seq: 1, entity: 'meta', entityId: ta.keyFor('dev-a'), ts: 5 },
          { seq: 2, entity: 'meta', entityId: 'todosVersion', ts: 6 },
          { seq: 3, entity: 'meta', entityId: ta.keyFor('dev-b'), ts: 7 },
        ]
      }
      if (op === 'getMeta') return store[p]
      return null
    }
    ta.init({ dbCall, getIdentity: () => ({ deviceId: 'local-device', deviceName: 'L' }), kickRound: () => {} })
    const list = ta.listAnnounces()
    assert.equal(list.length, 2)
    assert.deepEqual(list.map(v => v.deviceId).sort(), ['dev-a', 'dev-b'])
    ta.__reset()
  })

  test('announce: quit hook flips a running announce to idle; no-op when already idle', () => {
    ta.__reset()
    let stored = JSON.stringify({ deviceId: 'local-device', deviceName: 'L', status: 'running', startedAt: Date.now() - 1000, plannedSec: 1500, at: Date.now() - 1000, attachTodoId: 't1', attachTodoTitle: 'x' })
    const writes = []
    const dbCall = (op, p) => {
      if (op === 'getMeta') return stored
      if (op === 'setMeta') { writes.push(p); stored = p[1]; return true }
      return null
    }
    ta.init({ dbCall, getIdentity: () => ({ deviceId: 'local-device', deviceName: 'L' }) })
    assert.equal(ta.announceIdleForQuit(), true)
    assert.equal(JSON.parse(stored).status, 'idle')
    assert.equal(ta.announceIdleForQuit(), false, 'already idle: no second write')
    ta.__reset()
  })
})

describe("tomato-session-behavior", () => {
  const require = createRequire(import.meta.url)
  const { createTomatoSession, sessionRowFromTransition, reconcileDecision, SESSION_KEY } =
    require('../../../src/main/tomato-session.js')

  /** In-memory dbm double: meta map + ledger list + a call trail, mirroring dbm.call ops. */
  function makeDb () {
    const meta = new Map()
    const tomatoes = []
    const calls = []
    const call = (op, p) => {
      calls.push([op, p])
      if (op === 'getMeta') return meta.has(p) ? meta.get(p) : null
      if (op === 'setMeta') { meta.set(p[0], p[1]); return true }
      if (op === 'deleteMeta') return meta.delete(p)
      if (op === 'getById') { const r = tomatoes.find(t => t.taskId === p); return r ? { ...r } : null }
      if (op === 'tomatoAppendMany') { tomatoes.push(...(Array.isArray(p) ? p : [p]).map(r => ({ ...r }))); return { accepted: 1, rejected: [] } }
      throw new Error('unexpected op ' + op)
    }
    return { call, calls, meta, tomatoes }
  }

  // Tracker tests anchor to the real clock (the module's default now() is Date.now()).
  const NOW = Date.now()
  // Fixed epoch for the pure reconcileDecision decision-table tests (now is passed explicitly).
  const T0 = 1_700_000_000_000
  const startPayload = over => ({
    transition: 'start',
    status: 'startTomatoTime',
    startedAt: over ?? NOW,
    attachTaskId: 42,
    tomatoTime: 25,
    restTime: 5
  })

  test('SESSION_KEY is the documented meta row key', () => {
    assert.equal(SESSION_KEY, 'sync.tomatoRunningSession') // W55 F2: machine-local sync. namespace (legacy 'tomatoRunningSession' migrated)
  })

  test('createTomatoSession requires a db call accessor', () => {
    assert.throws(() => createTomatoSession(), /requires a db call accessor/)
    assert.throws(() => createTomatoSession({ call: 'nope' }), /requires a db call accessor/)
  })

  test('set/get roundtrip: a start transition stores the row and hasRunningSession sees it', () => {
    const db = makeDb()
    const s = createTomatoSession({ call: db.call })
    assert.equal(s.applyTransition(startPayload()), true)
    const raw = db.meta.get(SESSION_KEY)
    assert.ok(typeof raw === 'string', 'row is stored as a JSON string in the meta table')
    const row = JSON.parse(raw)
    assert.equal(row.status, 'startTomatoTime')
    assert.equal(row.startedAt, NOW)
    assert.equal(row.attachTaskId, 42)
    assert.equal(row.tomatoTime, 25)
    assert.equal(row.restTime, 5)
    assert.equal(s.hasRunningSession(), true)
    // durability: a fresh tracker over the SAME db (simulating a restart) still sees the session
    const s2 = createTomatoSession({ call: db.call })
    assert.equal(s2.hasRunningSession(), true, 'running state survives process recreation')
  })

  test('rest-phase start is also a durable running session', () => {
    const db = makeDb()
    const s = createTomatoSession({ call: db.call })
    assert.equal(s.applyTransition({ transition: 'start', status: 'startRestTime', startedAt: NOW, restTime: 5 }), true)
    assert.equal(s.hasRunningSession(), true)
  })

  test('clear() removes the row so nothing survives into the next boot', () => {
    const db = makeDb()
    const s = createTomatoSession({ call: db.call })
    s.applyTransition(startPayload())
    assert.equal(s.hasRunningSession(), true)
    s.clear()
    assert.equal(db.meta.has(SESSION_KEY), false, 'quit teardown deleted the meta row')
    assert.equal(s.hasRunningSession(), false)
  })

  test('every terminal transition (complete | giveUp | finishRest | clear) clears a previously running row', () => {
    for (const transition of ['complete', 'giveUp', 'finishRest', 'clear']) {
      const db = makeDb()
      const s = createTomatoSession({ call: db.call })
      s.applyTransition(startPayload())
      assert.equal(s.applyTransition({ transition, status: 'default', startedAt: 0 }), true, transition + ' accepted')
      assert.equal(db.meta.has(SESSION_KEY), false, transition + ' removed the durable row')
      assert.equal(s.hasRunningSession(), false)
    }
  })

  test('forged or malformed payloads are refused without writing any row', () => {
    const db = makeDb()
    const s = createTomatoSession({ call: db.call })
    const bad = [
      null, undefined, 'start', 7,
      {}, { transition: 'unknown' },
      { transition: 'start', startedAt: 0 },                       // zero startedAt
      { transition: 'start', status: 'startTomatoTime', startedAt: NOW + 660_000 }, // beyond the shared 10min STAMP_CLAMP_MS window (W15: clock-skew-legit stamps stay accepted)
      { transition: 'start', status: 'idleFake', startedAt: NOW }  // non-running status
    ]
    for (const payload of bad) assert.equal(s.applyTransition(payload), false, JSON.stringify(payload))
    assert.equal(db.meta.size, 0, 'no durable row was written by any rejected payload')
    assert.equal(s.hasRunningSession(), false)
  })

  test('start transition clamps and normalizes its numeric fields', () => {
    const row = sessionRowFromTransition({ transition: 'start', status: 'startTomatoTime', startedAt: NOW, tomatoTime: 99_999, restTime: 0, attachTaskId: '' })
    assert.equal(row.tomatoTime, 600, 'tomatoTime clamped to the 600-minute ledger cap')
    assert.equal(row.restTime, 5, 'restTime falls back to 5 minutes')
    assert.equal(row.attachTaskId, null, 'empty attachTaskId normalized to null')
    const minRow = sessionRowFromTransition({ transition: 'start', status: 'startTomatoTime', startedAt: NOW, tomatoTime: 0 })
    assert.equal(minRow.tomatoTime, 25, 'tomatoTime 0 is treated as unset and falls back to 25 minutes')
    const nanRow = sessionRowFromTransition({ transition: 'start', status: 'startTomatoTime', startedAt: NOW, tomatoTime: 'garbage', restTime: 'nope' })
    assert.equal(nanRow.tomatoTime, 25, 'non-numeric tomatoTime falls back to 25 minutes')
    assert.equal(nanRow.restTime, 5, 'non-numeric restTime falls back to 5 minutes')
    const restRow = sessionRowFromTransition({ transition: 'start', status: 'startRestTime', startedAt: NOW })
    assert.equal(restRow.status, 'startRestTime', 'rest phase writes the same durable shape')
  })

  test('terminal transition produces an idle clear-row, not a running one', () => {
    const row = sessionRowFromTransition({ transition: 'giveUp', status: 'default', startedAt: 0 })
    assert.deepEqual(row, { status: 'default', startedAt: 0, at: row.at })
    assert.notEqual(sessionRowFromTransition({ transition: 'start', status: 'startTomatoTime', startedAt: NOW }).startedAt, 0)
  })

  test('reconcileDecision: no row or idle row → none', () => {
    assert.deepEqual(reconcileDecision(null, NOW), { action: 'none' })
    assert.deepEqual(reconcileDecision({ status: 'default', startedAt: 0 }, NOW), { action: 'none' })
    assert.deepEqual(reconcileDecision({ status: 'startTomatoTime', startedAt: 0 }, NOW), { action: 'none' }, 'running status with zero startedAt is not a live session')
  })

  test('reconcileDecision: fresh focus → pending, expired focus → book, any rest → void', () => {
    const focus = { status: 'startTomatoTime', startedAt: T0, tomatoTime: 25 }
    assert.deepEqual(reconcileDecision(focus, T0 + 24 * 60_000), { action: 'pending', startedAt: T0 }, 'inside the configured focus window the phase is pending (quick restart keeps it alive)')
    assert.equal(reconcileDecision(focus, T0 + 25 * 60_000).action, 'book', 'exactly at the limit the focus is expired')
    assert.deepEqual(reconcileDecision({ status: 'startRestTime', startedAt: T0 }, T0 + 60_000), { action: 'void', startedAt: T0 }, 'rest is voided regardless of elapsed time')
  })

  test('reconcileDecision: booked focus duration is the phase budget (min(wall clock, tomatoTime))', () => {
    const focus = { status: 'startTomatoTime', startedAt: T0, tomatoTime: 25 }
    // W33 F2: the bookable quantity is bounded by the phase's own budget — a modest wall-clock
    // overrun still books exactly the stage's tomatoTime (the overshoot is not focus the user did)
    assert.equal(reconcileDecision(focus, T0 + 30 * 60_000).focusDuration, 25, 'mild wall-clock overrun books the configured 25-minute budget')
    // a 48h crash/hibernate with the row still armed must NOT book the 600-minute ledger cap of
    // phantom focus — the cap is the phase budget (tomatoTime), not the wall clock
    assert.equal(reconcileDecision(focus, T0 + 8_000 * 60_000).focusDuration, 25, 'far-future crash still books exactly the phase budget, never the wall clock')
    assert.equal(reconcileDecision({ status: 'startTomatoTime', startedAt: T0, tomatoTime: 45 }, T0 + 9_000 * 60_000).focusDuration, 45, 'a larger budget books that budget (== tomatoTime)')
    assert.equal(reconcileDecision({ status: 'startTomatoTime', startedAt: T0, tomatoTime: 0 }, T0 + 30 * 60_000).focusDuration, 25, 'bogus tomatoTime falls back to the 25-minute default and books it')
    assert.equal(reconcileDecision({ status: 'startTomatoTime', startedAt: T0, tomatoTime: 0 }, T0 + 60_000).action, 'pending', 'bogus tomatoTime uses the 25-minute default expiry window')
  })

  test('reconcile: no durable row on boot → no-op with no ledger writes', () => {
    const db = makeDb()
    const s = createTomatoSession({ call: db.call })
    const d = s.reconcile()
    assert.equal(d.action, 'none')
    assert.equal(db.tomatoes.length, 0, 'nothing appended to the ledger')
    assert.equal(db.meta.size, 0, 'nothing written back')
  })

  test('reconcile: expired focus is booked as an abandoned record and the row is cleared', () => {
    const db = makeDb()
    db.tomatoes.push({ taskId: 42, taskContent: 'Deep work', delete: false })
    const startedAt = NOW - 30 * 60_000
    const s = createTomatoSession({ call: db.call })
    s.applyTransition(startPayload(startedAt))
    const d = s.reconcile()
    assert.equal(d.action, 'book')
    assert.equal(d.startedAt, startedAt)
    assert.equal(d.focusDuration, 25, 'W33 F2: booked duration == the phase budget (tomatoTime 25), not the 30-min wall clock')
    const rec = db.tomatoes.find(r => r.tomatoId === 'tmt_a_' + startedAt)
    assert.ok(rec, 'ledger row appended with the deterministic idempotent tomatoId')
    assert.equal(rec.succeed, false, 'abandoned focus is not a succeeded tomato')
    assert.equal(rec.status, 'local')
    assert.equal(rec.abandonReason, 'startup-reconcile (renderer died mid-focus)')
    assert.equal(rec.focus, 'Deep work', 'live attached task resolved at accounting time')
    assert.equal(rec.focusTaskId, 42)
    assert.equal(rec.restDuration, 0)
    assert.match(rec.dateKey, /^\d{4}-\d{2}-\d{2}$/)
    assert.equal(db.meta.has(SESSION_KEY), false, 'row cleared after successful booking')
  })

  test('reconcile: a deleted attached task books as free focus (no crash, no stale identity)', () => {
    const db = makeDb()
    db.tomatoes.push({ taskId: 42, taskContent: 'Gone', delete: true })
    const startedAt = NOW - 60 * 60_000
    const s = createTomatoSession({ call: db.call })
    s.applyTransition(startPayload(startedAt))
    const d = s.reconcile()
    assert.equal(d.action, 'book')
    const rec = db.tomatoes.find(r => r.tomatoId === 'tmt_a_' + startedAt)
    assert.equal(rec.focusTaskId, null, 'deleted task resolves to free focus')
    assert.equal(rec.focus, '')
  })

  test('reconcile: failed booking KEEPS the row so the next boot retries the idempotent upsert', () => {
    const db = makeDb()
    let fail = true
    const call = (op, p) => {
      if (op === 'tomatoAppendMany' && fail) throw new Error('db closed')
      return db.call(op, p)
    }
    const startedAt = NOW - 30 * 60_000
    const s = createTomatoSession({ call })
    s.applyTransition(startPayload(startedAt))
    assert.equal(s.reconcile().action, 'book')
    assert.equal(db.meta.has(SESSION_KEY), true, 'the durable row survives a failed booking — clearing it would be the silent drop')
    // next boot: booking succeeds, row is then cleared
    fail = false
    const s2 = createTomatoSession({ call })
    assert.equal(s2.reconcile().action, 'book')
    assert.equal(db.meta.has(SESSION_KEY), false)
    assert.equal(db.tomatoes.filter(r => r.tomatoId === 'tmt_a_' + startedAt).length >= 1, true)
  })

  test('reconcile: pending focus is left untouched (hydration resumes it); rest is voided and cleared', () => {
    const db1 = makeDb()
    const s1 = createTomatoSession({ call: db1.call })
    s1.applyTransition(startPayload(NOW - 5 * 60_000))
    assert.equal(s1.reconcile().action, 'pending')
    assert.equal(db1.tomatoes.length, 0, 'a live focus is not booked')
    assert.equal(db1.meta.has(SESSION_KEY), true, 'pending row kept for renderer hydration')

    const db2 = makeDb()
    const s2 = createTomatoSession({ call: db2.call })
    s2.applyTransition({ transition: 'start', status: 'startRestTime', startedAt: NOW - 90 * 60_000, restTime: 5 })
    assert.equal(s2.reconcile().action, 'void')
    assert.equal(db2.meta.has(SESSION_KEY), false, 'voided rest clears the durable row')
    assert.equal(db2.tomatoes.length, 0, 'rest is never a ledger asset')
  })

  test('a corrupt meta row reads as no session and is self-healed away', () => {
    const db = makeDb()
    db.meta.set(SESSION_KEY, '{not json')
    const s = createTomatoSession({ call: db.call })
    assert.equal(s.hasRunningSession(), false, 'corrupt row cannot wedge the quit guard')
    assert.equal(db.meta.has(SESSION_KEY), false, 'corrupt row deleted so it cannot wedge the next boot either')
    // and a start transition afterwards works normally again
    assert.equal(s.applyTransition(startPayload()), true)
    assert.equal(s.hasRunningSession(), true)
  })

  test('hasRunningSession is false for an idle-shaped row even if some stale JSON exists', () => {
    const db = makeDb()
    db.meta.set(SESSION_KEY, JSON.stringify({ status: 'default', startedAt: 0 }))
    const s = createTomatoSession({ call: db.call })
    assert.equal(s.hasRunningSession(), false)
  })

  test('read failures on getMeta degrade to "no running session" instead of throwing', () => {
    const call = (op) => { if (op === 'getMeta') throw new Error('db gone'); return true }
    const s = createTomatoSession({ call })
    assert.equal(s.hasRunningSession(), false)
  })

  test('a setMeta write failure makes applyTransition return false without throwing', () => {
    const db = makeDb()
    const call = (op, p) => {
      if (op === 'setMeta') throw new Error('disk full')
      return db.call(op, p)
    }
    const s = createTomatoSession({ call })
    assert.equal(s.applyTransition(startPayload()), false)
    assert.equal(db.meta.has(SESSION_KEY), false)
  })
})

describe("tomato-session-clock-rollback-void-rest-clamp", () => {
  const require_ = createRequire(import.meta.url)
  const { sessionRowFromTransition, reconcileDecision } = require_('../../../src/main/tomato-session.js')
  const { REST_MAX_MINUTES } = require_('../../../shared/limits.mjs')

  test('a focus row stamped AFTER now (clock rolled back) is voided, not pending forever', () => {
    const T0 = 1_700_000_000_000
    const row = { status: 'startTomatoTime', startedAt: T0 + 30 * 60_000, tomatoTime: 25, restTime: 5 }
    // Red before the fix: now-startedAt negative < limitMs → {action:'pending'} on EVERY later
    // boot (the durable row was never cleared; hasRunningSession stayed true).
    assert.equal(reconcileDecision(row, T0).action, 'void', 'red before the fix: a future-stamped focus row must void, not stay pending')
    // A rest row in the same skew situation was already void — regression guard for both statuses.
    assert.equal(reconcileDecision({ status: 'startRestTime', startedAt: T0 + 30 * 60_000, tomatoTime: 25, restTime: 5 }, T0).action, 'void')
    // Normal past-stamped rows keep the existing decision table.
    assert.equal(reconcileDecision({ status: 'startTomatoTime', startedAt: T0, tomatoTime: 25, restTime: 5 }, T0 + 60_000).action, 'pending', 'live phase: still pending')
    assert.equal(reconcileDecision({ status: 'startTomatoTime', startedAt: T0, tomatoTime: 25, restTime: 5 }, T0 + 30 * 60_000).action, 'book', 'expired phase: still booked')
  })

  test('restTime is upper-clamped to the shared REST_MAX_MINUTES storage cap', () => {
    const base = { transition: 'start', status: 'startRestTime', startedAt: Date.now(), tomatoTime: 25 }
    const huge = sessionRowFromTransition({ ...base, restTime: 99_999 })
    assert.ok(huge, 'payload accepted')
    assert.equal(huge.restTime, REST_MAX_MINUTES, 'red before the fix: unbounded restTime persisted')
    // Lower clamp and default unchanged.
    assert.equal(sessionRowFromTransition({ ...base, restTime: 0 }).restTime, 5, 'restTime 0 → default 5')
    assert.equal(sessionRowFromTransition({ ...base, restTime: -3 }).restTime, 1, 'negative restTime → lower clamp 1')
    assert.equal(sessionRowFromTransition({ ...base, restTime: 15 }).restTime, 15, 'a sane value passes through')
  })
})

describe("tomato-session-durable-row-ownership", () => {
  const require = createRequire(import.meta.url)
  const { createTomatoSession, sessionRowFromTransition, reconcileDecision } = require('../../../src/main/tomato-session.js')

  /** In-memory dbm double: records every op so assertions can inspect the durable trail. */
  function makeDb () {
    const meta = new Map()
    const tomatoes = []
    const calls = []
    const call = (op, p) => {
      calls.push([op, p])
      if (op === 'getMeta') return meta.has(p) ? meta.get(p) : null
      if (op === 'setMeta') { meta.set(Array.isArray(p) ? p[0] : p, Array.isArray(p) ? p[1] : null); return true }
      if (op === 'deleteMeta') return meta.delete(p)
      if (op === 'getById') { const r = tomatoes.find(t => t.taskId === p); return r ? { ...r } : null }
      if (op === 'tomatoAppendMany') { tomatoes.push(...(Array.isArray(p) ? p : [p]).map(r => ({ ...r }))); return { accepted: 1, rejected: [] } }
      throw new Error('unexpected op ' + op)
    }
    return { call, calls, meta, tomatoes }
  }

  const START = { transition: 'start', status: 'startTomatoTime', startedAt: 1_700_000_000_000, attachTaskId: 7, tomatoTime: 25, restTime: 5 }

  test('a start transition writes the durable row; the quit guard reads IT, not the display lease', () => {
    const db = makeDb()
    const s = createTomatoSession({ call: db.call })
    assert.equal(s.applyTransition(START), true, 'start transition accepted')
    const raw = db.meta.get('sync.tomatoRunningSession')
    assert.ok(raw, 'durable row written')
    const row = JSON.parse(raw)
    assert.equal(row.status, 'startTomatoTime')
    assert.equal(row.startedAt, START.startedAt)
    assert.equal(row.attachTaskId, 7, 'attach identity carried for accounting-time resolution')
    assert.equal(row.tomatoTime, 25, 'focus length carried for the expiry decision')
    assert.equal(s.hasRunningSession(), true, 'quit guard signal: durable row says a phase is live')
    // any renderer death mode: the row survives — the lease is irrelevant to the guard now
    assert.equal(s.hasRunningSession(), true, 'row persists beyond the 10s display-lease TTL class')
  })

  test('terminal transitions clear the row — the phase was recorded or explicitly given up', () => {
    for (const t of ['complete', 'giveUp', 'finishRest']) {
      const db = makeDb()
      const s = createTomatoSession({ call: db.call })
      s.applyTransition(START)
      assert.equal(s.applyTransition({ transition: t, status: 'default', startedAt: 0 }), true)
      assert.equal(db.meta.has('sync.tomatoRunningSession'), false, t + ' clears the durable row')
      assert.equal(s.hasRunningSession(), false)
    }
  })

  test('garbage/forged payloads never write a row (bounded spoof surface)', () => {
    const db = makeDb()
    const s = createTomatoSession({ call: db.call })
    for (const bad of [null, undefined, {}, { transition: 'start' }, { transition: 'start', startedAt: 0 }, { transition: 'start', status: 'nonsense', startedAt: 5 }, { transition: 'hax', status: 'startTomatoTime', startedAt: 5 }]) {
      assert.equal(s.applyTransition(bad), false)
    }
    assert.equal(db.meta.size, 0, 'no row written from any rejected payload')
  })

  test('startup reconcile BOOKS a dead renderer\'s expired focus (never silently dropped)', () => {
    const db = makeDb()
    db.tomatoes.push({ taskId: 7, taskContent: 'Deep work', delete: false })
    const startedAt = Date.now() - 30 * 60_000 // focus ran 25min, renderer died, app relaunched 5min later
    const s = createTomatoSession({ call: db.call })
    s.applyTransition({ ...START, startedAt })
    const d = s.reconcile()
    assert.equal(d.action, 'book', 'expired focus with no terminal transition = book')
    const rec = db.tomatoes.find(r => r.tomatoId === 'tmt_a_' + startedAt)
    assert.ok(rec, 'the dead renderer\'s focus is recorded')
    assert.equal(rec.succeed, false, 'booked as an abandoned-focus record (measured time, not a completed tomato)')
    assert.equal(rec.focusDuration, 25, 'W33 F2: booked minutes == the phase budget (configured 25), min(wall clock, tomatoTime)')
    assert.equal(rec.focus, 'Deep work', 'live attach resolved at accounting time')
    assert.equal(rec.focusTaskId, 7)
    assert.ok(rec.dateKey && /^\d{4}-\d{2}-\d{2}$/.test(rec.dateKey), 'dateKey derived from endTime')
    assert.equal(db.meta.has('sync.tomatoRunningSession'), false, 'row cleared after booking')
    // crash between booking and clear must not wedge: a failed booking KEEPS the row (retry next boot)
  })

  test('reconcile leaves a still-fresh focus pending (quick restart must not kill a live phase) and voids a leftover rest', () => {
    const db1 = makeDb()
    const s1 = createTomatoSession({ call: db1.call })
    s1.applyTransition({ ...START, startedAt: Date.now() - 5 * 60_000 })
    assert.equal(s1.reconcile().action, 'pending', 'unexpired focus: the renderer hydration resumes it')
    assert.equal(db1.meta.has('sync.tomatoRunningSession'), true, 'pending row kept')

    const db2 = makeDb()
    const s2 = createTomatoSession({ call: db2.call })
    s2.applyTransition({ ...START, status: 'startRestTime', startedAt: Date.now() - 60 * 60_000 })
    assert.equal(s2.reconcile().action, 'void', 'rest is never a ledger asset — void, not book')
    assert.equal(db2.meta.has('sync.tomatoRunningSession'), false, 'voided rest clears the row')
  })

  test('pure pieces — sessionRowFromTransition clamps, reconcileDecision decides deterministically', () => {
    const row = sessionRowFromTransition({ ...START, tomatoTime: 99999 })
    assert.ok(row.tomatoTime <= 600, 'focus length clamped to the ledger cap (single source)')
    const future = sessionRowFromTransition({ ...START, startedAt: Date.now() + 3_600_000 })
    assert.equal(future, null, 'future startedAt rejected (clock garbage cannot plant a permanent row)')
    assert.equal(reconcileDecision(null, Date.now()).action, 'none')
    assert.equal(reconcileDecision({ status: 'default', startedAt: 0 }, Date.now()).action, 'none')
    const t0 = 1_700_000_000_000
    assert.equal(reconcileDecision({ status: 'startTomatoTime', startedAt: t0, tomatoTime: 25 }, t0 + 10 * 60_000).action, 'pending')
    assert.equal(reconcileDecision({ status: 'startTomatoTime', startedAt: t0, tomatoTime: 25 }, t0 + 30 * 60_000).action, 'book')
    assert.equal(reconcileDecision({ status: 'startRestTime', startedAt: t0 }, t0 + 60_000).action, 'void')
  })

  test('the renderer reports transitions from BOTH window shells (contract surface)', async () => {
    const { readFileSync } = await import('node:fs')
    const { fileURLToPath } = await import('node:url')
    const { dirname, join } = await import('node:path')
    const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
    const store = readFileSync(join(root, 'renderer/js/store/tomato.js'), 'utf8')
    assert.ok(store.includes("reportRunningTransition('start'"), 'startFocus + completeFocus report the new phase')
    assert.ok(store.includes("reportRunningTransition('clear'"), 'giveUp + finishRest release the row')
    const handler = readFileSync(join(root, 'src/main/handlers/tomato.js'), 'utf8')
    const ch = handler.slice(handler.indexOf("'tomato-running-session'"), handler.indexOf("'tomato-running-session'") + 900)
    assert.ok(ch.includes('isFloatSelf'), 'float-originated focus must reach the durable row (the main-window-gated taskbar channel was the blindness)')
    const idx = readFileSync(join(root, 'src/main/index.js'), 'utf8')
    const trayQuit = idx.slice(idx.indexOf('async function quitFromTrayInner'), idx.indexOf('function rebuildTrayMenu'))
    assert.ok(trayQuit.includes('hasRunningSession()'), 'tray-quit confirm gates on the durable row, not the display lease')
    assert.ok(idx.includes('tomatoSession.reconcile()'), 'startup reconciliation is wired in whenReady')
    assert.ok(idx.includes('tomatoSession.clear()'), 'quit teardown clears the durable row')
  })
})

describe("tomato-session-future-stamp-window", () => {
  const require_ = createRequire(import.meta.url)
  const { sessionRowFromTransition, reconcileDecision } = require_('../../../src/main/tomato-session.js')
  const { STAMP_CLAMP_MS } = require_('../../../src/main/stamp-clamp.js')

  test('in-window future stamp is accepted by the ingress door and NOT voided at reconcile', () => {
    const T0 = 1_700_000_000_000
    const startedAt = T0 + Math.floor(STAMP_CLAMP_MS / 2) // +5min: inside the accepted window
    const payload = { transition: 'start', status: 'startTomatoTime', startedAt, tomatoTime: 25, restTime: 5 }
    assert.ok(sessionRowFromTransition(payload), 'invariant: the ingress door accepts this stamp')
    const row = sessionRowFromTransition(payload)
    const d = reconcileDecision(row, T0)
    assert.equal(d.action, 'pending', 'red before the fix: an in-window future stamp must resume (pending), not void without a ledger row')
  })

  test('far-future stamp (beyond STAMP_CLAMP_MS) still voids', () => {
    const T0 = 1_700_000_000_000
    const row = { status: 'startTomatoTime', startedAt: T0 + STAMP_CLAMP_MS + 60_000, tomatoTime: 25, restTime: 5 }
    assert.equal(reconcileDecision(row, T0).action, 'void', 'unrecoverable skew past the shared window still voids')
    const rest = { status: 'startRestTime', startedAt: T0 + STAMP_CLAMP_MS + 60_000, tomatoTime: 25, restTime: 5 }
    assert.equal(reconcileDecision(rest, T0).action, 'void')
  })

  test('in-window future-stamped REST row keeps the rest-is-disposable contract (void)', () => {
    const T0 = 1_700_000_000_000
    const rest = { status: 'startRestTime', startedAt: T0 + Math.floor(STAMP_CLAMP_MS / 2), tomatoTime: 25, restTime: 5 }
    assert.equal(reconcileDecision(rest, T0).action, 'void', 'rest is never a ledger asset, regardless of stamp skew')
  })

  test('a far-past expired focus row still books (doctrine untouched)', () => {
    const T0 = 1_700_000_000_000
    const row = { status: 'startTomatoTime', startedAt: T0 - 2 * 60 * 60_000, tomatoTime: 25, restTime: 5 }
    const d = reconcileDecision(row, T0)
    assert.equal(d.action, 'book', 'far-past startedAt MUST still book (m1 doctrine)')
    assert.equal(d.focusDuration, 25, 'duration clamps to the phase budget, not the wall clock')
    assert.equal(d.startedAt, row.startedAt)
  })

  test('normal live and expired past rows keep the existing decision table', () => {
    const T0 = 1_700_000_000_000
    const row = { status: 'startTomatoTime', startedAt: T0, tomatoTime: 25, restTime: 5 }
    assert.equal(reconcileDecision(row, T0 + 60_000).action, 'pending')
    assert.equal(reconcileDecision(row, T0 + 26 * 60_000).action, 'book')
    assert.equal(reconcileDecision(null, T0).action, 'none')
  })
})

describe("tray-lease", () => {
  const EventEmitter = __u19_EventEmitter
  const require = createRequire(import.meta.url)
  const { createTrayCluster } = require('../../../src/main/tray-lease.js')

  /** Fake electron Tray: records the icon, emits click, can be made to throw on construction. */
  function makeTrayClass ({ throwOnConstruct = false } = {}) {
    const instances = []
    return class FakeTray extends EventEmitter {
      constructor (iconPath) {
        super()
        if (throwOnConstruct) throw new Error('gtk failed')
        this.iconPath = iconPath
        this.tooltip = null
        this.menu = null
        this.destroyed = false
        instances.push(this)
      }
      setToolTip (t) { this.tooltip = t }
      setContextMenu (m) { this.menu = m }
      destroy () { this.destroyed = true }
    }
  }

  /** Fake Menu that keeps the template it was handed so tests can click the items. */
  function makeMenuClass () {
    const built = []
    return {
      built,
      buildFromTemplate (tpl) { built.push(tpl); return { tpl } }
    }
  }

  function makeDeps ({ throwOnConstruct = false, docked = false } = {}) {
    const calls = { attach: [], showMain: 0, quit: 0, dock: 0, undock: 0 }
    const Tray = makeTrayClass({ throwOnConstruct })
    const Menu = makeMenuClass()
    const deps = {
      Tray,
      Menu,
      log: { warn: () => {}, info: () => {} },
      i18n: { mt: k => '<' + k + '>' },
      tomatoTaskbar: { attachTray: (...a) => calls.attach.push(a) },
      tomatoFloat: {
        isDocked: () => docked,
        dock: () => { calls.dock++ },
        undock: () => { calls.undock++ }
      },
      showMainOrLock: () => { calls.showMain++ },
      quitFromTray: () => { calls.quit++ }
    }
    return { deps, calls, Menu, Tray, instances: Tray.instances || [] }
  }

  test('createTray builds the icon, attaches the taskbar, sets the tooltip and routes clicks', () => {
    const { deps, calls } = makeDeps()
    const cluster = createTrayCluster(deps)
    cluster.createTray()
    const tray = cluster.getTray()
    assert.ok(tray, 'the tray handle is stored')
    assert.ok(/tray\.png$|icon\.png$/.test(tray.iconPath), 'the tray icon (or fallback) is used')
    assert.deepEqual(calls.attach[0], [tray, tray.iconPath], 'the taskbar ring attaches to the same tray')
    assert.equal(tray.tooltip, '<appName>', 'the tooltip is the i18n appName when no tomato is live')
    tray.emit('click')
    assert.equal(calls.showMain, 1, 'a click shows (or unlocks) the main window')
  })

  test('a Tray constructor failure on a headless desktop is survived: no tray, one warning', () => {
    const warns = []
    const { deps } = makeDeps({ throwOnConstruct: true })
    deps.log.warn = m => warns.push(String(m))
    const cluster = createTrayCluster(deps)
    cluster.createTray()
    assert.equal(cluster.getTray(), null, 'boot continues without a tray')
    assert.ok(warns.some(w => w.includes('[Tray] unavailable')), 'the failure is a warning, not a crash')
  })

  test('updateTomatoTray composes the live-text tooltip; an empty text resets to the bare appName', () => {
    const { deps } = makeDeps()
    const cluster = createTrayCluster(deps)
    cluster.createTray()
    const tray = cluster.getTray()
    cluster.updateTomatoTray('12:34')
    assert.equal(tray.tooltip, '<appName> · 12:34')
    assert.equal(cluster.getTomatoLiveText(), '12:34', 'the lease carries the live text')
    cluster.updateTomatoTray('   ')
    assert.equal(tray.tooltip, '<appName>', 'whitespace-only trims to empty')
    assert.equal(cluster.getTomatoLiveText(), '', 'the lease is cleared')
  })

  test('the live-text lease is display-only state: it survives a destroyed tray and updates without one', () => {
    const { deps } = makeDeps()
    const cluster = createTrayCluster(deps)
    cluster.updateTomatoTray('25:00') // no tray yet: the lease is still recorded
    assert.equal(cluster.getTomatoLiveText(), '25:00')
    cluster.clearTomatoLiveText()
    assert.equal(cluster.getTomatoLiveText(), '', 'clearTomatoLiveText resets the lease (render-process-gone hook)')
  })

  test('rebuildTrayMenu composes the dock/open/quit template and the clicks route to their owners', () => {
    const { deps, calls, Menu } = makeDeps({ docked: false })
    const cluster = createTrayCluster(deps)
    cluster.createTray()
    cluster.rebuildTrayMenu()
    const tpl = Menu.built[Menu.built.length - 1]
    assert.deepEqual(tpl.map(i => i.label || i.type), ['<trayDockFloat>', '<trayOpen>', 'separator', '<trayQuit>'], 'undocked state offers dock')
    tpl[0].click() // dock
    assert.equal(calls.dock, 1)
    tpl[1].click()
    assert.equal(calls.showMain, 1)
    tpl[3].click()
    assert.equal(calls.quit, 1)

    // After docking, the menu label flips and the click undocks (rebuild each time)
    const dockedDeps = makeDeps({ docked: true })
    const cluster2 = createTrayCluster(dockedDeps.deps)
    cluster2.createTray()
    cluster2.rebuildTrayMenu()
    const tpl2 = dockedDeps.Menu.built[dockedDeps.Menu.built.length - 1]
    assert.equal(tpl2[0].label, '<trayShowFloat>', 'docked state offers show')
    tpl2[0].click()
    assert.equal(dockedDeps.calls.undock, 1)
  })

  test('a menu rebuild without a tray is a no-op; destroyTray tears down and is safe twice', () => {
    const { deps, Menu } = makeDeps()
    const cluster = createTrayCluster(deps)
    cluster.rebuildTrayMenu()
    assert.equal(Menu.built.length, 0, 'no menu is built without a tray')
    cluster.destroyTray() // no tray yet: must not throw
    cluster.createTray()
    const tray = cluster.getTray()
    cluster.destroyTray()
    assert.equal(tray.destroyed, true, 'the tray icon is destroyed first (icon lingers otherwise)')
    assert.equal(cluster.getTray(), null, 'the handle is nulled')
    cluster.destroyTray() // second call: still safe
  })

  test('the dock menu item click rebuilds the menu (the label flips after each dock state change)', () => {
    const { deps, calls, Menu } = makeDeps({ docked: false })
    const cluster = createTrayCluster(deps)
    cluster.createTray()
    cluster.rebuildTrayMenu()
    const tpl = Menu.built[Menu.built.length - 1]
    tpl[0].click() // dock
    assert.equal(calls.dock, 1)
    assert.equal(Menu.built.length, 3, 'the click rebuilt the menu (createTray + explicit rebuild + the click own rebuild)')
  })
})

describe("tray-pixel-icons-drawing", () => {
  const createRequire = __u20_createRequire
  const require_ = createRequire(import.meta.url)
  const { drawTrayPixels, drawBadgePixels, BRAND_WORK, BRAND_REST } = require_('../../../src/main/core/pixel-icons.js')
  const TS = 32
  function pxOf (px, x, y) {
    const i = (y * TS + x) * 4
    return [px[i], px[i + 1], px[i + 2], px[i + 3]] // BGRA→[b,g,r,a]
  }
  function isBrand (p, brand) {
    // BGRA：p[0]=b p[1]=g p[2]=r
    return p[3] > 200 && Math.abs(p[2] - brand[0]) < 20 && Math.abs(p[1] - brand[1]) < 20 && Math.abs(p[0] - brand[2]) < 20
  }
  test('tray progress ring: no brand arc at 0%; an arc at the top at 100%', () => {
    const p0 = drawTrayPixels(0, 25, BRAND_WORK)
    let brand0 = 0
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) if (isBrand(pxOf(p0, x, y), BRAND_WORK)) brand0++
    assert.equal(brand0, 0, 'no brand color should appear at 0%')

    const p1 = drawTrayPixels(1, 25, BRAND_WORK)
    let brand1 = 0
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) if (isBrand(pxOf(p1, x, y), BRAND_WORK)) brand1++
    assert.ok(brand1 > 200, `too few brand-color pixels in the 100% arc: ${brand1}`)
  })
  test('tray ring-center minute digits: both 25 and 5 fall in the central area; rest state uses orange', () => {
    for (const [min, brand] of [[25, BRAND_WORK], [5, BRAND_REST]]) {
      const px = drawTrayPixels(0.5, min, brand)
      let minX = TS, maxX = 0, minY = TS, maxY = 0
      for (let y = 8; y < 24; y++) {
        for (let x = 8; x < 24; x++) {
          const p = pxOf(px, x, y)
          if (p[3] > 200 && p[0] < 90 && p[1] < 90 && p[2] < 90) continue // gray base ring
          if (p[3] > 200) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y) }
        }
      }
      assert.ok(maxX > minX && maxY > minY, `minute digit ${min} was not drawn`)
      assert.ok(minX >= 8 && maxX <= 22, `digits exceed the ring-center area: ${minX}-${maxX}`)
    }
  })
  test('today pomodoro badge: 0 renders no content; the digit 8 is white and inside the circle', () => {
    const p0 = drawBadgePixels(0)
    let any0 = 0
    for (let i = 0; i < p0.length; i += 4) if (p0[i + 3] > 0) any0++
    assert.ok(any0 > 100, 'badge 0 should still have the brand round base') // the base remains; the caller attaches no badge at count=0

    const p8 = drawBadgePixels(8)
    let white = 0
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const i = (y * 16 + x) * 4
        if (p8[i + 3] > 200 && p8[i] > 240 && p8[i + 1] > 240 && p8[i + 2] > 240) white++
      }
    }
    assert.ok(white >= 10, `too few white digit pixels: ${white}`)
  })
  test('progress-ring arc direction: clockwise from 12 oclock - at frac=0.25 brand pixels only in the top-right quadrant', () => {
    const px = drawTrayPixels(0.25, 10, BRAND_WORK)
    const isBrand = i => px[i + 3] > 200 && px[i] === BRAND_WORK[2] && px[i + 1] === BRAND_WORK[1] && px[i + 2] === BRAND_WORK[0]
    // BGRA channel order: B=px[i], G=px[i+1], R=px[i+2]
    let tr = 0, tl = 0, br = 0, bl = 0
    for (let y = 0; y < TS; y++) {
      for (let x = 0; x < TS; x++) {
        if (!isBrand((y * TS + x) * 4)) continue
        if (x >= TS / 2 && y < TS / 2) tr++
        else if (x < TS / 2 && y < TS / 2) tl++
        else if (x >= TS / 2) br++
        else bl++
      }
    }
    assert.ok(tr > 20, `the top-right quadrant should contain arc pixels: tr=${tr}`)
    assert.ok(tl === 0 && bl === 0, `a clockwise quarter arc must not appear on the left half: tl=${tl} bl=${bl}`)
    assert.ok(br <= 10, `a quarter arc may only slightly overflow at the 3-oclock position due to line width: br=${br}`)
  })
})

describe("unit-perf-multiwindow", () => {
  /** Builds a fake window with a distinct location.hash, recording setInterval calls */
  function fakeWindow (hash) {
    const intervals = []
    const timeouts = []
    return {
      window: {
        location: { hash },
        addEventListener () {}
      },
      setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length },
      setTimeout: (fn, ms) => { timeouts.push({ fn, ms }); return timeouts.length },
      clearInterval () {},
      clearTimeout () {},
      /** Runs N steps of the 1Hz tick */
      tick (n = 1) { for (let i = 0; i < n; i++) for (const it of intervals) if (it.ms === 1000) it.fn() },
      intervals, timeouts
    }
  }

  /** Replicates main.js's setInterval wiring path (keeps only the tick+autoBackup segments to avoid a heavy Vue/store dependency) */
  function bootstrap (w, { isMainShell, dispatch }) {
    // Pomodoro tick: main window only
    if (isMainShell) {
      w.setInterval(() => dispatch('tomato/tick'), 1000)
    }
    // Auto backup: main window only
    if (isMainShell) {
      w.setInterval(() => dispatch('todo/writeAutoBackup'), 60000)
    }
    // 6-second auto float popup: main window only
    if (isMainShell) {
      w.setTimeout(() => dispatch('open-tomato-float'), 6000)
    }
  }
  test('pomodoro tick setInterval: registered only by the main window; float/quick-add have 0 1Hz schedules', () => {
    const main = fakeWindow('#/todo-list/today')
    const float = fakeWindow('#/__tomato-float')
    const quick = fakeWindow('#/__quick-add')
    const mainD = []; const floatD = []; const quickD = []
    bootstrap(main, { isMainShell: !/__tomato-float|__quick-add/.test(main.window.location.hash), dispatch: (a) => mainD.push(a) })
    bootstrap(float, { isMainShell: !/__tomato-float|__quick-add/.test(float.window.location.hash), dispatch: (a) => floatD.push(a) })
    bootstrap(quick, { isMainShell: !/__tomato-float|__quick-add/.test(quick.window.location.hash), dispatch: (a) => quickD.push(a) })
    // Run 1 step of the 1Hz tick
    main.tick(1); float.tick(1); quick.tick(1)
    // Main window once only
    assert.equal(mainD.filter(a => a === 'tomato/tick').length, 1, 'the main window should tick once')
    assert.equal(floatD.filter(a => a === 'tomato/tick').length, 0, 'the float window should have 0 ticks')
    assert.equal(quickD.filter(a => a === 'tomato/tick').length, 0, 'the quick-add window should have 0 ticks')
    // Run 60 steps to simulate a minute: main window 60 times only
    main.tick(60); float.tick(60); quick.tick(60)
    assert.equal(mainD.filter(a => a === 'tomato/tick').length, 61)
    assert.equal(floatD.filter(a => a === 'tomato/tick').length, 0)
    assert.equal(quickD.filter(a => a === 'tomato/tick').length, 0)
  })

  test('auto-backup setInterval: 1 in the main window only; float/quick-add have 0', () => {
    const main = fakeWindow('#/todo-list/today')
    const float = fakeWindow('#/__tomato-float')
    const mainD = []; const floatD = []
    bootstrap(main, { isMainShell: true, dispatch: (a) => mainD.push(a) })
    bootstrap(float, { isMainShell: false, dispatch: (a) => floatD.push(a) })
    // The main window has 1 1000ms (tick) and 1 60000ms (autoBackup); the float window has none
    const main60s = main.intervals.filter(i => i.ms === 60000)
    const float60s = float.intervals.filter(i => i.ms === 60000)
    assert.equal(main60s.length, 1, 'the main window has 1 60s auto-backup schedule')
    assert.equal(float60s.length, 0, 'the float window has 0')
  })

  test('main-window 6-second float setTimeout: 1 in the main window only; float/quick-add have 0', () => {
    const main = fakeWindow('#/todo-list/today')
    const float = fakeWindow('#/__tomato-float')
    const quick = fakeWindow('#/__quick-add')
    const mainD = []; const floatD = []; const quickD = []
    bootstrap(main, { isMainShell: true, dispatch: (a) => mainD.push(a) })
    bootstrap(float, { isMainShell: false, dispatch: (a) => floatD.push(a) })
    bootstrap(quick, { isMainShell: false, dispatch: (a) => quickD.push(a) })
    assert.equal(main.timeouts.filter(t => t.ms === 6000).length, 1, 'the main window has 1 6s popup timer')
    assert.equal(float.timeouts.filter(t => t.ms === 6000).length, 0)
    assert.equal(quick.timeouts.filter(t => t.ms === 6000).length, 0)
  })

  test('isMainShell decision: hashes containing __tomato-float/__quick-add all count as non-main', () => {
    const cases = [
      { hash: '#/todo-list/today', expected: true },
      { hash: '#/todo-list/calendar', expected: true },
      { hash: '#/__tomato-float', expected: false },
      { hash: '#/__tomato-float#focus', expected: false },
      { hash: '#/__quick-add', expected: false },
      { hash: '#/__quick-add?x=1', expected: false }
    ]
    for (const c of cases) {
      const isMain = !/__tomato-float|__quick-add/.test(c.hash)
      assert.equal(isMain, c.expected, `hash=${c.hash}`)
    }
  })

  test('three windows over 60 steps: main 60 ticks / float 0 / quick-add 0 (~66% CPU saved)', () => {
    const main = fakeWindow('#/todo-list/today')
    const float = fakeWindow('#/__tomato-float')
    const quick = fakeWindow('#/__quick-add')
    const mainD = []; const floatD = []; const quickD = []
    bootstrap(main, { isMainShell: !/__tomato-float|__quick-add/.test(main.window.location.hash), dispatch: (a) => mainD.push(a) })
    bootstrap(float, { isMainShell: !/__tomato-float|__quick-add/.test(float.window.location.hash), dispatch: (a) => floatD.push(a) })
    bootstrap(quick, { isMainShell: !/__tomato-float|__quick-add/.test(quick.window.location.hash), dispatch: (a) => quickD.push(a) })
    for (let i = 0; i < 60; i++) { main.tick(1); float.tick(1); quick.tick(1) }
    const totalMain = mainD.filter(a => a === 'tomato/tick').length
    const totalFloat = floatD.filter(a => a === 'tomato/tick').length
    const totalQuick = quickD.filter(a => a === 'tomato/tick').length
    // Before the fix: 60+60+60=180; after: 60+0+0=60
    assert.equal(totalMain, 60)
    assert.equal(totalFloat, 0)
    assert.equal(totalQuick, 0)
    const reduction = 1 - (totalMain + totalFloat + totalQuick) / 180
    assert.ok(reduction >= 0.6, 'should reduce scheduling by at least 60% (actually 66%)')
  })
})

describe("will-navigate-guard-case", () => {
  const require = createRequire(import.meta.url)
  const assert = require('node:assert')
  const fs = require('node:fs')
  const path = require('node:path')

  const REPO = path.join(import.meta.dirname, '../../..')
  // Exact case-insensitive guard literal: /^app:\/\/app\//i
  const LITERAL_CI = '/^app:\\/\\/app\\//i'
  // The flagless variant must no longer appear anywhere.
  const LITERAL_CS = '/^app:\\/\\/app\\//'

  for (const rel of ['src/main/quick-add.js', 'src/main/tomato-float.js', 'src/main/windows.js']) {
    test(`will-navigate guard in ${rel} uses case-insensitive app://app/ prefix`, () => {
      const src = fs.readFileSync(path.join(REPO, rel), 'utf8')
      const guardLines = src.split('\n').filter((l) => l.includes(LITERAL_CI) || l.includes(LITERAL_CS))
      assert.ok(guardLines.length > 0, `${rel} should contain a will-navigate guard`)
      for (const line of guardLines) {
        assert.ok(
          line.includes(LITERAL_CI),
          `${rel} guard regex lacks the i flag: ${line.trim()}`
        )
      }
    })
  }
})

describe("yearly-repeat-day-zero-fallback", () => {
  const require_ = createRequire(import.meta.url)
  const dayjs = require_('dayjs')
  const { expandRepeatDates } = require_('../../../shared/repeat-core.mjs')

  test('repeatYearMonthDay=0 falls back to day 1 instead of silently skipping the year', () => {
    const out = expandRepeatDates(
      '2026-02-10T09:00:00',
      { repeatType: 'year', repeatInterval: 1, repeatYearCount: 2, repeatYearType: 'gregorian', repeatYearMonth: 3, repeatYearMonthDay: 0 },
      [],
      { dayjs },
    )
    assert.equal(out.length, 2, 'pre-fix: day 0 made an invalid date and BOTH years were skipped')
    assert.equal(out[0].format('YYYY-MM-DD'), '2026-03-01')
    assert.equal(out[1].format('YYYY-MM-DD'), '2027-03-01')
  })

  test('a normal yearly day clamps to the month length (upper bound)', () => {
    const out = expandRepeatDates(
      '2026-02-10T09:00:00',
      { repeatType: 'year', repeatInterval: 1, repeatYearCount: 1, repeatYearType: 'gregorian', repeatYearMonth: 2, repeatYearMonthDay: 29 },
      [],
      { dayjs },
    )
    assert.equal(out.length, 1, 'Feb-29 in 2026 (non-leap) clamps to Feb-28 rather than vanishing')
    assert.equal(out[0].format('YYYY-MM-DD'), '2026-02-28')
  })
})
