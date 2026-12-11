// Consolidated unit suite (main, 25 pure modules).
import { describe, test } from 'vitest'
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { createRequire as __u2_createRequire } from "module"
import { createRequire as __u9_createRequire } from "module"
import { Worker as __u10_Worker } from "worker_threads"
import { createRequire as __u10_createRequire } from "module"
import { readAnchor as __u12_readAnchor } from "../../support/source-anchors.mjs"
import { readFileSync as __u14_readFileSync } from "node:fs"
import { join as __u14_join, dirname as __u14_dirname } from "node:path"
import { mkdtempSync as __u15_mkdtempSync, writeFileSync as __u15_writeFileSync, mkdirSync as __u15_mkdirSync, rmSync as __u15_rmSync, readdirSync as __u15_readdirSync, readFileSync as __u15_readFileSync } from "node:fs"
import { tmpdir as __u15_tmpdir } from "node:os"
import { join as __u15_join } from "node:path"
import { scrubMilestoneBlob as __u21_scrubMilestoneBlob } from "../../../shared/milestone-gc.mjs"
import __u24_dayjs from "dayjs"
import __u24_isoWeek from "dayjs/plugin/isoWeek.js"
import { parseDateCore as __u24_parseDateCore, parseChineseNaturalDate as __u24_parseChineseNaturalDate, peelEnglishTime as __u24_peelEnglishTime } from "../../../shared/nl-date-core.mjs"

describe("ext-watch-quit-gate", () => {
  const require_ = createRequire(import.meta.url)
  const gate = require_('../../../src/main/ext-watch-gate.js')

  test('gate: ticks poll freely until will-quit arms the gate, then every tick is a no-op', () => {
    gate.__reset()
    assert.equal(gate.canPoll(), true, 'normal operation: the poll runs')
    assert.equal(gate.isArmed(), false)
    gate.arm() // what index.js will-quit does, before the flush window opens
    assert.equal(gate.canPoll(), false, 'THE FIX: inside the quit flush window no tick may proceed')
    assert.equal(gate.canPoll(), false, 'still gated on later ticks (incl. one already-scheduled tick after unwatch)')
    gate.__reset()
    assert.equal(gate.canPoll(), true, 'reset restores polling (test hygiene)')
  })

  test('wiring: the watcher consults the gate at the single onChange entry and index.js arms it at will-quit entry', () => {
    const src = fs.readFileSync(new URL('../../../src/main/external-db-watch.js', import.meta.url), 'utf8')
    const onChangeIdx = src.indexOf('const onChange = () => {')
    assert.ok(onChangeIdx > 0, 'onChange found')
    const onChangeBody = src.slice(onChangeIdx, src.indexOf('fs.watchFile(dbFile', onChangeIdx))
    assert.ok(onChangeBody.includes('extWatchGate.canPoll()'),
      'onChange must early-return on the quit gate BEFORE any readWatchMtime/dbm.call/send')
    assert.ok(onChangeBody.indexOf('extWatchGate.canPoll()') < onChangeBody.indexOf('readWatchMtime()'),
      'the gate is the FIRST thing the tick checks (no reads happen when gated)')
    const mainSrc = fs.readFileSync(new URL('../../../src/main/index.js', import.meta.url), 'utf8')
    const quitIdx = mainSrc.indexOf('quitting = true')
    assert.ok(quitIdx > 0)
    const quitBlock = mainSrc.slice(quitIdx, quitIdx + 200)
    assert.ok(quitBlock.includes('extWatchGate.arm()'),
      'the gate is armed at will-quit entry, before the 500ms-2s flush window opens')
  })

  test('stopDbWatch clears the pending debounce kick, and the kick flush body is gate-checked', () => {
    const src = fs.readFileSync(new URL('../../../src/main/external-db-watch.js', import.meta.url), 'utf8')
    // (a) stopDbWatch must clearTimeout(debounce) BEFORE releasing the poll timers — a kick
    // scheduled within the 150ms debounce window must not fire against the closed DB handle.
    const stopIdx = src.indexOf('stopDbWatch = () => {')
    assert.ok(stopIdx > 0, 'stopDbWatch found')
    const stopBody = src.slice(stopIdx, src.indexOf('}', src.indexOf('resyncDbWatch = null', stopIdx)))
    assert.ok(stopBody.includes('clearTimeout(debounce)'),
      'THE FIX: stopDbWatch clears the pending debounce kick before closing down the poll')
    assert.ok(stopBody.indexOf('clearTimeout(debounce)') < stopBody.indexOf('unwatchFile'),
      'the debounce clear happens with the teardown (first thing stopDbWatch does)')
    // (b) the kick callback's flush body must re-check the gate: a timer armed just before the
    // quit chain arms the gate fires INSIDE the flush window, where its forwardTomatoCmd/dbm.call
    // would consume a CLI slot whose write lands after dbm.close().
    const kickIdx = src.indexOf('debounce = setTimeout(() => {')
    assert.ok(kickIdx > 0, 'kick debounce timer found')
    const kickBody = src.slice(kickIdx, src.indexOf("}, 150)", kickIdx))
    assert.ok(kickBody.includes('extWatchGate.canPoll()'),
      'THE FIX: the kick flush body is gated by extWatchGate.canPoll()')
    assert.ok(kickBody.indexOf('extWatchGate.canPoll()') < kickBody.indexOf("scheduler.reloadAll"),
      'the gate check runs BEFORE any dbm.call (scheduler.reloadAll / forwardTomatoCmd)')
  })
})

describe("extwatch-cli-settings-no-window-rollback", () => {
  const require_ = createRequire(import.meta.url)
  const { createExternalDbWatch } = require_('../../../src/main/external-db-watch.js')
  const fixUtil = require_('../../../src/main/fix-util.js')

  function makeWatcher ({ meta, getMainWindow, windows }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w26-watch-'))
    const deps = {
      app: { getPath: () => dir },
      log: { warn: () => {}, info: () => {}, error: () => {} },
      dbm: {
        call: (op, p) => {
          if (op === 'getMeta') return Object.prototype.hasOwnProperty.call(meta, p) ? meta[p] : null
          if (op === 'settingsRowsMaxUpdated') return 0
          return null
        }
      },
      fixUtil,
      extWatchGate: { canPoll: () => true },
      nextWatchBaseline: (cur, read) => { const m = read(); return m == null ? cur : m },
      scheduler: { reloadAll: () => {} },
      getMainWindow,
      isLocked: () => false,
      dbApi: () => ({}),
      broadcastTodosChanged: () => {},
      broadcastTomatoRecordsChanged: () => {},
      BrowserWindow: { getAllWindows: () => windows() }
    }
    const api = createExternalDbWatch(deps)
    api.watchDbForExternalWrites()
    return { api, cleanup: () => { api.stopForQuit(); fs.rmSync(dir, { recursive: true, force: true }) } }
  }

  test('a CLI settings change with NO main window is not consumed — the window rebuild gets it on the next tick', () => {
    const meta = { 'db.settingsState': JSON.stringify({ _savedAt: 1000, themeMode: 'dark' }) }
    let win = null
    const sent = []
    const mkWin = () => ({ isDestroyed: () => false, webContents: { send: (...a) => sent.push(a) } })
    const { api, cleanup } = makeWatcher({
      meta,
      getMainWindow: () => win,
      windows: () => (win ? [win] : [])
    })
    try {
      // CLI writes settings while the main window is destroyed (tray quit-mode): blob _savedAt moves.
      meta['db.settingsState'] = JSON.stringify({ _savedAt: 2000, themeMode: 'dark', locale: 'en' })
      api.__pollTickForTests()
      assert.equal(sent.length, 0, 'no window: nothing pushed yet')
      // Window is rebuilt afterwards; the blob is UNCHANGED. Red before the fix: the watermark had
      // already been consumed to 2000, so no tick ever pushed and the rebuilt window kept the old
      // settings forever.
      win = mkWin()
      api.__pollTickForTests()
      assert.equal(sent.length, 1, 'red before the fix: the deferred change must hot-apply after the window recovers')
      const [channel, patch, originSavedAt] = sent[0]
      assert.equal(channel, 'external-settings-changed')
      assert.equal(patch.locale, 'en', 'the patch carries the CLI change')
      assert.equal(originSavedAt, 2000, 'the blob stamp rides as the origin marker')
    } finally { cleanup() }
  })

  test('with a window present the push is immediate and the watermark advances exactly once (echo guard intact)', () => {
    const meta = { 'db.settingsState': JSON.stringify({ _savedAt: 1000, themeMode: 'dark' }) }
    const win = { isDestroyed: () => false, webContents: { send: () => {} } }
    const sent = []
    const realWin = { isDestroyed: () => false, webContents: { send: (...a) => sent.push(a) } }
    const { api, cleanup } = makeWatcher({
      meta,
      getMainWindow: () => win,
      windows: () => [realWin]
    })
    try {
      meta['db.settingsState'] = JSON.stringify({ _savedAt: 3000, themeMode: 'dark', locale: 'jp' })
      api.__pollTickForTests()
      assert.equal(sent.length, 1, 'window present: change pushed immediately')
      // Same blob again (unchanged): the advanced watermark must not re-push (existing echo guard).
      api.__pollTickForTests()
      assert.equal(sent.length, 1, 'unchanged blob: no re-push')
    } finally { cleanup() }
  })
})

describe("filter-upsert-many-guard-introspection", () => {
  const createRequire = __u2_createRequire
  const ROOT = path.resolve(import.meta.dirname, '../../..')
  const require_ = createRequire(import.meta.url)
  const Database = require_(path.join(ROOT, 'vendor/better-sqlite3-multiple-ciphers'))
  const filterOps = require_(path.join(ROOT, 'src/main/db/filters.js'))
  const makeBulkOps = require_(path.join(ROOT, 'src/main/db/bulk-ops.js'))

  const tmpDb = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w95-fum-guard-'))
    const db = new Database(path.join(dir, 'todos.db'))
    db.exec(`CREATE TABLE filters (id TEXT PRIMARY KEY, name TEXT, conds TEXT, sort INTEGER,
      createdAt INTEGER, updatedAt INTEGER, deleted INTEGER DEFAULT 0, deletedAt INTEGER DEFAULT 0)`)
    return { db, dir }
  }

  const makeWrapper = (db, filterUpsert) => makeBulkOps(() => db, () => ({ filterUpsert })).filterUpsertMany

  const rejectedOf = r => (Object.getOwnPropertyDescriptor(r, 'rejected') || { value: [] }).value

  test('shape 1 unchanged: no-id blank-name INSERT is a structured FILTER_BLANK_NAME rejection', () => {
    const { db, dir } = tmpDb()
    try {
      const r = makeWrapper(db, (...a) => filterOps.filterUpsert(db, ...a))([{ name: '   ' }])
      assert.deepEqual(r, [], 'the refused row must not be accepted')
      const rej = rejectedOf(r)
      assert.equal(rej.length, 1)
      assert.equal(rej[0].reason, 'FILTER_BLANK_NAME: a new filter row refuses a blank/whitespace-only name')
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }) }
  })

  test('shape 2 unchanged: explicit-id INSERT fallback (absent row, blank name) is a rejection', () => {
    const { db, dir } = tmpDb()
    try {
      const r = makeWrapper(db, (...a) => filterOps.filterUpsert(db, ...a))([{ id: 'absent_1', name: '' }])
      const rej = rejectedOf(r)
      assert.equal(rej.length, 1)
      assert.equal(rej[0].id, 'absent_1')
      assert.equal(rej[0].reason, 'FILTER_BLANK_NAME: an absent filter row refuses a blank/whitespace-only name (explicit-id INSERT fallback)')
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }) }
  })

  test('identical-content no-op suppression on an EXISTING row with a blank-name echo carries NO rejection', () => {
    const { db, dir } = tmpDb()
    try {
      const up = makeWrapper(db, (...a) => filterOps.filterUpsert(db, ...a))
      assert.ok(up([{ id: 'f_exist', name: 'Real', conds: {}, sort: 0 }]).includes('f_exist'))
      const r = up([{ id: 'f_exist', name: '   ', conds: {}, sort: 0 }]) // blank echo of identical content: guard keeps cur.name, content identical -> suppression
      assert.deepEqual(r, [], 'suppressed, not accepted')
      assert.deepEqual(rejectedOf(r), [], 'the UPDATE path never refuses blank names — suppression must not fold into a rejection')
      assert.equal(filterOps.lastFilterGuardError, null)
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }) }
  })

  test('a THIRD refusal shape introduced by the filter guard is classified, not silently acked', () => {
    const { db, dir } = tmpDb()
    try {
      // Simulate a future guard refusal inside db-filter-ops: the op returns the house `false`
      // and leaves its structured refusal on the module exports — exactly the surface the guard
      // already uses for both existing shapes.
      const fakeUpsert = f => {
        filterOps.lastFilterGuardError = { code: 'FILTER_FUTURE_SHAPE', message: 'FILTER_FUTURE_SHAPE: hypothetical third refusal' }
        return false
      }
      const r = makeWrapper(db, fakeUpsert)([{ id: 'f_x', name: 'ok' }])
      assert.deepEqual(r, [], 'the refused row must not be accepted')
      const rej = rejectedOf(r)
      assert.equal(rej.length, 1, 'red before the fix: the hand-mirrored predicates ignored any shape they did not know')
      assert.equal(rej[0].reason, 'FILTER_FUTURE_SHAPE: hypothetical third refusal')
      assert.equal(rej[0].id, 'f_x')
    } finally { filterOps.lastFilterGuardError = null; db.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }) }
  })
})

