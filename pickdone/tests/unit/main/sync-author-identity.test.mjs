/* Sync-author identity chain regression tests (W78 F1, db identity/sync domain):
 *   Identity-1  a JSON-encoded (quoted) stored sync.deviceId yields a BARE syncAuthor on the
 *               boot re-stamp path — before the fix, db.init re-opened an existing db and fed
 *               the raw stored '"<uuid>"' into setSyncAuthor, splitting the author namespace
 *               vs the clean forms loadClock/relay-bootstrap author with
 *   Identity-2  setSyncAuthor is a defensive chokepoint: even a quoted or whitespace-padded
 *               input stamps the bare id (NULL-safe reset)
 *   Identity-3  mid-session critical-backup restore of sync.deviceId re-stamps the author
 *               with the restored bare id (previously the dead pre-restore id kept authoring)
 *   Identity-4  db/rows.js exports each name exactly once (single superset export — the old
 *               duplicate module.exports made the first list silently dead)
 * Real better-sqlite3 via db.init on fresh temp dirs (d11-tombstone-stamps pattern — never
 * the real %APPDATA% profile).
 * Run: node --test tests/unit/main/sync-author-identity.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
const dbRows = require_('../../../src/main/db/rows.js')
const dbRecovery = require_('../../../src/main/dbRecovery.cjs')

function freshDir (label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sync-author-' + label + '-'))
}

// ---------- Identity-1: quoted stored deviceId -> bare syncAuthor on boot ----------

test('Identity-1: boot re-stamp authors with the bare id from a JSON-encoded stored deviceId', () => {
  const dir = freshDir('bootstamp')
  db.init(dir) // first boot: fresh db has no identity yet (author stays NULL until ensureIdentity)
  assert.equal(dbRows.selfSyncAuthor(), null, 'no identity on a fresh db -> NULL author')
  // Mint the identity through the sanctioned settings door: it stores the value JSON-encoded
  // ('"boot-dev-1"' on disk) — exactly the stored shape the boot read must unwrap.
  require_('../../../src/main/command-bus').commit('setting', 'put', { key: 'sync.deviceId', value: 'boot-dev-1' })
  db.close()
  db.init(dir) // second boot: the W78 bug fed the raw stored '"boot-dev-1"' into setSyncAuthor
  assert.equal(dbRows.selfSyncAuthor(), 'boot-dev-1', 're-boot must stamp the BARE id (unquoted)')
  // Observable consequence: a local write is authored with the bare id, not a quoted one.
  db.call('upsert', { taskId: 'sa1', taskContent: 'author probe', updateTime: Date.now() })
  const Database = require_('../../../vendor/better-sqlite3-multiple-ciphers')
  const key = fs.readFileSync(path.join(dir, 'db.key'), 'utf8').trim()
  const d = new Database(path.join(dir, 'todos.db'))
  d.pragma(`key='${key}'`)
  d.prepare('SELECT count(*) FROM sqlite_master').get() // decrypt probe
  const row = d.prepare("SELECT syncAuthor FROM todos WHERE id='sa1'").get()
  d.close()
  assert.equal(row.syncAuthor, 'boot-dev-1', 'row syncAuthor must equal the bare boot id')
  db.close()
})

test('Identity-1b: coerceDeviceId unwraps the JSON string form and tolerates legacy raw values', () => {
  assert.equal(dbRows.coerceDeviceId('"uuid-1"'), 'uuid-1')
  assert.equal(dbRows.coerceDeviceId('uuid-legacy'), 'uuid-legacy', 'legacy raw value passes through')
  assert.equal(dbRows.coerceDeviceId(' "padded" '), 'padded')
  assert.equal(dbRows.coerceDeviceId(''), null)
  assert.equal(dbRows.coerceDeviceId(null), null)
  assert.equal(dbRows.coerceDeviceId(undefined), null)
})

// ---------- Identity-2: setSyncAuthor defensive chokepoint ----------

test('Identity-2: setSyncAuthor stamps the bare id even from quoted input; null resets', () => {
  dbRows.setSyncAuthor('"quoted-dev"')
  assert.equal(dbRows.selfSyncAuthor(), 'quoted-dev')
  dbRows.setSyncAuthor('bare-dev')
  assert.equal(dbRows.selfSyncAuthor(), 'bare-dev')
  dbRows.setSyncAuthor(null)
  assert.equal(dbRows.selfSyncAuthor(), null, 'null reset -> NULL author (pre-identity posture)')
})

// ---------- Identity-3: restore re-stamp ----------

test('Identity-3: restoring sync.deviceId re-stamps the author with the restored bare id', () => {
  dbRows.setSyncAuthor('dead-pre-restore-id')
  const puts = []
  const n = dbRecovery.restoreMetaEntriesFromCriticalBackup(
    { backup: { metaState: JSON.stringify({ schemaV: 1, entries: [
      { key: 'sync.deviceId', value: '"restored-dev-9"' },
      { key: 'userTags', value: '["urgent"]' }
    ] }) } },
    pair => puts.push(pair), // metaPut
    pair => puts.push(pair) // settingsPut (identity keys route here)
  )
  assert.equal(n, 2, 'both whitelisted entries restored')
  assert.ok(puts.some(p => p[0] === 'sync.deviceId'), 'sync.deviceId went through the settings door')
  assert.equal(dbRows.selfSyncAuthor(), 'restored-dev-9',
    'mid-session restore must re-stamp the author with the restored (unwrapped) id')
})

// ---------- Identity-4: rows.js single-export sanity ----------

test('Identity-4: db/rows.js exports one superset — first-list and keyword names all live', () => {
  const names = Object.keys(dbRows)
  assert.equal(new Set(names).size, names.length, 'no duplicate export names')
  for (const n of ['normalizeContent', 'parseOffsets', 'parseReminders', 'packReminders',
    'rowToTodo', 'rowToCategory', 'todoToRow', 'setSyncAuthor', 'selfSyncAuthor',
    'coerceDeviceId', 'matchTodoKeywordTerms', 'matchTodoKeyword', 'keywordLimitWindow', 'KEYWORD_SCAN_CEILING']) {
    assert.notEqual(dbRows[n], undefined, 'export ' + n + ' must be present exactly once')
  }
  assert.deepEqual(dbRows.matchTodoKeywordTerms('  Hello  world '), ['hello', 'world'],
    'keyword matcher (from the formerly-dead second export) stays functional')
})
