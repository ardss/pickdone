/** encryptedProbe's DECRYPT-PROBE phase (PRAGMA key + first page read of sqlite_master) applies
 *  the same transient-evidence split as the OPEN phase: a read failure whose message smells
 *  transient (disk i/o error / SQLITE_IOERR / EBUSY / EPERM / lock hold) carries NO decryption
 *  verdict and answers 'unknown' (conservative), never 'no' ("genuinely corrupt") — 'no'
 *  authorizes rename + stale-backup rollback of a possibly-healthy encrypted db. A GENUINE
 *  decrypt failure still answers 'no'.
 *  Failure injection: the vendor driver's require-cache entry is swapped for a stub whose
 *  constructor and PRAGMA succeed but whose first page read throws.
 *  Run: node --test tests/unit/main/dbrecovery-probe-transient-read.test.mjs */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { createRequire } from 'module'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const require_ = createRequire(import.meta.url)
const dbRecovery = require_(path.join(ROOT, 'src/main/dbRecovery.cjs'))
const vendorId = require_.resolve(path.join(ROOT, 'vendor/better-sqlite3-multiple-ciphers'))
const realExports = require_(vendorId)

const KEY = 'c'.repeat(64)

// Swap the driver the probe loads: constructor + pragma succeed (open phase passed, key
// accepted), the FIRST PAGE READ throws the injected message.
let readError = null
let opened = 0
function installDriverStub () {
  readError = null; opened = 0
  require_.cache[vendorId].exports = class FakeDb {
    constructor () { opened++ }
    pragma () { /* key accepted at pragma time, like a real open */ }
    prepare () { throw readError }
    close () {}
  }
}
function restoreDriver () { require_.cache[vendorId].exports = realExports }

function makeEncryptedDb (ud, keyHex) {
  fs.writeFileSync(path.join(ud, 'db.key'), keyHex + '\n', 'utf8')
  const db = new realExports(path.join(ud, 'todos.db'))
  db.pragma(`key='${keyHex}'`)
  db.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)')
  db.close()
}

test('read-phase transient page-read error (disk i/o) probes unknown, never no', () => {
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'w95-probe-read-'))
  installDriverStub()
  try {
    makeEncryptedDb(ud, KEY)
    readError = new Error('SQLITE_IOERR: disk I/O error on first page read (simulated transient hold)')
    const probe = dbRecovery.encryptedProbe(path.join(ud, 'todos.db'), path.join(ud, 'db.key'))
    assert.equal(opened, 1, 'the open phase succeeded (probe reached the read phase)')
    assert.equal(probe, 'unknown', 'a transient read failure is inconclusive — red before the fix: it answered no')
    assert.notEqual(probe, 'no', 'a transient read failure must NEVER authorize quarantine')
  } finally { restoreDriver(); fs.rmSync(ud, { recursive: true, force: true, maxRetries: 3 }) }
})

test('read-phase transient lock/EBUSY evidence also probes unknown (regex parity with the open phase)', () => {
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'w95-probe-lock-'))
  installDriverStub()
  try {
    makeEncryptedDb(ud, KEY)
    for (const msg of ['database is locked', 'SQLITE_BUSY: file held (EBUSY)', 'operation failed (EPERM)']) {
      readError = new Error(msg)
      assert.equal(dbRecovery.encryptedProbe(path.join(ud, 'todos.db'), path.join(ud, 'db.key')), 'unknown',
        'lock-held evidence must stay inconclusive: ' + msg)
    }
  } finally { restoreDriver(); fs.rmSync(ud, { recursive: true, force: true, maxRetries: 3 }) }
})

test('a GENUINE read-phase decrypt failure still answers no (quarantine path stays reachable)', () => {
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'w95-probe-genuine-'))
  installDriverStub()
  try {
    makeEncryptedDb(ud, KEY)
    readError = new Error('file is not a database (wrong key material)')
    assert.equal(dbRecovery.encryptedProbe(path.join(ud, 'todos.db'), path.join(ud, 'db.key')), 'no',
      'non-transient decrypt failure must keep the recovery path available')
  } finally { restoreDriver(); fs.rmSync(ud, { recursive: true, force: true, maxRetries: 3 }) }
})

test('end-to-end: a transient read failure declines recovery — the healthy db stays in place', () => {
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'w95-probe-e2e-'))
  installDriverStub()
  try {
    makeEncryptedDb(ud, KEY)
    fs.writeFileSync(path.join(ud, 'critical-state-backup.json'), JSON.stringify({ backup: { todoState: { schemaV: 1, todoList: [{ taskId: 'stale' }], recycleList: [] } } }), 'utf8')
    readError = new Error('SQLITE_IOERR: disk I/O error (simulated transient page-read hold)')
    const r = dbRecovery.attemptDbRecovery(ud, () => { throw new Error('init still failing') })
    assert.equal(r && r.source, 'transient', 'an inconclusive probe must decline the rename+rollback')
    assert.ok(fs.existsSync(path.join(ud, 'todos.db')), 'the healthy encrypted db stays in place')
    assert.equal(fs.readdirSync(ud).filter(f => f.includes('.corrupt-')).length, 0, 'no quarantine happened')
  } finally { restoreDriver(); fs.rmSync(ud, { recursive: true, force: true, maxRetries: 3 }) }
})