describe("filter-upsert-string-sort-noop-suppression", () => {
  const require_ = createRequire(import.meta.url)
  const Database = require_('../../../vendor/better-sqlite3-multiple-ciphers')
  const { SCHEMA: dbSchema } = require_('../../../src/main/db-schema.js')
  const filters = require_('../../../src/main/db/filters.js')

  function makeDb () {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'filter-sort-'))
    const db = new Database(path.join(dir, 't.db'))
    db.exec(dbSchema)
    return db
  }

  const payload = sort => ({ name: 'today', conds: { priority: 1 }, sort })

  test('string-sort caller: identical re-save is suppressed as a no-op (no re-stamp, no phantom delta)', () => {
    const db = makeDb()
    // Caller passes sort as a numeric STRING (e.g. IPC / legacy renderer echo).
    const id = filters.filterUpsert(db, payload('5'))
    const afterInsert = db.prepare('SELECT * FROM filters WHERE id = ?').get(id)
    assert.equal(Number(afterInsert.sort), 5, 'string sort persists as numeric 5')

    const r = filters.filterUpsert(db, { ...payload('5'), id, updatedAt: afterInsert.updatedAt })
    assert.equal(r, false, 'red before the fix: identical re-save must be suppressed, not re-stamped')
    const afterResave = db.prepare('SELECT * FROM filters WHERE id = ?').get(id)
    assert.equal(Number(afterResave.updatedAt), Number(afterInsert.updatedAt), 'LWW stamp must not be re-aged by a no-op re-save')
  })

  test('string-sort caller: a REAL sort change still writes the new numeric sort', () => {
    const db = makeDb()
    const id = filters.filterUpsert(db, payload('5'))
    const r = filters.filterUpsert(db, { ...payload(9), id })
    assert.notEqual(r, false, 'a genuine change writes')
    assert.equal(Number(db.prepare('SELECT sort FROM filters WHERE id = ?').get(id).sort), 9)
  })

  test('absent-row INSERT fallback also persists the normalized numeric sort', () => {
    const db = makeDb()
    filters.filterUpsert(db, { ...payload('7'), id: 424242 })
    const row = db.prepare('SELECT * FROM filters WHERE id = ?').get(424242)
    assert.equal(Number(row.sort), 7)
  })

  test('no-id INSERT path persists the normalized numeric sort', () => {
    const db = makeDb()
    const id = filters.filterUpsert(db, payload('3'))
    assert.equal(Number(db.prepare('SELECT sort FROM filters WHERE id = ?').get(id).sort), 3)
  })
})

describe("finding-decision-storage", () => {
  const require_ = createRequire(import.meta.url)
  const buildMigrations = require_('../../../src/main/db-migrations.js')
  const episodeOps = require_('../../../src/main/db-episode-ops.cjs')
  const Database = require_('../../../vendor/better-sqlite3-multiple-ciphers')
  const { SCHEMA } = require_('../../../src/main/db-schema.js')

  const migrations = buildMigrations(null, null)
  const v11 = migrations.find(m => m.v === 11)
  const v12 = migrations.find(m => m.v === 12)
  const v13 = migrations.find(m => m.v === 13)
  const v14 = migrations.find(m => m.v === 14)
  const TABLES = ['work_findings', 'work_decisions']
  const colsOf = (d, t) => d.prepare(`PRAGMA table_info(${t})`).all().map(c => `${c.name}:${c.type}:${c.notnull}:${String(c.dflt_value)}`)

  /** A pre-v14 library (v11 tables + v12 verification columns + v13 role column). */
  function legacyDb () {
    const d = new Database(':memory:')
    v11.fn(d)
    v12.fn(d)
    v13.fn(d)
    return d
  }

  test('migration v14 creates the finding/decision tables on an existing v11+v12+v13 library; legacy rows survive', () => {
    assert.ok(v14, 'migration chain must carry a v:14 step (red before the slice: no v14 entry)')
    const d = legacyDb()
    // Legacy data already in the library: v14 must not lose a single row.
    d.prepare('INSERT INTO work_episodes (id, taskId, startedAt, note, role, deleted, deletedAt, updatedAt) VALUES (?, ?, ?, ?, ?, 0, 0, ?)')
      .run('ep-legacy', 't1', 1000, 'goal: legacy round', 'agent', 1000)
    d.prepare('INSERT INTO source_refs (id, providerId, externalId, title, level, deleted, deletedAt, updatedAt) VALUES (?, ?, ?, ?, ?, 0, 0, ?)')
      .run('src-legacy', 'web', 'https://example.com', 'spec', 'L1', 1000)
    v14.fn(d)
    for (const t of TABLES) {
      const name = d.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(t)
      assert.ok(name, `legacy library: table ${t} exists after the v14 migration`)
    }
    assert.equal(d.prepare('SELECT COUNT(*) AS n FROM work_episodes').get().n, 1, 'legacy episodes survive the upgrade')
    assert.equal(d.prepare('SELECT COUNT(*) AS n FROM source_refs').get().n, 1, 'legacy source refs survive the upgrade')
    assert.equal(d.prepare('SELECT role FROM work_episodes WHERE id = ?').get('ep-legacy').role, 'agent', 'legacy episode data intact')
  })

  test('v14 is idempotent: a second run keeps identical columns and indexes', () => {
    const d = new Database(':memory:')
    v11.fn(d); v12.fn(d); v13.fn(d)
    v14.fn(d)
    const before = Object.fromEntries(TABLES.map(t => [t, colsOf(d, t)]))
    const idxBefore = d.prepare("SELECT name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL ORDER BY name").all()
    const r2 = v14.fn(d)
    assert.notEqual(r2, false, 'second run must NOT abort the migrator loop (retried boots)')
    const after = Object.fromEntries(TABLES.map(t => [t, colsOf(d, t)]))
    assert.deepEqual(after, before, 're-running v14 leaves every column identical (IF NOT EXISTS)')
    const idxAfter = d.prepare("SELECT name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL ORDER BY name").all()
    assert.deepEqual(idxAfter, idxBefore, 're-running v14 leaves the indexes identical')
  })

  test('dual manifest parity: fresh-install SCHEMA and the v14 migration produce identical column sets', () => {
    // The SCHEMA static string carries the CREATE TABLE copies for fresh installs; the v14
    // migration is the upgrade path (v8-style dual manifest — v11 doctrine).
    const fresh = new Database(':memory:')
    fresh.exec(SCHEMA)
    const upgraded = legacyDb()
    v14.fn(upgraded)
    for (const t of TABLES) {
      assert.deepEqual(colsOf(upgraded, t), colsOf(fresh, t), `SCHEMA and v14 must agree on ${t} columns`)
    }
  })

  test('finding.put stores known confidence/verificationLevel; out-of-family stores NULL (never fabricate)', () => {
    const d = legacyDb()
    v14.fn(d)
    const idA = episodeOps.findingPut(d, { taskId: 't1', statement: 'Build fails on Node 20', confidence: 'high', verificationLevel: 'observed', createdBy: 'agent:A', ts: 1 })
    const idM = episodeOps.findingPut(d, { taskId: 't1', statement: 'Maybe a config drift', confidence: 'medium', verificationLevel: 'inferred', createdBy: 'agent:A', ts: 2 })
    const idX = episodeOps.findingPut(d, { taskId: 't1', statement: 'Fabricated certainty', confidence: 'certain', verificationLevel: 'divine', createdBy: 'agent:A', ts: 3 })
    const fA = d.prepare('SELECT * FROM work_findings WHERE id = ?').get(idA)
    assert.equal(fA.confidence, 'high')
    assert.equal(fA.verificationLevel, 'observed')
    assert.equal(d.prepare('SELECT confidence, verificationLevel FROM work_findings WHERE id = ?').get(idM).confidence, 'medium')
    const fX = d.prepare('SELECT * FROM work_findings WHERE id = ?').get(idX)
    assert.equal(fX.confidence, null, "out-of-family confidence ('certain') is not fabricated")
    assert.equal(fX.verificationLevel, null, "out-of-family verificationLevel ('divine') is not fabricated")
    // finding.put requires taskId + statement
    assert.throws(() => episodeOps.findingPut(d, { statement: 'no task' }), /taskId is required/)
    assert.throws(() => episodeOps.findingPut(d, { taskId: 't1' }), /statement is required/)
  })

  test('THE MISSION RULE: a speculation finding can never carry status confirmed (a guess is not an acceptance conclusion)', () => {
    const d = legacyDb()
    v14.fn(d)
    // The caller tries to mark a speculation as confirmed — storage must not persist that.
    const id = episodeOps.findingPut(d, { taskId: 't1', statement: 'I guess the port is blocked', verificationLevel: 'speculation', status: 'confirmed', createdBy: 'agent:A', ts: 1 })
    const f = d.prepare('SELECT verificationLevel, status FROM work_findings WHERE id = ?').get(id)
    assert.equal(f.verificationLevel, 'speculation')
    assert.equal(f.status, 'open', 'speculation + confirmed normalizes to open at storage — never a fabricated acceptance conclusion')
    // Same-id correction to an OBSERVED level may confirm for real.
    episodeOps.findingPut(d, { id, taskId: 't1', statement: 'Verified: port blocked by firewall', verificationLevel: 'observed', status: 'confirmed', createdBy: 'agent:QA', ts: 2 })
    const f2 = d.prepare('SELECT verificationLevel, status FROM work_findings WHERE id = ?').get(id)
    assert.equal(f2.verificationLevel, 'observed')
    assert.equal(f2.status, 'confirmed', 'an observed finding CAN be confirmed (same-id put corrects)')
  })

  test('finding sourceRefs is a JSON array of source-ref ids; invalid shapes store NULL', () => {
    const d = legacyDb()
    v14.fn(d)
    const id = episodeOps.findingPut(d, { taskId: 't1', statement: 's', sourceRefs: ['src-1', 'src-2'], createdBy: 'agent:A', ts: 1 })
    assert.deepEqual(JSON.parse(d.prepare('SELECT sourceRefs FROM work_findings WHERE id = ?').get(id).sourceRefs), ['src-1', 'src-2'])
    const idBad = episodeOps.findingPut(d, { taskId: 't1', statement: 's', sourceRefs: 'src-1', createdBy: 'agent:A', ts: 2 })
    assert.equal(d.prepare('SELECT sourceRefs FROM work_findings WHERE id = ?').get(idBad).sourceRefs, null, 'a bare string is not an array — stores NULL, never a fabricated shape')
    const idNo = episodeOps.findingPut(d, { taskId: 't1', statement: 's', createdBy: 'agent:A', ts: 3 })
    assert.equal(d.prepare('SELECT sourceRefs FROM work_findings WHERE id = ?').get(idNo).sourceRefs, null)
  })

  test('queryFindingsByTask returns the live view model; tombstoned rows are invisible', () => {
    const d = legacyDb()
    v14.fn(d)
    const idA = episodeOps.findingPut(d, { taskId: 't1', statement: 'first observed', confidence: 'high', verificationLevel: 'observed', status: 'confirmed', createdBy: 'agent:A', sourceRefs: ['src-9'], ts: 1 })
    episodeOps.findingPut(d, { taskId: 't1', statement: 'second guess', verificationLevel: 'speculation', createdBy: 'agent:B', ts: 2 })
    episodeOps.findingPut(d, { taskId: 't2', statement: 'other task', createdBy: 'agent:A', ts: 3 })
    const rows = episodeOps.queryFindingsByTask(d, 't1')
    assert.equal(rows.length, 2, 'only this task\'s live findings')
    const f1 = rows.find(r => r.findingId === idA)
    assert.deepEqual([f1.statement, f1.confidence, f1.verificationLevel, f1.status, f1.createdBy, f1.sourceRefs], ['first observed', 'high', 'observed', 'confirmed', 'agent:A', ['src-9']])
    const guess = rows.find(r => r.statement === 'second guess')
    assert.equal(guess.status, 'open', 'in-family missing status reads open')
    assert.equal(guess.confidence, 'unknown', 'NULL (out-of-family/omitted) confidence reads unknown at the view layer — honest, never fabricated')
    // Tombstone one: the read shrinks; the remove returns the ids ACTUALLY changed.
    const changed = episodeOps.findingRemoveIds(d, [rows[0].findingId, 'ep-ghost'])
    assert.deepEqual(changed, [rows[0].findingId], 'row-granular remove: a ghost id is a no-op')
    assert.equal(episodeOps.queryFindingsByTask(d, 't1').length, 1, 'tombstoned finding is invisible')
    assert.equal(episodeOps.queryFindingsByTask(d, '').length, 0, 'empty taskId → empty list')
  })

  test('decision.put stores choice/alternatives/tradeoffs/decider/rationale/relatedFindings/supersedes', () => {
    const d = legacyDb()
    v14.fn(d)
    const fid = episodeOps.findingPut(d, { taskId: 't1', statement: 'port blocked', verificationLevel: 'observed', createdBy: 'agent:A', ts: 1 })
    const id = episodeOps.decisionPut(d, {
      taskId: 't1', choice: 'switch to the LAN transport', alternatives: ['keep HTTP bridge', 'drop mobile'],
      tradeoffs: ['more work now', 'safe on real devices'], decider: 'agent:B', rationale: 'mixed content kills WebView',
      relatedFindings: [fid], ts: 5
    })
    const row = d.prepare('SELECT * FROM work_decisions WHERE id = ?').get(id)
    assert.equal(row.choice, 'switch to the LAN transport')
    assert.deepEqual(JSON.parse(row.alternatives), ['keep HTTP bridge', 'drop mobile'])
    assert.deepEqual(JSON.parse(row.tradeoffs), ['more work now', 'safe on real devices'])
    assert.equal(row.decider, 'agent:B')
    assert.equal(row.rationale, 'mixed content kills WebView')
    assert.deepEqual(JSON.parse(row.relatedFindings), [fid])
    assert.equal(row.supersedes, null)
    assert.throws(() => episodeOps.decisionPut(d, { taskId: 't1' }), /choice is required/)
    assert.throws(() => episodeOps.decisionPut(d, { choice: 'no task' }), /taskId is required/)
    // Non-array list shapes store NULL — never a fabricated shape.
    const idBad = episodeOps.decisionPut(d, { taskId: 't1', choice: 'c', alternatives: 'single', relatedFindings: 'not-array', ts: 6 })
    const bad = d.prepare('SELECT alternatives, relatedFindings FROM work_decisions WHERE id = ?').get(idBad)
    assert.equal(bad.alternatives, null)
    assert.equal(bad.relatedFindings, null)
  })

  test('queryDecisionsByTask surfaces the reverse supersede relation (supersededBy) from live rows', () => {
    const d = legacyDb()
    v14.fn(d)
    const d1 = episodeOps.decisionPut(d, { taskId: 't1', choice: 'use HTTP bridge', decider: 'agent:A', ts: 1 })
    const d2 = episodeOps.decisionPut(d, { taskId: 't1', choice: 'use native HTTP transport', decider: 'agent:B', supersedes: d1, ts: 2 })
    const rows = episodeOps.queryDecisionsByTask(d, 't1')
    assert.equal(rows.length, 2)
    const r1 = rows.find(r => r.decisionId === d1)
    const r2 = rows.find(r => r.decisionId === d2)
    assert.deepEqual(r1.supersededBy, [d2], 'the live successor points back at the revoked decision')
    assert.equal(r2.supersededBy, null)
    assert.deepEqual(r2.supersedes, d1, 'the successor keeps its forward supersedes id')
    // Revoking (tombstoning) the successor clears the reverse pointer — the history stays honest.
    episodeOps.decisionRemoveIds(d, [d2])
    const after = episodeOps.queryDecisionsByTask(d, 't1')
    assert.equal(after.length, 1)
    assert.equal(after[0].supersededBy, null, 'a tombstoned successor no longer counts as superseding')
  })
})

