/*
 * Unit tests for src/main/db/plain-bak.cjs — the todos.db.plain-bak retention policy.
 * The plaintext pre-encryption snapshot is a disaster-recovery asset only until one
 * fully-successful encrypted boot proves the encrypted library readable; after the grace
 * window it is purged (together with its -wal/-shm siblings) so it cannot travel with a
 * synced encrypted library. Exercises the factory against a FAKE db handle (prepare/get/run
 * over an in-memory meta map) and a real temp dir, covering: no snapshot, first boot arming,
 * fresh stamp, grace expiry, poisoned marker, failed init (SELECT failure), grace
 * configuration seams, and the best-effort per-file purge failure.
 * Run: node --test tests/integration/main/plainbak-retention.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const makePlainBak = require('../../../src/main/db/plain-bak.cjs')

const MARKER = 'enc.plainBakMigratedAt'
const DAY = 86400000

const silentLog = { info: () => {}, warn: () => {}, error: () => {} }

/** Fake db handle serving `SELECT value FROM meta WHERE key = ?` and the marker upsert. */
function fakeDb (meta = new Map(), { failSelect = false, failUpsert = false } = {}) {
  return {
    meta,
    prepare (sql) {
      if (sql.startsWith('SELECT')) {
        return {
          get (key) {
            if (failSelect) throw new Error('meta table unreadable')
            return meta.has(key) ? { value: meta.get(key) } : undefined
          }
        }
      }
      return {
        run (key, value) {
          if (failUpsert) throw new Error('meta table is read-only')
          meta.set(key, String(value))
        }
      }
    }
  }
}

function makeTmpWithBak () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plainbak-'))
  const bak = path.join(dir, 'todos.db.plain-bak')
  fs.writeFileSync(bak, 'plaintext snapshot')
  return { dir, bak, file: path.join(dir, 'todos.db') }
}

function cleanup ({ dir }) {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
}

test('plainBakGraceMs: 30-day default, env override, test seam override', () => {
  const db = fakeDb()
  const mod = makePlainBak({ getDb: () => db, log: silentLog })
  assert.equal(mod.plainBakGraceMs(), 30 * DAY, 'default grace window is 30 days')
  process.env.PICKDONE_PLAINBAK_GRACE_MS = '5000'
  assert.equal(mod.plainBakGraceMs(), 5000, 'the config-driven escape hatch wins')
  delete process.env.PICKDONE_PLAINBAK_GRACE_MS
  mod.__setPlainBakGraceForTests(0)
  assert.equal(mod.plainBakGraceMs(), 0, 'the test seam wins over everything')
  mod.__setPlainBakGraceForTests(-4)
  assert.equal(mod.plainBakGraceMs(), 30 * DAY, 'a negative seam value falls back to the default')
  mod.__setPlainBakGraceForTests('not-a-number')
  assert.equal(mod.plainBakGraceMs(), 30 * DAY, 'a non-numeric seam value falls back to the default')
})

test('no snapshot on disk: the check is a no-op that arms nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plainbak-'))
  try {
    const db = fakeDb()
    const mod = makePlainBak({ getDb: () => db, log: silentLog })
    mod.maybeRetirePlainBak(path.join(dir, 'todos.db'), 1000000)
    assert.equal(db.meta.size, 0, 'no marker written without a snapshot')
  } finally {
    cleanup({ dir })
  }
})

test('first successful boot arms the marker and KEEPS the snapshot', () => {
  const ctx = makeTmpWithBak()
  try {
    const db = fakeDb()
    const mod = makePlainBak({ getDb: () => db, log: silentLog })
    mod.__setPlainBakGraceForTests(30 * DAY)
    mod.maybeRetirePlainBak(ctx.file, 1000000)
    assert.equal(db.meta.get(MARKER), '1000000', 'the grace clock is armed at end-of-init, not at migration time')
    assert.ok(fs.existsSync(ctx.bak), 'snapshot kept for the grace window')
  } finally {
    cleanup(ctx)
  }
})