describe("float-drag-failsafe", () => {
  const require = createRequire(import.meta.url)
  const tf = require('../../../src/main/tomato-float.js')

  test('dragExpired — a drag past DRAG_MAX_MS trips the failsafe, a live drag does not', () => {
    const cap = tf.DRAG_MAX_MS
    assert.ok(cap >= 30_000 && cap <= 120_000, 'cap is a sane seconds-scale bound')
    const start = 1_000_000
    assert.equal(tf.dragExpired(start, start + cap - 1), false, 'just under the cap: drag continues')
    assert.equal(tf.dragExpired(start, start + cap), true, 'at the cap: force-stop')
    assert.equal(tf.dragExpired(start, start + cap * 10), true, 'far past the cap: force-stop')
    assert.equal(tf.dragExpired(0, start + cap + 1), false, 'missing timestamp never trips the failsafe')
    assert.equal(tf.dragExpired(undefined, start + cap + 1), false)
  })
})

describe("float-ledger-gate", () => {
  const require = createRequire(import.meta.url)
  const { evalFloatLedger } = require('../../../src/main/float-ledger.js')
  const { localDayKey } = require('../../../shared/date-key.mjs')

  const TODAY_KEY = localDayKey(Date.now())
  const todayNoon = (() => { const d = new Date(); d.setHours(12, 0, 0, 0); return d.getTime() })()

  /** A fake db accessor serving getById / tomatoGetById rows. */
  function dbOf ({ tomatoRow = null, todoRow = null } = {}) {
    const calls = []
    return {
      calls,
      call (op, params) {
        calls.push([op, params])
        if (op === 'getById') return todoRow
        if (op === 'tomatoGetById') return tomatoRow
        return null
      }
    }
  }

  test('only the float window own sender may qualify, and only for the three ledger ops', () => {
    const db = dbOf()
    assert.equal(evalFloatLedger({ op: 'tomatoAppendMany', params: [], isSelfSender: false, call: db.call }), false, 'a foreign sender never qualifies')
    assert.equal(evalFloatLedger({ op: 'getTodoList', params: {}, isSelfSender: true, call: db.call }), false, 'a read op is not a ledger write')
    assert.equal(evalFloatLedger({ op: 'upsert', params: {}, isSelfSender: true, call: db.call }), false, 'todo writes are not ledger ops')
    assert.deepEqual(db.calls, [], 'non-qualifying ops never touch the db')
  })

  test('bumpSnow: the target row must exist and not be soft-deleted', () => {
    const live = dbOf({ todoRow: { taskId: 't1', delete: false } })
    assert.equal(evalFloatLedger({ op: 'bumpSnow', params: { taskId: 't1' }, isSelfSender: true, call: live.call }), true, 'a live row lets the bump through')
    assert.deepEqual(live.calls[0], ['getById', 't1'], 'the row probe is a string-keyed getById')

    const gone = dbOf({ todoRow: null })
    assert.equal(evalFloatLedger({ op: 'bumpSnow', params: { taskId: 'x' }, isSelfSender: true, call: gone.call }), false, 'a missing row is refused')

    const deleted = dbOf({ todoRow: { taskId: 't2', delete: 1 } })
    assert.equal(evalFloatLedger({ op: 'bumpSnow', params: { taskId: 't2' }, isSelfSender: true, call: deleted.call }), false, 'a tombstoned row is refused')

    const noId = dbOf()
    assert.equal(evalFloatLedger({ op: 'bumpSnow', params: {}, isSelfSender: true, call: noId.call }), false, 'no taskId means no probe and no pass')
    assert.deepEqual(noId.calls, [])
  })

  test('tomatoUpdateById: the row must be dated today and a patched endTime must land today too', () => {
    const okRow = { tomatoId: 'r1', dateKey: TODAY_KEY }
    const ok = dbOf({ tomatoRow: okRow })
    assert.equal(evalFloatLedger({ op: 'tomatoUpdateById', params: { tomatoId: 'r1', patch: {} }, isSelfSender: true, call: ok.call }), true, 'today row, no endTime in the patch')

    const withTodayEnd = dbOf({ tomatoRow: okRow })
    assert.equal(evalFloatLedger({ op: 'tomatoUpdateById', params: { tomatoId: 'r1', patch: { endTime: todayNoon } }, isSelfSender: true, call: withTodayEnd.call }), true, 'a today endTime rides along')

    const withPastEnd = dbOf({ tomatoRow: okRow })
    assert.equal(evalFloatLedger({ op: 'tomatoUpdateById', params: { tomatoId: 'r1', patch: { endTime: 1000 } }, isSelfSender: true, call: withPastEnd.call }), false, 'a historical endTime would migrate the row into the past')

    const withBadEnd = dbOf({ tomatoRow: okRow })
    assert.equal(evalFloatLedger({ op: 'tomatoUpdateById', params: { tomatoId: 'r1', patch: { endTime: -5 } }, isSelfSender: true, call: withBadEnd.call }), false, 'a non-positive endTime is refused')

    const wrongDay = dbOf({ tomatoRow: { tomatoId: 'r2', dateKey: '1999-01-01' } })
    assert.equal(evalFloatLedger({ op: 'tomatoUpdateById', params: { tomatoId: 'r2', patch: {} }, isSelfSender: true, call: wrongDay.call }), false, 'a non-today row is refused')

    const missing = dbOf({ tomatoRow: null })
    assert.equal(evalFloatLedger({ op: 'tomatoUpdateById', params: { tomatoId: 'zz' }, isSelfSender: true, call: missing.call }), false, 'a missing row is refused (db layer reports false)')
  })

  test('tomatoAppendMany: every row endTime must fall on local today', () => {
    const ok = dbOf()
    assert.equal(evalFloatLedger({ op: 'tomatoAppendMany', params: [{ endTime: todayNoon }, { endTime: Date.now() }], isSelfSender: true, call: ok.call }), true, 'all-today rows pass')
    assert.equal(evalFloatLedger({ op: 'tomatoAppendMany', params: [{ endTime: todayNoon }, { endTime: 42 }], isSelfSender: true, call: dbOf().call }), false, 'one historical row poisons the batch')
    assert.equal(evalFloatLedger({ op: 'tomatoAppendMany', params: [{ }], isSelfSender: true, call: dbOf().call }), false, 'a row without endTime is refused')
    assert.equal(evalFloatLedger({ op: 'tomatoAppendMany', params: [null], isSelfSender: true, call: dbOf().call }), false, 'a null row is refused')
    assert.equal(evalFloatLedger({ op: 'tomatoAppendMany', params: { endTime: Date.now() }, isSelfSender: true, call: dbOf().call }), true, 'a bare object is treated as a single row')
  })
})

describe("float-reopen-guard", () => {
  const require = createRequire(import.meta.url)
  const { createFloatReopenGuard, REOPEN_DELAY_MS } = require('../../../src/main/float-reopen-guard.js')

  /** A controllable fake setTimeout: callbacks are captured, never auto-fired. */
  function fakeTimer () {
    const pending = []
    const setT = (fn, ms) => { pending.push({ fn, ms }); return { unref () {} } }
    return {
      setT,
      pending,
      fireAll () { while (pending.length) pending.shift().fn() },
      lastMs: () => (pending.length ? pending[pending.length - 1].ms : null)
    }
  }

  const silentLog = { warn: () => {}, info: () => {} }

  test('REOPEN_DELAY_MS is the documented 500ms default', () => {
    assert.equal(REOPEN_DELAY_MS, 500)
  })

  test('a live window is destroyed and reopen is scheduled after the delay', () => {
    const timer = fakeTimer()
    const destroyed = []
    let reopened = 0
    const guard = createFloatReopenGuard({
      getWindow: () => ({ isDestroyed: () => false, destroy: () => destroyed.push(1) }),
      reopen: () => { reopened++ },
      log: silentLog,
      setTimeout: timer.setT
    })
    guard.setQuitProbe(() => false)
    guard.destroyAndScheduleReopen('test')
    assert.deepEqual(destroyed, [1], 'the half-dead window is destroyed immediately')
    assert.equal(timer.lastMs(), 500, 'the documented delay is used')
    assert.equal(reopened, 0, 'nothing reopens before the delay fires')
    timer.fireAll()
    assert.equal(reopened, 1)
  })

  test('an already-destroyed window is left alone but the reopen still schedules', () => {
    const timer = fakeTimer()
    const guard = createFloatReopenGuard({
      getWindow: () => ({ isDestroyed: () => true, destroy: () => { throw new Error('destroy on destroyed') } }),
      reopen: () => {},
      log: silentLog,
      setTimeout: timer.setT
    })
    guard.destroyAndScheduleReopen('test')
    assert.equal(timer.pending.length, 1, 'the schedule survives a no-op destroy')
  })

  test('a quit in flight at arm time keeps the float down: no timer is even armed', () => {
    const timer = fakeTimer()
    let reopened = 0
    const warns = []
    const guard = createFloatReopenGuard({
      getWindow: () => null,
      reopen: () => { reopened++ },
      log: { ...silentLog, warn: m => warns.push(String(m)) },
      setTimeout: timer.setT
    })
    guard.setQuitProbe(() => true)
    guard.destroyAndScheduleReopen('quit-arm')
    assert.deepEqual(timer.pending, [], 'no timer armed while quitting')
    assert.equal(reopened, 0)
    assert.ok(warns.some(w => w.includes('quit in flight at rebuild arm time')), 'the reason rides the warning')
  })

  test('a quit confirmed while the delay runs drops the reopen at fire time', () => {
    const timer = fakeTimer()
    let reopened = 0
    let quitting = false
    const warns = []
    const guard = createFloatReopenGuard({
      getWindow: () => null,
      reopen: () => { reopened++ },
      log: { ...silentLog, warn: m => warns.push(String(m)) },
      setTimeout: timer.setT
    })
    guard.setQuitProbe(() => quitting)
    guard.destroyAndScheduleReopen('quit-fire')
    quitting = true
    timer.fireAll()
    assert.equal(reopened, 0, 'the fire-time guard wins')
    assert.ok(warns.some(w => w.includes('quit confirmed during the rebuild delay')), 'the fire-time drop is loud')
  })

  test('a throwing reopen is demoted to a warning instead of crashing the timer', () => {
    const timer = fakeTimer()
    const warns = []
    const guard = createFloatReopenGuard({
      getWindow: () => null,
      reopen: () => { throw new Error('window create failed') },
      log: { ...silentLog, warn: (m, e) => warns.push(String(m) + String(e && e.message)) },
      setTimeout: timer.setT
    })
    guard.destroyAndScheduleReopen('boom')
    timer.fireAll()
    assert.ok(warns.some(w => w.includes('rebuild failed (boom)')), 'the failure is logged with the reason')
    assert.ok(warns.some(w => w.includes('window create failed')))
  })

  test('a non-function quit probe is reset to null (never treats junk as a quit)', () => {
    const timer = fakeTimer()
    let reopened = 0
    const guard = createFloatReopenGuard({
      getWindow: () => null,
      reopen: () => { reopened++ },
      log: silentLog,
      setTimeout: timer.setT
    })
    guard.setQuitProbe('not-a-function')
    guard.destroyAndScheduleReopen('junk-probe')
    timer.fireAll()
    assert.equal(reopened, 1, 'junk probe behaves like no quit in flight')
  })

  test('a custom delayMs is honored; the fire-time probe throwing reads as not-quitting', () => {
    const timer = fakeTimer()
    const guard = createFloatReopenGuard({
      getWindow: () => null,
      reopen: () => {},
      log: silentLog,
      delayMs: 42,
      setTimeout: timer.setT
    })
    guard.setQuitProbe(() => { throw new Error('probe exploded') })
    guard.destroyAndScheduleReopen('custom')
    assert.equal(timer.lastMs(), 42, 'the injected delay is used')
    assert.equal(timer.pending.length, 1, 'a throwing probe never blocks the rebuild')
  })
})

describe("flush-failure-no-emit-and-v6-migration-no-restamp", () => {
  const require_ = createRequire(import.meta.url)
  const bootstrap = require_('../../../src/main/lan-sync-bootstrap.js')
  const syncSchema = require_('../../../src/main/db-sync-schema.js')

  /* ---------- P2-5: emit is gated on flush success ---------- */

  function mockSyncState ({ poisonFlush }) {
    const sent = []
    let resyncs = 0
    const state = {
      deviceId: 'devR7P2',
      applyCache: null,
      applied: null, // set per-test
      // a buffered settings row: when poisonFlush, the settingsRowPutMany bulk op throws
      // (same contract as a real poison row) and flushPendingWrites reports { ok:false }
      pendingWrites: {
        todos: [], tomatoes: [], categories: [], plans: [], filters: [],
        settings: [{ key: 'dailyTomatoTarget', value: '12', updatedAt: Date.now() - 1000 }],
      },
      db: {
        call: (op) => {
          if (poisonFlush && op === 'settingsRowPutMany') throw new Error('poison row')
          if (op === 'setMeta') throw new Error('fold surface unavailable in test')
          return true
        },
      },
      getWindowSenders: () => [{ isDestroyed: () => false, send: (ch, msg) => sent.push(ch) }],
      resyncExternalWatch: () => { resyncs++ },
    }
    return { state, sent, resyncCount: () => resyncs }
  }

  test('a failed flush stamps flushFailed and emits NOTHING to renderers (round patch unconsumed)', () => {
    const { state, sent } = mockSyncState({ poisonFlush: true })
    state.applied = { kinds: new Set(['setting', 'todo']), conflicts: [], settingsPatch: { dailyTomatoTarget: 12 } }
    bootstrap.__test.setState(state)

    const r = bootstrap.__test.finalizeIngest({})
    assert.equal(r.flushFailed, true, 'the ingest result must carry flushFailed (ack honesty unchanged)')
    assert.equal(sent.length, 0, 'no todos-changed / external-settings-changed for rows the flush dropped')
    assert.ok(state.applied, 'the round bookkeeping stays put (no phantom consumption)')
  })

  test('a successful flush still emits the applied round (behavior unchanged on the happy path)', () => {
    const { state, sent } = mockSyncState({ poisonFlush: false })
    state.applied = { kinds: new Set(['setting', 'todo']), conflicts: [], settingsPatch: { dailyTomatoTarget: 12 } }
    bootstrap.__test.setState(state)

    const r = bootstrap.__test.finalizeIngest({ appliedCount: 7 })
    assert.equal(r.flushFailed, undefined)
    assert.ok(sent.includes('todos-changed'), 'todos-changed fires on a clean round')
    assert.ok(sent.includes('external-settings-changed'), 'settings hot-apply fires on a clean round')
    assert.equal(state.applied, null, 'the round is consumed exactly once')
  })

  test('snapshot-path flush failure still throws (round fails, pull watermark safe)', () => {
    const { state } = mockSyncState({ poisonFlush: true })
    state.applied = { kinds: new Set(), conflicts: [], settingsPatch: {} }
    bootstrap.__test.setState(state)
    assert.throws(() => bootstrap.__test.finalizeIngest(null, { snapshot: true }), /snapshot flush failed/)
    // the failed flush already drained the buffers — re-arm one poison row for the chunk variant
    state.pendingWrites.settings = [{ key: 'k', value: '1', updatedAt: 1 }]
    assert.throws(() => bootstrap.__test.finalizeIngest(null, { snapshot: true, chunk: true }), /snapshot chunk flush failed/)
  })

  /* ---------- P2-3: v6 migration merge is gated — pre-existing rows keep their LWW age ---------- */

  function preV6Db () {
    const Database = require_('../../../vendor/better-sqlite3-multiple-ciphers')
    const d = new Database(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sync-r7-p2-')), 'todos.db'))
    // Minimal pre-v6 shape: no tz column yet; settings_rows exists only because these tests seed
    // pre-existing rows to prove the gate preserves them (migrateV6's CREATE IF NOT EXISTS is idempotent)
    d.exec('CREATE TABLE todos (id TEXT PRIMARY KEY, content TEXT)')
    d.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)')
    d.exec(syncSchema({ getDb: () => d, log: { warn () {} } }).DDL)
    return d
  }

  test('migrateV6 with a _savedAt-stamped backup blob keeps newer rows and stamps only absent fields', () => {
    const d = preV6Db()
    const schema = syncSchema({ getDb: () => d, log: { warn () {} } })
    const T0 = Date.now() - 60000 // the backup blob's snapshot moment, a minute ago
    // a row that already exists and is NEWER than the backup snapshot (the peer's live truth)
    d.prepare(`INSERT INTO settings_rows (key, value, updatedAt, deleted, deletedAt) VALUES ('theme', '"dark"', ?, 0, 0)`)
      .run(Date.now())
    d.prepare('INSERT INTO meta (key, value) VALUES (?, ?)')
      .run('db.settingsState', JSON.stringify({ theme: 'light', language: 'en', _savedAt: T0 }))

    const ok = schema.migrateV6(d)
    assert.equal(ok, true, 'migration succeeds')
    const rows = Object.fromEntries(d.prepare('SELECT key, value, updatedAt FROM settings_rows').all().map(r => [r.key, r]))
    assert.equal(rows.theme.value, '"dark"', 'the newer live row is NOT overwritten by the backup value')
    assert.ok(rows.theme.updatedAt > T0 + 30000, 'the newer live row keeps its own (recent) stamp — no local-now re-stamp needed, and none allowed')
    const before = rows.theme.updatedAt
    assert.equal(rows.language.value, '"en"', 'an absent field is stamped exactly once so it exists at all')
    // W26 (2026-11-01) contract update: an absent field from a STALE backup snapshot carries the
    // snapshot stamp (T0), not the migration-time now — a fresh now-stamp gave backup-era values
    // the newest LWW age and let them beat a peer's newer live row for the same field (the same
    // restore-path hazard R7 P2-3 fixed for pre-existing rows; putRow now applies it to the INSERT
    // branch too). See tests/unit/main/sync-putrow-stale-echo-snapshot-age.test.mjs.
    assert.equal(rows.language.updatedAt, T0, 'absent field carries the snapshot stamp — backup-era LWW age, a peer newer live row wins')
    assert.equal(d.prepare('SELECT value FROM meta WHERE key = ?').get('settingsRows.src.db.settingsState').value,
      JSON.stringify({ theme: 'light', language: 'en', _savedAt: T0 }), 'the snapshot marker records the migrated blob shape')
    void before
  })

  test('migrateV6 with a stamp-less blob gates at 0 — every pre-existing row is preserved, absent fields still land', () => {
    const d = preV6Db()
    const schema = syncSchema({ getDb: () => d, log: { warn () {} } })
    const keepTs = Date.now() - 12345 // a pre-existing row with a REAL (old) LWW age
    d.prepare(`INSERT INTO settings_rows (key, value, updatedAt, deleted, deletedAt) VALUES ('dailyTomatoTarget', '10', ?, 0, 0)`).run(keepTs)
    d.prepare('INSERT INTO meta (key, value) VALUES (?, ?)')
      .run('habitsState', JSON.stringify({ dailyTomatoTarget: 99, moments: [] })) // legacy bare-key blob, no _savedAt

    const ok = schema.migrateV6(d)
    assert.equal(ok, true)
    const row = d.prepare(`SELECT value, updatedAt FROM settings_rows WHERE key = 'dailyTomatoTarget'`).get()
    assert.equal(row.value, '10', 'gate 0: the pre-existing row wins — the backup value must not steal LWW with a now-stamp')
    assert.equal(row.updatedAt, keepTs, 'the pre-existing row keeps its real age (was re-stamped to now before the fix)')
    const moments = d.prepare(`SELECT value FROM settings_rows WHERE key = 'moments'`).get()
    assert.ok(moments, 'absent fields still land (once)')
  })
})

describe("holidays-single-source", () => {
  const createRequire = __u9_createRequire
  const ROOT = path.resolve(import.meta.dirname, '../../..')
  const require_ = createRequire(import.meta.url)

  test('single source: main CJS entry consumes shared/holidays.mjs with data intact', () => {
    const viaMain = require_(path.join(ROOT, 'src/main/core/holidays.js'))
    const shared = require_(path.join(ROOT, 'shared/holidays.mjs'))
    assert.deepEqual(viaMain.HOLIDAY_DATA, shared.HOLIDAY_DATA)
    assert.equal(viaMain.HOLIDAY_DATA.length, 65, '2025+2026 entries preserved verbatim')
    const copy = viaMain.getHolidayList()
    copy[0].holiday = !copy[0].holiday
    assert.deepEqual(viaMain.getHolidayList(), shared.HOLIDAY_DATA, 'getHolidayList still returns defensive copies')
  })

  test('single source: renderer entry re-exports the shared module (no second data copy)', async () => {
    const esm = await import(process.platform === 'win32'
      ? 'file:///' + path.join(ROOT, 'renderer/js/utils/holidays.js').replace(/\\/g, '/')
      : 'file://' + path.join(ROOT, 'renderer/js/utils/holidays.js'))
    const shared = await import(process.platform === 'win32'
      ? 'file:///' + path.join(ROOT, 'shared/holidays.mjs').replace(/\\/g, '/')
      : 'file://' + path.join(ROOT, 'shared/holidays.mjs'))
    assert.equal(esm.HOLIDAY_DATA, shared.HOLIDAY_DATA, 'renderer HOLIDAY_DATA IS the shared array (re-export, not a copy)')
    assert.equal(typeof esm.getHolidayList, 'function')
  })

  test('single source: neither mirror file carries a HOLIDAY_DATA literal anymore', async () => {
    const forMain = fs.readFileSync(path.join(ROOT, 'src/main/core/holidays.js'), 'utf8')
    const forRenderer = fs.readFileSync(path.join(ROOT, 'renderer/js/utils/holidays.js'), 'utf8')
    assert.match(forMain, /require\('\.\.\/\.\.\/\.\.\/shared\/holidays\.mjs'\)/)
    assert.match(forRenderer, /from '\.\.\/\.\.\/\.\.\/shared\/holidays\.mjs'/)
    assert.ok(!forMain.includes("dateString: '20"), 'main mirror no longer embeds data rows')
    assert.ok(!forRenderer.includes("dateString: '20"), 'renderer mirror no longer embeds data rows')
  })
})