test('a fresh stamp inside the grace window keeps the snapshot', () => {
  const ctx = makeTmpWithBak()
  try {
    const db = fakeDb(new Map([[MARKER, '900000']]))
    const mod = makePlainBak({ getDb: () => db, log: silentLog })
    mod.__setPlainBakGraceForTests(30 * DAY)
    mod.maybeRetirePlainBak(ctx.file, 900000 + 29 * DAY)
    assert.ok(fs.existsSync(ctx.bak), 'inside the grace window the snapshot survives')
    assert.equal(db.meta.get(MARKER), '900000', 'the stamp is not refreshed mid-window')
  } finally {
    cleanup(ctx)
  }
})

test('an expired grace window purges the snapshot and its -wal/-shm siblings', () => {
  const ctx = makeTmpWithBak()
  try {
    fs.writeFileSync(ctx.bak + '-wal', 'wal')
    fs.writeFileSync(ctx.bak + '-shm', 'shm')
    const db = fakeDb(new Map([[MARKER, '900000']]))
    const mod = makePlainBak({ getDb: () => db, log: silentLog })
    mod.__setPlainBakGraceForTests(30 * DAY)
    mod.maybeRetirePlainBak(ctx.file, 900000 + 31 * DAY)
    assert.ok(!fs.existsSync(ctx.bak), 'snapshot purged')
    assert.ok(!fs.existsSync(ctx.bak + '-wal') && !fs.existsSync(ctx.bak + '-shm'), 'sidecar files purged too')
    assert.equal(db.meta.get(MARKER), '900000', 'the marker survives the purge (harmless; no snapshot left)')
  } finally {
    cleanup(ctx)
  }
})

test('a poisoned (non-numeric) marker keeps the snapshot: fail-safe over fail-destructive', () => {
  const ctx = makeTmpWithBak()
  try {
    const db = fakeDb(new Map([[MARKER, 'not-a-timestamp']]))
    const mod = makePlainBak({ getDb: () => db, log: silentLog })
    mod.maybeRetirePlainBak(ctx.file, 9999999999999)
    assert.ok(fs.existsSync(ctx.bak), 'poisoned marker -> snapshot kept')
  } finally {
    cleanup(ctx)
  }
})

test('a failed boot (meta SELECT throws) keeps the snapshot and writes no marker', () => {
  const ctx = makeTmpWithBak()
  try {
    const db = fakeDb(new Map(), { failSelect: true })
    const mod = makePlainBak({ getDb: () => db, log: silentLog })
    mod.maybeRetirePlainBak(ctx.file, 1000000)
    assert.ok(fs.existsSync(ctx.bak), 'a broken recovery chain must not lose the snapshot')
    assert.equal(db.meta.size, 0, 'no marker armed on a failed boot')
  } finally {
    cleanup(ctx)
  }
})

test('a per-file purge failure is best-effort: the marker stays so the sweep retries next boot', () => {
  const ctx = makeTmpWithBak()
  try {
    // A DIRECTORY at the -wal path makes fs.rmSync({force:true} throw (EISDIR/EPERM on both platforms).
    fs.mkdirSync(ctx.bak + '-wal')
    const warns = []
    const db = fakeDb(new Map([[MARKER, '900000']]))
    const mod = makePlainBak({ getDb: () => db, log: { ...silentLog, warn: m => warns.push(String(m)) } })
    mod.__setPlainBakGraceForTests(0)
    mod.maybeRetirePlainBak(ctx.file, 1000000)
    assert.equal(db.meta.get(MARKER), '900000', 'the marker stays so the sweep retries on the next successful boot')
    assert.ok(warns.some(w => w.includes('plain-bak purge failed')), 'the purge failure is surfaced as a warning')
    assert.ok(fs.existsSync(ctx.bak + '-wal'), 'the failing file is left in place')
    assert.ok(!fs.existsSync(ctx.bak), 'the sibling snapshot file itself was still purged')
  } finally {
    cleanup(ctx)
  }
})