describe("import-errcode-and-restore-pipeline", () => {
  const Worker = __u10_Worker
  const createRequire = __u10_createRequire
  const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const readSrc = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')
  const require_ = createRequire(import.meta.url)
  const importer = require_('../../../cli/import.js')

  /* ---- 1: worker really emits the codes the renderer branches on ---- */
  function runWorker (text, format = 'auto') {
    return new Promise((resolve, reject) => {
      const w = new Worker(path.join(ROOT, 'src', 'main', 'import-worker.js'), { workerData: { text, format } })
      w.on('message', m => { w.terminate(); resolve(m) })
      w.on('error', reject)
    })
  }

  test('unrecognized header -> worker replies ok:false with code FORMAT_UNKNOWN', async () => {
    const m = await runWorker('Foo,Bar\r\n1,2\r\n')
    assert.equal(m.ok, false)
    assert.equal(m.code, 'FORMAT_UNKNOWN')
  })

  test('empty text -> worker replies ok:false with code EMPTY_FILE', async () => {
    const m = await runWorker('')
    assert.equal(m.ok, false)
    assert.equal(m.code, 'EMPTY_FILE')
  })

  test('USAGE only exists on the CLI importFile path (worker never emits it, renderer still tolerates it)', () => {
    const tmp = path.join(ROOT, 'tests', '.tmp-h8-usage.csv')
    fs.writeFileSync(tmp, 'List Name,Title\r\nInbox,x\r\n')
    try {
      assert.throws(() => importer.importFile(tmp, { format: 'nope' }), /unknown format/)
      try { importer.importFile(tmp, { format: 'nope' }) } catch (e) { assert.equal(e.code, 'USAGE') }
    } finally { fs.rmSync(tmp, { force: true }) }
  })

  test('csv-import handler encodes the code into the Error message (Electron strips custom props across invoke)', () => {
    const src = readSrc('src/main/handlers/csv-import.js')
    assert.match(src, /\[' \+ m\.code \+ '\] '/, "worker error message must carry a '[CODE] ' prefix")
    // the prefix branch in the renderer recognizes exactly these codes
    const vue = readSrc('renderer/js/components/settings/SettingsDataTab.vue')
    assert.match(vue, /FORMAT_UNKNOWN\|EMPTY_FILE\|USAGE/)
    assert.match(vue, /importErrFormatUnknown/)
    assert.match(vue, /importErrEmptyFile/)
  })

  test('friendly-copy i18n keys exist bilingually', () => {
    for (const f of ['renderer/js/i18n/locales/en-US-E.js', 'renderer/js/i18n/locales/zh-CN-E.js']) {
      const src = readSrc(f)
      assert.match(src, /"importErrFormatUnknown"/)
      assert.match(src, /"importErrEmptyFile"/)
      assert.match(src, /"restorePartialFail"/)
    }
  })

  /* ---- 2: restore per-segment isolation, todo LAST, honest toast ---- */
  test('restore pipeline is shared (applyRestoreDump), isolates segments, orders todo last, reports via restorePartialFail', () => {
    const vue = readSrc('renderer/js/components/settings/SettingsDataTab.vue')
    // P3 (2026-09-12) dedup: both paths funnel through ONE applyRestoreDump pipeline
    assert.equal((vue.match(/applyRestoreDump\s*\(/g) || []).length, 3, 'declaration + two call sites')
    assert.equal((vue.match(/reportRestoreResult\(rows\.length \+ habitCount, failed\)/g) || []).length, 1, 'single report funnel (F6: habits counted honestly)')
    // todo segment runs after settings/category/habits inside the shared pipeline
    const body = (vue.match(/seg\('settings'.*?(?=reportRestoreResult)/s) || [])[0] || ''
    assert.ok(body, 'shared pipeline contains the segment chain')
    const iTodo = body.indexOf("failed.push('todo')")
    assert.ok(iTodo > body.indexOf("seg('settings'"), 'todo must run after settings')
    assert.ok(iTodo > body.indexOf("seg('category'"))
    assert.ok(iTodo > body.indexOf("seg('habits'"))
    // settings-ux lane B (2026-12-04): failed segment names localize through SEG_LABEL_KEYS
    assert.match(vue, /restorePartialFail', \{ n, s: \(failed \|\| \[\]\)\.map\(f => this\.segLabel\(f\)\)\.join\(', '\) \}/)
    assert.match(vue, /const k = SEG_LABEL_KEYS\[name\]/)
  })

  /* ---- 3: shortcuts save closed loop through settings/update ---- */
  test('settings/update commits the full patch (store+persist) and forwards it to the main config writer which re-applies shortcuts', () => {
    const store = readSrc('renderer/js/store/settings.js')
    // update action: the W7-R locale-enum gate strips an illegal appLocale before commit, so the
    // action commits `effective` (the sanitized patch) — the anchor asserts the gate AND the commit
    // (shortcutKeySettings rides the same full-patch path; illegal appLocale never reaches it).
    assert.match(store, /async update \(\{ commit \}, patch\) \{/)
    assert.match(store, /!isLegalAppLocale\(patch\.appLocale\)/)
    assert.match(store, /commit\('updateSettings', effective\)/)
    assert.match(store, /await window\.todoAPI\.updateSettings\(effective\)/)
    const tab = readSrc('renderer/js/components/settings/SettingsShortcutsTab.vue')
    assert.match(tab, /dispatch\('settings\/update', \{ shortcutKeySettings: snap \}\)/)
    // main side: writeConfig merges the full patch (so shortcutKeySettings lands in config.json) and re-registers shortcuts
    const h = readSrc('src/main/handlers/settings.js')
    assert.match(h, /c\.shortcutKeySettings/)
    assert.match(h, /applyShortcuts\(c\.shortcutKeySettings\)/)
  })
})

describe("import-quoted-csv-cell", () => {
  const require_ = createRequire(import.meta.url)
  const { rowsToItems } = require_('../../../src/main/import/index.js')

  const TICKTICK_CSV = [
    '"Version","3.0"',
    '"TaskID","Title","List Name","Status","Content","Priority","Due Date"',
    '"1","  padded title  ",  Inbox  ,"0","note body","0",""',
    '"2","""escaped"" quotes inside","Inbox","0","","0",""'
  ].join('\r\n')

  test('quoted CSV titles keep their inner whitespace; unquoted fields still get trimmed', () => {
    const items = rowsToItems(TICKTICK_CSV, 'ticktick')
    assert.equal(items.length, 2)
    assert.equal(items[0].title, '  padded title  ', 'a quoted title is preserved verbatim, no trim')
    assert.equal(items[0].list, 'Inbox', 'the quoted-but-unpadded field is unaffected')
    assert.equal(items[1].title, '"escaped" quotes inside', '"" escapes still decode to a single quote')
  })

  test('parseCsv still splits RFC 4180 basics: quoted commas, CRLF rows, BOM', () => {
    const { parseCsv } = require_('../../../src/main/import/index.js')
    const rows = parseCsv('\uFEFF"a,1","plain"\r\n"x","","y"')
    // rows carry a non-field `quoted` flag property — spread to compare the field values only
    assert.deepEqual([...rows[0]], ['a,1', 'plain'])
    assert.deepEqual([...rows[1]], ['x', '', 'y'])
  })
})

describe("installer-nsis-image-name-kill", () => {
  const readAnchor = __u12_readAnchor
  // Regression for the 0.3.0 in-app update failure ("restart to update" silently did
  // nothing): customInit killed the app with `taskkill /T`, but electron-updater spawns
  // the installer as a CHILD of the running app, so the tree-walk terminated the installer
  // itself before the install section ever ran. Proven empirically on 2026-09-10:
  // taskkill reported "terminated PID <installer> (child of PID <app>)".
  // Guard: the pre-flight kill must stay image-name based (/IM ... /F) and never carry /T.

  const nsh = readAnchor('installerNsh')

  test('customInit/customUnInit kill both historic product images (via the KillRunningInstance macro)', () => {
    assert.match(nsh, /!macro KillRunningInstance IMAGE ID[\s\S]*?taskkill \/IM "\$\{IMAGE\}" \/F/, 'the kill macro must use an image-name /F taskkill')
    assert.match(nsh, /!macro customInit[\s\S]*?!insertmacro KillRunningInstance "PickDone\.exe"/, 'customInit must kill PickDone.exe')
    assert.match(nsh, /!macro customInit[\s\S]*?!insertmacro KillRunningInstance "拾事\.exe"/, 'customInit must kill the <=0.2.1 image 拾事.exe')
    assert.match(nsh, /!macro customUnInit[\s\S]*?!insertmacro KillRunningInstance "PickDone\.exe"/, 'customUnInit must kill PickDone.exe')
    // Kill-failure visibility (2026-09-10 review P2): 0=terminated, 128=no process; anything else must
    // surface a MessageBox (no /SD so silent installs see it) and Abort before touching files.
    assert.match(nsh, /StrCmp \$R0 "0" /, 'exit code 0 must pass')
    assert.match(nsh, /StrCmp \$R0 "128" /, 'exit code 128 (no matching process) must pass')
    assert.match(nsh, /MessageBox MB_OK\|MB_ICONEXCLAMATION[\s\S]*?Abort/, 'other exit codes must surface a message and abort')
  })

  test('no taskkill line may carry /T — tree-kill reaches the updater-spawned installer and aborts the update', () => {
    const offenders = nsh.split('\n').filter(l => /taskkill/i.test(l) && /\/T(\s|$)/.test(l))
    assert.deepEqual(offenders, [], `taskkill /T found — the updater spawns this installer as a child of the app, /T walks the tree into us:\n${offenders.join('\n')}`)
  })

  test('post-kill settle window stays (file handles release before the install section)', () => {
    // [assertion-quality 2026-10-25] 800ms was a tuned value, not a contract: assert the
    // SETTLE WINDOW EXISTS in the 0.8-0.99s band instead of the exact literal — retuning
    // to 900/850ms is behavior-equivalent and must not red.
    assert.match(nsh, /Sleep [89]\d\d/, 'a ~0.8-0.99s settle Sleep after taskkill must stay')
  })

  test('install progress must be visible during the silent phases', () => {
    // On a HDD with real-time AV the assisted installer sat minutes on a motionless bar and
    // read as a hang (0.3.1 manual install, 2026-09-10 night): electron-builder opens the
    // install section with `SetDetailsPrint none` and the details box is hidden by default,
    // so the silent old-version uninstall plus extraction show a frozen bar and zero text.
    assert.match(nsh, /ShowInstDetails show/, 'the details box must open by default')
    assert.match(nsh, /!macro customCheckAppRunning/, 'stock CHECK_APP_RUNNING must be replaced so output can be re-enabled before uninstall+extract')
    assert.match(nsh, /SetDetailsPrint both/, 'detail output must be re-enabled — the template silences it with SetDetailsPrint none')
    assert.match(nsh, /DetailPrint "\$\(nsUninstallingOld\)"/, 'the silent old-version uninstall must carry a phase label')
    assert.match(nsh, /DetailPrint "\$\(nsFinishingInstall\)"/, 'the legacy-dir migration must carry a phase label')
    // Labels must exist for both installerLanguages (1033 en-US / 2052 zh-CN); a missing
    // LangString for an inserted language is a compile warning, not an error — assert both.
    for (const lang of ['1033', '2052']) {
      assert.match(nsh, new RegExp(`LangString nsUninstallingOld ${lang} `), `nsUninstallingOld needs a LangString for LANGID ${lang}`)
      assert.match(nsh, new RegExp(`LangString nsFinishingInstall ${lang} `), `nsFinishingInstall needs a LangString for LANGID ${lang}`)
    }
    // The replacement check keeps the same bounded kill semantics — no retry loops.
    assert.match(nsh, /!macro customCheckAppRunning[\s\S]*?!insertmacro KillRunningInstance "PickDone\.exe" checkA/, 'customCheckAppRunning must re-verify PickDone.exe via the bounded kill macro')
  })
})

describe("lan-sync-run-round-guard", () => {
  const require = createRequire(import.meta.url)
  const makeGuardedRound = require('../../../src/main/lan-sync/run-round-guard.js')

  const settle = (ms = 120) => new Promise(r => setTimeout(r, ms))

  function makeLogger () {
    const lines = { warn: [], info: [] }
    return {
      lines,
      warn: (...a) => lines.warn.push(a.join(' ')),
      info: (...a) => lines.info.push(a.join(' '))
    }
  }

  test('a quiet round returns the round body result directly', async () => {
    const log = makeLogger()
    const run = makeGuardedRound(async () => 42, { log })
    assert.equal(await run(), 42)
    assert.deepEqual(log.lines.info, [])
  })

  test('an overlapping call is skipped and latches exactly one follow-up round', async () => {
    const log = makeLogger()
    let release
    let calls = 0
    const results = []
    const run = makeGuardedRound(async () => { calls++; await new Promise(r => { release = r }); return calls }, { log, name: 'kickRound' })

    const first = run().then(r => results.push(['first', r]))
    await settle(10) // let the first round enter the body
    const second = await run() // overlapping: no-op
    assert.equal(second, null, 'the skipped call resolves null immediately')
    assert.ok(log.lines.info[0].includes('kickRound skipped') && log.lines.info[0].includes('previous round still in flight'))
    release()
    await first
    await settle(150) // the 50ms follow-up fires
    assert.equal(calls, 2, 'the follow-up ran once after the in-flight round settled')
  })

  test('two skips during one round still queue only ONE follow-up', async () => {
    const log = makeLogger()
    let release
    let calls = 0
    const run = makeGuardedRound(async () => { calls++; await new Promise(r => { release = r }) }, { log })
    const first = run()
    await settle(10)
    await run()
    await run()
    release()
    await first
    await settle(200)
    assert.equal(calls, 2, 'the dirty flag is boolean, not a counter')
  })

  test('a failing in-flight round rejects its own caller; the guard un-latches for reuse', async () => {
    const log = makeLogger()
    let calls = 0
    let release
    const run = makeGuardedRound(async () => {
      calls++
      if (calls === 1) { await new Promise(r => { release = r }); throw new Error('socket died') }
    }, { log })
    const first = run()
    await settle(10)
    release() // the round body now proceeds to throw
    await assert.rejects(() => first, /socket died/, 'the caller sees the failure')
    await settle(200)
    assert.equal(calls, 1, 'no follow-up was queued (no overlapping call happened)')
    await run() // the in-flight flag was cleared in the finally even on failure
    assert.equal(calls, 2, 'the guard is reusable after a failed round')
  })

  test('a follow-up rejection is demoted to a warning (never an unhandled rejection)', async () => {
    const log = makeLogger()
    let calls = 0
    let release
    let failFollowUp = false
    const run = makeGuardedRound(async () => {
      calls++
      if (calls === 1) await new Promise(r => { release = r })
      else if (failFollowUp) throw new Error('follow-up exploded')
    }, { log, name: 'syncRound' })
    const first = run()
    await settle(10)
    await run() // latch the follow-up
    failFollowUp = true
    release()
    await first
    await settle(200)
    assert.equal(calls, 2, 'the follow-up ran')
    assert.ok(log.lines.warn.some(l => l.includes('follow-up round failed') && l.includes('follow-up exploded')), 'the failure is logged')
  })
})

describe("lan-sync-startup-seeds-peer-watermarks", () => {
  const readFileSync = __u14_readFileSync
  const join = __u14_join
  const dirname = __u14_dirname
  // Execute the actual init prefix in isolation. The private setting reader in
  // lan-sync-bootstrap.js dereferences state.db, so the state must be initialized
  // BEFORE createTrackedWatermarks reads the persisted settings.
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../src/main/lan-sync-bootstrap.js'), 'utf8')
  const start = src.indexOf('function initLanSync (')
  const stop = src.indexOf('  registerOps()', start)
  assert(start >= 0 && stop > start, 'LAN init source boundary missing')

  test('LAN cold boot seeds durable per-peer progress instead of reading null state.db', () => {
    const steps = []
    const db = {call(op, args) {
      steps.push([op,args])
      assert.equal(op, 'settingsRowsAll')
      return [{key:'sync.peerWatermarks.v2',value:'{"existing-peer":17}',deleted:false}]
    }}
    const initPrefix = src.slice(start, stop) + '\n}'
    const getState = new Function('db', `
      let state = null
      const createTrackedWatermarks = () => {
        const rows = state.db.call('settingsRowsAll', {})
        const row = rows.find(r => r.key === 'sync.peerWatermarks.v2')
        return new Map(Object.entries(JSON.parse(row.value)))
      }
      ${initPrefix}
      initLanSync({db,getWindowSenders:()=>[]})
      return state
    `)
    const state = getState(db)
    assert.equal(state.db,db)
    assert.equal(state.peerWatermarks.get('existing-peer'),17)
    assert.equal(steps.length,1)
  })
})

describe("legacy-attachment-url-migration", () => {
  const mkdtempSync = __u15_mkdtempSync
  const writeFileSync = __u15_writeFileSync
  const mkdirSync = __u15_mkdirSync
  const rmSync = __u15_rmSync
  const readdirSync = __u15_readdirSync
  const readFileSync = __u15_readFileSync
  const tmpdir = __u15_tmpdir
  const join = __u15_join
  const require = createRequire(import.meta.url)
  const ROOT = fileURLToPath(new URL('../../../', import.meta.url)) // pickdone/

  const M = require(join(ROOT, 'src/main/attachment-migrate.js'))
  const punycode = require('node:punycode')
  const noopLog = { info: () => {}, warn: () => {} } // keep electron-log out of the unit run

  /** Minimal real-sqlite harness: todos(id,image,files) + meta(key,value). better-sqlite3 is
   *  the app's own driver — required lazily so a missing native build skips (not fails) these
   *  two cases with a named note. */
  let Database = null
  try { Database = require('../../../vendor/better-sqlite3-multiple-ciphers') } catch { /* vendor native build unavailable */ }

  function makeDb () {
    const db = new Database(':memory:')
    db.exec('CREATE TABLE todos (id TEXT PRIMARY KEY, image TEXT, files TEXT)')
    db.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)')
    return db
  }

  test('decodeLegacyHostKey: punycode + lowercase hosts decode; plain names pass through', () => {
    const zh = punycode.toASCII('中文截图.png') // what Chromium leaves in the HOST after IDNA
    assert.ok(zh.startsWith('xn--'), 'fixture sanity: toASCII must produce a punycode label')
    const decoded = M.decodeLegacyHostKey(zh)
    assert.ok(decoded.includes('中文截图'), 'punycode host must decode back to the original characters, got ' + decoded)
    // lowercased ASCII name: no xn-- → returned as-is (case fixed by the disk reverse-lookup)
    assert.equal(M.decodeLegacyHostKey('screenshot.png'), 'screenshot.png')
    // percent-encoded key decodes
    assert.equal(M.decodeLegacyHostKey(encodeURIComponent('截图.png')), '截图.png')
    // malformed encoding falls back to raw (attachmentPath parity)
    assert.equal(M.decodeLegacyHostKey('a%zz.png'), 'a%zz.png')
  })

  test('isLegacyHostFormUrl: only the host form is legacy', () => {
    assert.equal(M.isLegacyHostFormUrl('local://abc.png'), true)
    assert.equal(M.isLegacyHostFormUrl('local:///abc.png'), false)
    assert.equal(M.isLegacyHostFormUrl('https://x/y'), false)
    assert.equal(M.isLegacyHostFormUrl(null), false)
  })

  test('migration: punycode/legacy row is rewritten to path form against a REAL dir; unresolvable entry gets the missing marker; re-run is a no-op', { skip: !Database ? 'better-sqlite3 native build unavailable' : false }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'att-migrate-'))
    try {
      // REAL files with the REAL original names (Chinese + mixed case) — the same shapes the
      // historical incidents were reported with.
      const filesDir = join(dir, 'files')
      mkdirSync(filesDir, { recursive: true })
      const zhName = '中文截图 测试.png'
      const caseName = 'Screenshot.PNG'
      writeFileSync(join(filesDir, zhName), 'zh-bytes')
      writeFileSync(join(filesDir, caseName), 'case-bytes')

      const db = makeDb()
      const legacyZh = 'local://' + punycode.toASCII(zhName)
      const legacyCase = 'local://' + caseName.toLowerCase() // Chromium lowercased the host
      const legacyDead = 'local://gone-' + Math.random().toString(36).slice(2, 6) + '.png'
      db.prepare('INSERT INTO todos (id, image, files) VALUES (?,?,?)').run(
        't1',
        JSON.stringify([{ url: legacyZh, name: zhName, size: 8 }]),
        JSON.stringify([{ url: legacyDead, name: 'gone.png', size: 1 }, { url: legacyCase, name: caseName, size: 10 }])
      )

      const r1 = M.migrateLegacyAttachmentUrlsOnBoot(db, { listDiskNames: () => readdirSync(filesDir), log: noopLog })
      assert.equal(r1.error, null, 'boot migration must never surface an error for a healthy store: ' + r1.error)
      assert.equal(r1.scanned, 1)
      assert.equal(r1.rewritten, 2, 'both recoverable legacy urls must be rewritten')
      assert.equal(r1.missing, 1, 'the unrecoverable url must be marked missing')
      assert.equal(r1.changedRows, 1)

      const row = db.prepare('SELECT image, files FROM todos WHERE id = ?').get('t1')
      const image = JSON.parse(row.image)
      const files = JSON.parse(row.files)
      // restore success: exact on-disk names, PATH form, url decodes back verbatim
      assert.equal(image[0].url, 'local:///' + encodeURIComponent(zhName), 'Chinese name must be restored verbatim in path form, got ' + image[0].url)
      assert.equal(decodeURIComponent(image[0].url.slice(9)), zhName)
      const caseEntry = files.find(x => x.url.includes(encodeURIComponent(caseName)) || x.url.includes('Screenshot'))
      assert.ok(caseEntry, 'the case-mangled url must be rewritten')
      assert.equal(caseEntry.url, 'local:///' + encodeURIComponent(caseName), 'reverse-lookup must recover the ORIGINAL case, got ' + caseEntry.url)
      // restore failure: explicit missing marker, url preserved for future repair attempts
      const dead = files.find(x => x.missing === true)
      assert.ok(dead, 'the unrecoverable entry must carry missing: true')
      assert.equal(dead.url, legacyDead, 'the missing marker must keep the original url')

      // the rewritten urls must REALLY point at the bytes on disk
      assert.ok(readFileSync(join(filesDir, decodeURIComponent(image[0].url.slice(9)))), 'rewritten url must resolve to a real file')

      // idempotency: second boot rewrites nothing and changes no bytes
      const before = db.prepare('SELECT image, files FROM todos WHERE id = ?').get('t1')
      const r2 = M.migrateLegacyAttachmentUrlsOnBoot(db, { listDiskNames: () => readdirSync(filesDir), log: noopLog })
      const after = db.prepare('SELECT image, files FROM todos WHERE id = ?').get('t1')
      assert.equal(r2.rewritten, 0, 'second boot must rewrite nothing (idempotency contract)')
      assert.equal(r2.missing, 0, 'second boot must not re-mark (idempotency contract)')
      assert.equal(r2.changedRows, 0)
      assert.deepEqual(after, before, 'second boot must leave the rows byte-identical')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('migration: ambiguous case twins are NOT guessed and per-row poison never aborts the batch', { skip: !Database ? 'better-sqlite3 native build unavailable' : false }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'att-migrate-twins-'))
    try {
      // Synthetic twin listing: a real case-insensitive FS (win/mac) cannot even HOLD two
      // on-disk twins — the ambiguity contract is over the LISTING, which is exactly what
      // listDiskNames is injectable for (a case-sensitive volume or a synced-in listing can).
      const db = makeDb()
      db.prepare('INSERT INTO todos (id, image, files) VALUES (?,?,?)').run('t1', JSON.stringify([{ url: 'local://twin.png', name: 'twin.PNG' }]), '[]')
      db.prepare('INSERT INTO todos (id, image, files) VALUES (?,?,?)').run('t2', '{poisoned json', '[]')
      const r = M.migrateLegacyAttachmentUrlsOnBoot(db, { listDiskNames: () => ['twin.PNG', 'twin.png'], log: noopLog })
      assert.equal(r.error, null, 'poisoned rows must not fail the migration')
      assert.equal(r.changedRows, 1, 'only the healthy row is touched')
      const entry = JSON.parse(db.prepare('SELECT image FROM todos WHERE id = ?').get('t1').image)[0]
      assert.equal(entry.missing, true, 'an ambiguous twin pair must fall to the explicit missing marker, never a guessed rewrite')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('punycodeRecoverBase + resolveAttachmentCase: the canonicalized host form resolves to the REAL Chinese file', () => {
    const A = require(join(ROOT, 'src/main/attachments.js'))
    const dir = mkdtempSync(join(tmpdir(), 'att-punycode-'))
    try {
      const zhName = 'probe_1793595378041_中文probe.png'
      writeFileSync(join(dir, zhName), 'bytes')
      // the exact host string Chromium sent for this file during the live probe
      const hostForm = 'xn--probe_1793595378041_probe-kc63bv169a.png'
      assert.equal(A.punycodeRecoverBase('plain.png'), null, 'no punycode label → no recovery')
      assert.equal(A.punycodeRecoverBase(hostForm), zhName, 'the observed canonicalized host must decode back to the exact on-disk name')
      // serve boundary: literal miss → punycode candidate → the real file
      const resolved = A.resolveAttachmentCase(join(dir, hostForm))
      assert.equal(resolved, join(dir, zhName), 'resolveAttachmentCase must land on the real file for a canonicalized key')
      // the protocol handler pre-decodes the key once (%20 → space) — recovery must survive it
      const handlerKey = hostForm.replace('%20', ' ')
      assert.equal(A.punycodeRecoverBase(handlerKey), zhName, 'a handler-decoded label (space instead of %20) must still recover')
      assert.equal(A.resolveAttachmentCase(join(dir, handlerKey)), join(dir, zhName), 'recovery must land on the real file through the handler decode path')
      // a literal xn-- file keeps winning over the speculative decode (no false recovery)
      writeFileSync(join(dir, hostForm), 'literal')
      assert.equal(A.resolveAttachmentCase(join(dir, hostForm)), join(dir, hostForm), 'a literal xn--* file must win (candidate order)')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('anchor: saveAttachment guards the trailing statSync (no ghost attachment)', () => {
    const src = readFileSync(join(ROOT, 'src/main/attachments.js'), 'utf8')
    assert.ok(/try \{ size = fs\.statSync\(dest\)\.size \} catch \{ size = raw\.length \}/.test(src),
      'the trailing size stat must fall back to the in-memory byte count (dest can be conflict-renamed mid-upload)')
  })

  test('anchor: EpAttachments img-error kicks the missing-file pull once and the missing state has a labeled placeholder', () => {
    const src = readFileSync(join(ROOT, 'renderer/js/components/edit-panel/EpAttachments.vue'), 'utf8')
    // P2 sync race: first error → background pull (open-file chain) → arriveTick re-key retries the load
    assert.ok(/__pullTried/.test(src), 'the retry-once guard must exist')
    assert.ok(/onImgErr\s*\(e,\s*im\)/.test(src), 'onImgErr must receive the entry to kick its pull')
    assert.ok(/todoAPI\.openFile\(url\)/.test(src), 'the pull must ride the existing open-file missing-file chain')
    // explicit-missing placeholder (migration marker renders text, not a bare broken img)
    // w30 P1: the branch decision moved to the shared attachmentStateOf mapping (imState);
    // the placeholder branch itself is unchanged — missing-marked entries still render it.
    assert.ok(/v-else-if="imState\(im\) === 'missing'"/.test(src), 'missing-marked entries must render the placeholder branch')
    assert.ok(/attachmentMissing/.test(src), 'the placeholder must carry the bilingual attachmentMissing i18n text')
    assert.ok(/ep-img-missing/.test(src), 'the missing cell must carry its distinct class')
  })
})

describe("local-day-key-base64-import-size-helpers", () => {
  const require = createRequire(import.meta.url)
  const {
    localDayKey, strictBase64, checkImportFileSize, pendingDeleteName, classifyBackupError, IMPORT_MAX_BYTES
  } = require('../../../src/main/fix-util.js')

  /* ---- localDayKey (float-ledger "today only" clamp, fixes #7) ---- */
  test('localDayKey: local timezone YYYY-MM-DD', () => {
    // Use local-midnight components to stay timezone-independent in CI
    const d = new Date(2026, 8, 9, 23, 59, 59)
    assert.equal(localDayKey(d.getTime()), '2026-09-09')
    assert.equal(localDayKey(0), localDayKey(new Date(0).getTime()))
    assert.match(localDayKey(Date.now()), /^\d{4}-\d{2}-\d{2}$/)
  })

  /* ---- strictBase64 (attachment validation, fixes #6) ---- */
  test('strictBase64: accepts canonical base64, tolerates whitespace', () => {
    assert.equal(strictBase64('aGVsbG8='), 'aGVsbG8=') // "hello"
    assert.equal(strictBase64('aGVs bG8=\n'), 'aGVsbG8=') // whitespace stripped
    assert.equal(strictBase64('aaaa'), 'aaaa') // length%4==0 without padding is canonical
  })
  test('strictBase64: rejects non-base64 garbage, bad padding, empty', () => {
    assert.equal(strictBase64('not*valid!!'), null) // charset violation
    assert.equal(strictBase64('a'), null) // length%4 != 0
    assert.equal(strictBase64('aa=a'), null) // '=' not at the tail
    assert.equal(strictBase64('a==='), null)
    assert.equal(strictBase64(''), null)
    assert.equal(strictBase64(undefined), null)
    assert.equal(strictBase64(null), null)
  })

  /* ---- checkImportFileSize (import:pick-preview 20MB gate, fixes #8) ---- */
  test('checkImportFileSize: within cap passes, over cap returns message', () => {
    assert.equal(checkImportFileSize(1024), null)
    assert.equal(checkImportFileSize(IMPORT_MAX_BYTES), null) // exactly at cap is fine
    const err = checkImportFileSize(IMPORT_MAX_BYTES + 1)
    assert.match(err, /too large/)
    assert.match(checkImportFileSize(21 * 1024 * 1024), /20MB limit/)
  })
  test('checkImportFileSize: malformed stat input is an error, not a silent pass', () => {
    assert.match(checkImportFileSize(NaN), /cannot stat/)
    assert.match(checkImportFileSize(-1), /cannot stat/)
  })

  /* ---- pendingDeleteName (reset-data EPERM fallback, fixes #2) ---- */
  test('pendingDeleteName: prefixed, timestamped, filename sanitized', () => {
    assert.equal(pendingDeleteName('todos.db', 123), 'pending-delete-123-todos.db')
    assert.equal(pendingDeleteName('todos.db-wal', 456), 'pending-delete-456-todos.db-wal')
    // path-hostile names cannot escape userData when swept back later
    assert.equal(pendingDeleteName('..\\evil.db', 1), 'pending-delete-1-.._evil.db')
    assert.equal(pendingDeleteName('a:b?.db', 1), 'pending-delete-1-a_b_.db')
    assert.match(pendingDeleteName('x', undefined), /^pending-delete-\d+-x$/)
  })

  /* ---- classifyBackupError (backup list error state, fixes #9) ---- */
  test('classifyBackupError: missing dir is "missing", anything else is read-failed', () => {
    const e = new Error('nope'); e.code = 'ENOENT'
    assert.equal(classifyBackupError(e), 'missing')
    assert.equal(classifyBackupError({ code: 'EACCES' }), 'read-failed')
    assert.equal(classifyBackupError(new Error('EPERM-ish')), 'read-failed')
    assert.equal(classifyBackupError(null), 'read-failed')
  })
})

describe("log-formatting-backup-names-tomato-meta-helpers", () => {
  const require = createRequire(import.meta.url)
  const {
    formatLogLines, nextAvailableName, backupNameTs, sortBackupNamesNewestFirst, parseTomatoMetaBlob
  } = require('../../../src/main/fix-util.js')

  const NL = String.fromCharCode(10)

  /* ---- formatLogLines (log:write array join fix, 2026-09-10 #4) ---- */
  test('formatLogLines: joins entries with NL, not commas', () => {
    const out = formatLogLines([
      { ts: '2026-09-10T00:00:00Z', level: 'info', msg: 'a, b, c' },
      { ts: '2026-09-10T00:00:01Z', level: 'error', msg: 'boom', stack: 'Error: boom' + NL + '  at x' }
    ])
    const lines = out.split(NL)
    // entry line intact (commas preserved), then the stack appended after NL with indented lines
    assert.equal(lines[0], '[2026-09-10T00:00:00Z] [info] a, b, c')
    assert.equal(lines[1], '[2026-09-10T00:00:01Z] [error] boom')
    assert.equal(lines[2], '  Error: boom')
    assert.equal(lines[3], '    at x')
    assert.ok(!out.includes(',' + NL)) // no accidental comma joining
  })
  test('formatLogLines: empty/non-array input yields empty string', () => {
    assert.equal(formatLogLines([]), '')
    assert.equal(formatLogLines(undefined), '')
    assert.equal(formatLogLines('nope'), '')
  })

  /* ---- nextAvailableName (save-to-download overwrite fix, 2026-09-10 #7) ---- */
  test('nextAvailableName: returns target as-is when free', () => {
    assert.equal(nextAvailableName('/dl', 'a.txt', () => false), require('path').join('/dl', 'a.txt'))
  })
  test('nextAvailableName: appends (1),(2)… before extension on collision', () => {
    const taken = new Set(['/dl/a.txt', '/dl/a (1).txt'])
    const exists = p => taken.has(p.replace(/\\/g, '/'))
    assert.equal(nextAvailableName('/dl', 'a.txt', exists).replace(/\\/g, '/'), '/dl/a (2).txt')
    assert.equal(nextAvailableName('/dl', 'b.txt', exists).replace(/\\/g, '/'), '/dl/b.txt')
    // no extension: suffix before nothing
    const takenC = new Set([require('path').join('/dl', 'c'), require('path').join('/dl', 'c (1)')])
    assert.equal(nextAvailableName('/dl', 'c', p => takenC.has(p)).endsWith('c (2)'), true)
  })

  /* ---- backupNameTs / sortBackupNamesNewestFirst (dedup mis-order fix, 2026-09-10 #8) ---- */
  test('backupNameTs: parses auto-/evt- names, 0 for junk', () => {
    assert.ok(backupNameTs('auto-20260910-130000.json') > 0)
    assert.equal(backupNameTs('auto-20260910-130000.json'), backupNameTs('evt-test-20260910-130000.json')) // same instant
    assert.equal(backupNameTs('garbage.json'), 0)
  })
  test('sortBackupNamesNewestFirst: timestamp order beats lexical prefix order', () => {
    // Lexically 'auto-2026…' < 'evt-…-2026…', so .sort() mis-ranked same-day evt snapshots.
    const names = ['evt-r-20260910-120000.json', 'auto-20260910-130000.json', 'auto-20260909-010101.json']
    assert.deepEqual(sortBackupNamesNewestFirst(names), [
      'auto-20260910-130000.json',
      'evt-r-20260910-120000.json',
      'auto-20260909-010101.json'
    ])
    // does not mutate input
    assert.equal(names[0], 'evt-r-20260910-120000.json')
  })

  /* ---- parseTomatoMetaBlob (corrupt blob must not be deleted, 2026-09-10 #5) ---- */
  test('parseTomatoMetaBlob: ok:false on corrupt JSON (caller must keep the blob)', () => {
    assert.equal(parseTomatoMetaBlob('{"tomatoRecordList": [truncated').ok, false)
  })
  test('parseTomatoMetaBlob: filters invalid rows, keeps valid ones', () => {
    const r = parseTomatoMetaBlob(JSON.stringify({ tomatoRecordList: [
      { tomatoId: 't1', endTime: 123 },
      null,
      { tomatoId: 't2' }, // no endTime → filtered
      { endTime: 456 } // no tomatoId → filtered
    ] }))
    assert.equal(r.ok, true)
    assert.deepEqual(r.list, [{ tomatoId: 't1', endTime: 123 }])
    // empty list (legit) still parses ok — caller may then safely delete the blob
    assert.deepEqual(parseTomatoMetaBlob('{}').list, [])
  })
})

describe("machine-local-setting-keys-cover-device-config", () => {
  const require = createRequire(import.meta.url)
  const { isMachineLocalSettingKey, MACHINE_LOCAL_SETTING_KEYS } = require('../../../shared/machine-local-keys.mjs')

  // The float window must not persist these (W16), so a peer must not push them either.
  const DEVICE_CONFIG_KEYS = [
    'winBounds',
    'winIsMaximized',
    'closeActionMinimize',
    'closeTrayNotified',
    'appLocale',
    'enableHardwareAcceleration',
    'autoDownloadUpdates',
    'aiAllowWrite',
  ]

  test('device-config keys classify machine-local so peers cannot push them via settings ingress', () => {
    for (const key of DEVICE_CONFIG_KEYS) {
      assert.equal(isMachineLocalSettingKey(key), true, `${key} must be machine-local`)
      assert.ok(MACHINE_LOCAL_SETTING_KEYS.includes(key), `${key} must be listed in MACHINE_LOCAL_SETTING_KEYS`)
    }
  })

  test('pre-existing machine-local keys and prefix families still classify local (tighten-only)', () => {
    for (const key of [
      ...MACHINE_LOCAL_SETTING_KEYS.filter(k => !DEVICE_CONFIG_KEYS.includes(k)),
      'sync.deviceId', // identity/pairing namespace
      'securityLockPasswordHash', // securityLock* ciphertext family
      '_cliStamp', // CLI bookkeeping stamps
    ]) {
      assert.equal(isMachineLocalSettingKey(key), true, `${key} must stay machine-local`)
    }
  })

  test('user-data settings keys remain syncable (no over-tightening)', () => {
    for (const key of ['dailyTomatoTarget', 'enableTomatoFloating', 'whiteNoiseAudio', 'themeAccent']) {
      assert.equal(isMachineLocalSettingKey(key), false, `${key} must remain syncable user data`)
    }
  })
})

describe("meta-conflict-backup-prune-order", () => {
  const require = createRequire(import.meta.url)
  const { compareMetaBackupKeys } = require('../../../src/main/sync-apply.js')
  const backups = require('../../../src/main/sync-conflict-backups.js')

  const P = 'metaConflictBackup.'
  const b36 = n => n.toString(36)

  test('same-ms seq rollover orders numerically, not lexically', () => {
    const z = P + 'k.1-' + b36(35) // seq 35 → 'z'
    const ten = P + 'k.1-' + b36(36) // seq 36 → '10'
    assert.ok(String(z) > String(ten), 'lexicographic order is WRONG here (z > 10 as strings)')
    assert.ok(compareMetaBackupKeys(ten, z) > 0, 'comparator: seq 36 is NEWER than seq 35')
    assert.ok(compareMetaBackupKeys(z, ten) < 0)
  })

  test('pruneBackups keeps the freshest same-ms rolled-over snapshot, deletes the oldest', () => {
    // 22 snapshot keys for one base key, same ts ('1'), seqs 15..36 — the seq suffix rolls over
    // base-36 ('f'..'z','10'). Lexicographic sort ranks seq '10' (36) FIRST = "oldest", so the old
    // .sort() deleted the freshest snapshot; the parsed comparator deletes seq 'f' and 'g' (15,16).
    const seqs = []
    for (let s = 15; s <= 36; s++) seqs.push(s)
    const store = new Map()
    for (const s of seqs) store.set(P + 'k.1-' + b36(s), JSON.stringify({ key: 'k', value: 'v' + s, lostAt: 1 }))
    // the backup being restored (any parsable payload); 'k' holds a live value so the restore's
    // "a restore is itself reversible" re-backup (and its prune) actually runs.
    store.set(P + 'k.0-a', JSON.stringify({ key: 'k', value: 'restore-me', lostAt: 1 }))
    store.set('k', 'live')
    const deleted = []
    const call = (op, p) => {
      if (op === 'listMetaKeys') return [...store.keys()]
      if (op === 'getMeta') return store.has(p) ? store.get(p) : null
      if (op === 'setMeta') { store.set(p[0], p[1]); return }
      if (op === 'deleteMeta') { deleted.push(p); store.delete(p) ; return }
      throw new Error('unexpected op ' + op)
    }
    const ops = backups.ops(() => call)
    const r = ops.syncConflictBackupRestore({ key: P + 'k.0-a' })
    assert.equal(r.ok, true)
    // After the restore's re-backup there are 23 snapshot keys for 'k'; the prune keeps the newest
    // 20 by PARSED age → the three oldest (seq 15,16,17) must be gone; the rolled-over seq 36
    // ('10') must survive. Before the fix the lexicographic sort ranked seq '10' oldest of all.
    assert.ok(deleted.includes(P + 'k.1-' + b36(15)), 'oldest snapshot pruned')
    assert.ok(deleted.includes(P + 'k.1-' + b36(16)), 'second-oldest snapshot pruned')
    assert.ok(deleted.includes(P + 'k.1-' + b36(17)), 'third-oldest snapshot pruned')
    assert.ok(store.has(P + 'k.1-' + b36(36)),
      'red before the fix: lexicographic sort ranked the seq-rollover key ("...z" vs "...10") as OLDEST and pruned the freshest snapshot')
    assert.ok(!deleted.some(d => d.endsWith('-' + b36(36))), 'the freshest rolled-over snapshot is never pruned')
  })
})

describe("migration-v9-keeps-oldest-duplicate", () => {
  const require_ = createRequire(import.meta.url)
  const buildMigrations = require_('../../../src/main/db-migrations.js')
  const Database = require_('../../../vendor/better-sqlite3-multiple-ciphers')

  test('v9 duplicate collapse keeps the OLDEST-createdAt row for text ids (not lexicographic MIN(id))', () => {
    const d = new Database(':memory:')
    d.exec(`CREATE TABLE todos (
      id TEXT PRIMARY KEY, deleted INTEGER NOT NULL DEFAULT 0, deletedAt INTEGER NOT NULL DEFAULT 0,
      recurGroupId TEXT, scheduledDay INTEGER NOT NULL DEFAULT 0, createdAt INTEGER NOT NULL DEFAULT 0)`)
    // 'aaa' sorts FIRST lexicographically but was minted LATER; 'zzz' is the instance the repeat
    // chain continues from (oldest createdAt). MIN(id) would tombstone 'zzz' — the finding.
    d.prepare(`INSERT INTO todos (id, deleted, recurGroupId, scheduledDay, createdAt) VALUES ('zzz', 0, 'g1', 100, 1000)`).run()
    d.prepare(`INSERT INTO todos (id, deleted, recurGroupId, scheduledDay, createdAt) VALUES ('aaa', 0, 'g1', 100, 2000)`).run()
    buildMigrations(null, null) // attaches ensureRepeatDayUniqueness onto the factory function
    buildMigrations.ensureRepeatDayUniqueness(d)
    const live = d.prepare(`SELECT id FROM todos WHERE deleted = 0`).all().map(r => r.id)
    assert.deepEqual(live, ['zzz'], 'survivor = oldest createdAt (red before the fix: lexicographic MIN(id) kept aaa)')
    const dead = d.prepare(`SELECT id FROM todos WHERE deleted = 1`).all().map(r => r.id)
    assert.deepEqual(dead, ['aaa'], 'later duplicate tombstoned (recoverable), never destroyed')
    // idempotent: a second run changes nothing
    buildMigrations.ensureRepeatDayUniqueness(d)
    assert.deepEqual(d.prepare(`SELECT id FROM todos WHERE deleted = 0`).all().map(r => r.id), ['zzz'])
    d.close()
  })
})

describe("milestone-gc-non-object-elements", () => {
  const scrubMilestoneBlob = __u21_scrubMilestoneBlob
  test('milestone-gc: scrubMilestoneBlob skips null and primitive elements without throwing', () => {
    const raw = JSON.stringify([
      null,
      42,
      'corrupt-entry',
      true,
      { id: 'm1', title: 'Alpha', taskIds: ['t-dead', 't-alive'] }
    ])
    const out = scrubMilestoneBlob(raw, new Set(['t-dead']))
    assert.notEqual(out, null)
    const parsed = JSON.parse(out)
    assert.deepEqual(parsed[4].taskIds, ['t-alive'])
  })

  test('milestone-gc: scrubMilestoneBlob returns null when array has only null/primitives', () => {
    const raw = JSON.stringify([null, 0, 'x', false])
    assert.equal(scrubMilestoneBlob(raw, new Set(['t-dead'])), null)
  })
})

describe("multi-instance-lock", () => {
  const require = createRequire(import.meta.url)
  const assert = require('node:assert/strict')
  const {
    isMultiEnabled, dirScopeHash, lockRequestArgs, shouldQuitOnLockLoss, titleSuffix,
    lockRetryCount, relaunchArgv, shouldRelaunchOnLockLoss, preLockDelayMs,
    clearStaleSingletonLockFileSync,
    LOCK_RETRY_FLAG, LOCK_RETRY_MAX, LOCK_RETRY_DELAY_MS
  } = require('../../../src/main/multi-instance')

  test('default mode (no env) is byte-identical to the historical global lock call', () => {
    assert.equal(isMultiEnabled({}), false)
    assert.equal(isMultiEnabled(undefined), false)
    assert.deepEqual(lockRequestArgs({}, 'K:/any/dir'), [])
    // no arguments -> the historical app.requestSingleInstanceLock() call shape
    assert.equal(shouldQuitOnLockLoss({ granted: false }), true)
    assert.equal(titleSuffix({}, 'K:/any/dir'), '')
  })

  test('PICKDONE_MULTI=1 opts in; other values do not', () => {
    assert.equal(isMultiEnabled({ PICKDONE_MULTI: '1' }), true)
    for (const v of ['0', 'true', '', 'yes', 1]) assert.equal(isMultiEnabled({ PICKDONE_MULTI: v }), false)
  })

  test('scoped lock tags the lock holder with the data-dir hash', () => {
    const args = lockRequestArgs({ PICKDONE_MULTI: '1' }, 'K:/tmp/duo-a')
    assert.equal(args.length, 1)
    assert.equal(args[0].pickdoneMultiScope, dirScopeHash('K:/tmp/duo-a'))
    assert.match(args[0].pickdoneMultiScope, /^[0-9a-f]{8}$/)
    // different dirs -> different scopes (the whole point)
    assert.notEqual(dirScopeHash('K:/tmp/duo-a'), dirScopeHash('K:/tmp/duo-b'))
    // stable across restarts (same dir -> same scope)
    assert.equal(dirScopeHash('K:/tmp/duo-a'), dirScopeHash('K:/tmp/duo-a'))
  })

  test('a lost lock still quits in multi mode: it means a same-dir duplicate', () => {
    assert.equal(shouldQuitOnLockLoss({ granted: true }), false)
    assert.equal(shouldQuitOnLockLoss({ granted: false }), true)
  })

  test('title suffix extends the [TEST] badge path only in multi mode', () => {
    const dir = 'K:/tmp/duo-b'
    assert.equal(titleSuffix({ PICKDONE_MULTI: '1' }, dir), ' [#' + dirScopeHash(dir) + ']')
    assert.equal(titleSuffix({}, dir), '')
  })

  // --- bounded relaunch-on-lock-loss (regression: crash-restart silently no-ops) ---
  // Electron caches a failed requestSingleInstanceLock, so a stale holder right after a
  // hard kill made the next launch quit cleanly with no logs. Multi mode relaunches a
  // bounded number of times instead.

  test('lock retry count parses the argv flag and defaults to 0', () => {
    assert.equal(lockRetryCount(['electron.exe', '.', '--remote-debugging-port=1234']), 0)
    assert.equal(lockRetryCount(['electron.exe', '.', LOCK_RETRY_FLAG + '3']), 3)
    assert.equal(lockRetryCount(['electron.exe', '.', LOCK_RETRY_FLAG + 'junk']), 0)
    assert.equal(lockRetryCount(['electron.exe', '.', LOCK_RETRY_FLAG + '-1']), 0)
    assert.equal(lockRetryCount(undefined), 0)
  })

  test('relaunch argv drops the electron exe, strips stale retry flags, appends the bumped count', () => {
    const argv = ['electron.exe', '.', '--remote-debugging-port=1234']
    assert.deepEqual(relaunchArgv(argv, 1), ['.', '--remote-debugging-port=1234', LOCK_RETRY_FLAG + '1'])
    // a retry launch re-bumps from its own argv without accumulating flags
    const retryArgv = ['electron.exe', '.', LOCK_RETRY_FLAG + '1']
    assert.deepEqual(relaunchArgv(retryArgv, 2), ['.', LOCK_RETRY_FLAG + '2'])
    assert.equal(relaunchArgv(retryArgv, 2).filter(a => String(a).startsWith(LOCK_RETRY_FLAG)).length, 1)
  })

  test('relaunch on lock loss is multi-mode only and bounded', () => {
    // default mode: historical instant quit, never relaunch
    assert.equal(shouldRelaunchOnLockLoss({}, ['electron.exe', '.']), false)
    assert.equal(shouldRelaunchOnLockLoss(undefined, ['electron.exe', '.']), false)
    // multi mode: relaunch while below the cap
    assert.equal(shouldRelaunchOnLockLoss({ PICKDONE_MULTI: '1' }, ['electron.exe', '.']), true)
    assert.equal(
      shouldRelaunchOnLockLoss({ PICKDONE_MULTI: '1' }, ['electron.exe', '.', LOCK_RETRY_FLAG + (LOCK_RETRY_MAX - 1)]),
      true)
    // at the cap: give up (a real duplicate must terminate, not loop)
    assert.equal(
      shouldRelaunchOnLockLoss({ PICKDONE_MULTI: '1' }, ['electron.exe', '.', LOCK_RETRY_FLAG + LOCK_RETRY_MAX]),
      false)
  })

  test('pre-lock delay applies only to retry launches', () => {
    assert.equal(preLockDelayMs(['electron.exe', '.']), 0)
    assert.equal(preLockDelayMs(['electron.exe', '.', LOCK_RETRY_FLAG + '1']), LOCK_RETRY_DELAY_MS)
    assert.equal(LOCK_RETRY_DELAY_MS > 0, true)
    assert.equal(LOCK_RETRY_MAX >= 1, true)
  })

  // --- stale singleton lockfile clear (regression: crash-restart silently no-ops) ---
  // After a hard kill the dead instance's crashpad handler holds <userData>/lockfile
  // ~10s; Chromium then fails the lock ("Lock file can not be created! code 32") and the
  // relaunch used to quit with no window and no log.

  test('stale lockfile clear: no file reports cleared immediately', () => {
    // Nonce must be portable: the Linux CI leg has no powershell, and the old
    // `powershell ... GetRandomFileName()` nonce made this test fail there before it ever
    // reached the function under test (run 44777391947, ubuntu-latest).
    const nonce = require('node:crypto').randomUUID().slice(0, 8)
    const os = require('node:os')
    const path = require('node:path')
    const fs = require('node:fs')
    const ud = path.join(os.tmpdir(), 'mi-lock-none-' + nonce)
    fs.mkdirSync(ud, { recursive: true })
    try {
      const res = clearStaleSingletonLockFileSync(ud, { maxWaitMs: 1000, pollMs: 100 })
      assert.deepEqual(res, { cleared: true, waitedMs: 0 })
    } finally { fs.rmSync(ud, { recursive: true, force: true }) }
  })

  test('stale lockfile clear: POSIX branch refuses a PROVEN-LIVE holder and drops a dead one', () => {
    // Exercised with an explicit platform override so the Linux semantics are covered on the
    // Windows leg too — the ubuntu CI leg is the only place this branch used to run at all.
    const fs = require('node:fs')
    const os = require('node:os')
    const path = require('node:path')
    const nonce = require('node:crypto').randomUUID().slice(0, 8)

    const liveDir = path.join(os.tmpdir(), 'mi-lock-live-' + nonce)
    fs.mkdirSync(liveDir, { recursive: true })
    fs.writeFileSync(path.join(liveDir, 'lockfile'), `host-${process.pid}`)
    try {
      const res = clearStaleSingletonLockFileSync(liveDir, { platform: 'posix' })
      assert.equal(res.cleared, false, 'unlink-success is not staleness evidence on POSIX')
      assert.equal(res.liveHolder, true)
      assert.equal(fs.existsSync(path.join(liveDir, 'lockfile')), true, 'a live holder file must survive')
    } finally { fs.rmSync(liveDir, { recursive: true, force: true }) }

    const deadDir = path.join(os.tmpdir(), 'mi-lock-dead-' + nonce)
    fs.mkdirSync(deadDir, { recursive: true })
    fs.writeFileSync(path.join(deadDir, 'lockfile'), 'host-999999')
    try {
      const res = clearStaleSingletonLockFileSync(deadDir, { platform: 'posix' })
      assert.equal(res.cleared, true)
      assert.equal(fs.existsSync(path.join(deadDir, 'lockfile')), false)
    } finally { fs.rmSync(deadDir, { recursive: true, force: true }) }
  })

  test('stale lockfile clear: an unreferenced stale file is removed', () => {
    const fs = require('node:fs')
    const os = require('node:os')
    const path = require('node:path')
    const nonce = require('node:crypto').randomUUID().slice(0, 8)
    const ud = path.join(os.tmpdir(), 'mi-lock-stale-' + nonce)
    fs.mkdirSync(ud, { recursive: true })
    // pid 999999 is above every platform's pid_max in practice, so the POSIX staleness probe
    // (which refuses to unlink a PROVEN-LIVE holder) sees a dead pid on both Windows and Linux.
    // The old literal 1234 could be a live runner process on a shared CI box.
    fs.writeFileSync(path.join(ud, 'lockfile'), 'gone-host-999999')
    try {
      const res = clearStaleSingletonLockFileSync(ud, { maxWaitMs: 2000, pollMs: 100 })
      assert.equal(res.cleared, true)
      assert.equal(fs.existsSync(path.join(ud, 'lockfile')), false)
    } finally { fs.rmSync(ud, { recursive: true, force: true }) }
  })
})

describe("multi-instance-port", () => {
  const require = createRequire(import.meta.url)
  const assert = require('node:assert/strict')
  const { resolveSyncPort, DEFAULT_PORT } = require('../../../src/main/lan-sync/transport')

  test('unset/garbage env keeps the historical fixed 58471', () => {
    assert.equal(resolveSyncPort(undefined), 58471)
    assert.equal(resolveSyncPort({}), 58471)
    assert.equal(resolveSyncPort({ TODO_SYNC_PORT: '' }), 58471)
    assert.equal(resolveSyncPort({ TODO_SYNC_PORT: 'abc' }), 58471)
    assert.equal(resolveSyncPort({ TODO_SYNC_PORT: '0' }), 58471)
    assert.equal(resolveSyncPort({ TODO_SYNC_PORT: '-1' }), 58471)
    assert.equal(resolveSyncPort({ TODO_SYNC_PORT: '65536' }), 58471)
    assert.equal(resolveSyncPort({ TODO_SYNC_PORT: '58471.5' }), 58471)
  })

  test('a valid override wins', () => {
    assert.equal(resolveSyncPort({ TODO_SYNC_PORT: '58472' }), 58472)
    assert.equal(resolveSyncPort({ TODO_SYNC_PORT: '1' }), 1)
    assert.equal(resolveSyncPort({ TODO_SYNC_PORT: '65535' }), 65535)
  })

  test('module-load DEFAULT_PORT follows this process env (node default: 58471)', () => {
    // This test process does not set TODO_SYNC_PORT, so the module constant must be the canonical port.
    assert.equal(DEFAULT_PORT, resolveSyncPort(process.env))
  })
})

describe("nl-date-core-chinese-numerals-12h-validation", () => {
  const dayjs = __u24_dayjs
  const isoWeek = __u24_isoWeek
  const parseDateCore = __u24_parseDateCore
  const parseChineseNaturalDate = __u24_parseChineseNaturalDate
  const peelEnglishTime = __u24_peelEnglishTime
  dayjs.extend(isoWeek)
  const base = dayjs('2026-11-01T10:00:00')

  test('nl-date-core: NUM_RE matches Chinese numeral 二 in relative and absolute dates', () => {
    const r1 = parseDateCore('十二天后开会', base)
    assert.equal(r1.date?.format('YYYY-MM-DD'), '2026-11-13')

    const r2 = parseDateCore('二十天后交付', base)
    assert.equal(r2.date?.format('YYYY-MM-DD'), '2026-11-21')

    const r3 = parseDateCore('二周后复盘', base)
    assert.equal(r3.date?.format('YYYY-MM-DD'), '2026-11-15')

    const r4 = parseChineseNaturalDate('十二月二十日总结', base)
    assert.equal(r4.date?.format('YYYY-MM-DD'), '2026-12-20')
  })

  test('nl-date-core: peelEnglishTime rejects out-of-range 12h hours and minutes', () => {
    for (const input of ['25am standup', '3:75pm call', '0am midnight', '13pm lunch', '13:30pm sync']) {
      const res = peelEnglishTime(input)
      assert.equal(res.hasTime, false, `expected hasTime=false for "${input}"`)
      assert.equal(res.text, input, `expected unchanged text for "${input}"`)
    }
  })

  test('nl-date-core: peelEnglishTime preserves valid 12h and 24h parsing', () => {
    assert.deepEqual(peelEnglishTime('12am task'), { h: 0, min: 0, hasTime: true, text: 'task' })
    assert.deepEqual(peelEnglishTime('12pm task'), { h: 12, min: 0, hasTime: true, text: 'task' })
    assert.deepEqual(peelEnglishTime('3:30pm review'), { h: 15, min: 30, hasTime: true, text: 'review' })
    // W94 F3: the bare H:MM branch now carries the merged W88 F1 conservative guard — a bare
    // H:MM without a time-context keyword or date word is a measurement, not a clock time,
    // so a CONTEXT anchor is required for the 24h case (the 12h am/pm branch keeps matching
    // bare, its phrase is self-identifying)
    assert.deepEqual(peelEnglishTime('明天 15:45 deploy'), { h: 15, min: 45, hasTime: true, text: '明天  deploy' })
    assert.equal(peelEnglishTime('15:45 deploy').hasTime, false, 'a bare context-free H:MM stays unconsumed (W88 guard)')
  })
})
