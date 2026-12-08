/**
 * Backup/recovery contracts — device identity, empty-dump guards, restore robustness:
 *
 * 1. META_RESTORE_PREFIXES preserves sync.deviceId / sync.pairingSecret; the metaState
 *    importer routes those two keys to the settingsPut callback (settings_rows is the identity
 *    authority — lan-sync-bootstrap.settingGet reads settingsRowsAll; a meta-table put would be
 *    silently inert); without settingsPut the identity keys are honestly skipped.
 * 2. criticalBackupRowCount counts the REAL renderer dump shape (todoState as a nested JSON
 *    string), so both empty-snapshot destroy-guards (critical channel + run-auto-backup)
 *    quarantine a real-shaped EMPTY dump and keep the freshest good one.
 * 3. A plain-bak restore copy failure returns source:'error' instead of crashing startup.
 * 4. Startup JSON restore demotes rows with dangling repeatIds (parity with the
 *    SettingsDataTab restore path); no metaState segment -> demotion conservatively skipped.
 * 5. restoreMetaEntriesFromCriticalBackup restores pd.project.v2 / pd.taskProject.v2 keys;
 *    restoreTodoRowsFromCriticalBackup strips predecessor edges pointing outside the dump,
 *    keeps array-shaped predecessors and leaves unparseable columns verbatim.
 *
 * Run: node --test tests/unit/main/recovery-identity-and-empty-dump-guards.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const dbRecovery = require_(path.resolve(import.meta.dirname, '../../../src/main/dbRecovery.cjs'))

/** Real renderer dump shape (todoBackup.buildBackupDump): segments are NESTED JSON STRINGS. */
function realDump ({ todoList = [], recycleList = [], metaEntries = [] } = {}) {
  return JSON.stringify({
    backup: {
      schemaV: 1,
      todoState: JSON.stringify({ schemaV: 1, todoList, recycleList }),
      metaState: metaEntries.length ? JSON.stringify({ schemaV: 1, entries: metaEntries }) : undefined
    }
  })
}

test('criticalBackupRowCount counts the REAL renderer dump shape (nested JSON string)', () => {
  const good = realDump({ todoList: [{ taskId: 'a' }], recycleList: [{ taskId: 'b' }] })
  assert.equal(dbRecovery.criticalBackupRowCount(good), 2, 'red before the fix: a nested-string todoState always counted 0')
  assert.equal(dbRecovery.criticalBackupRowCount(realDump()), 0, 'a genuinely empty dump still counts 0')
  assert.equal(dbRecovery.criticalBackupRowCount(realDump({ todoList: [{ taskId: 'a' }] })), 1)
  // legacy object shape still counts (back-compat)
  assert.equal(dbRecovery.criticalBackupRowCount(JSON.stringify({ backup: { todoState: { todoList: [{ taskId: 'x' }] } } })), 1)
  assert.equal(dbRecovery.criticalBackupRowCount('garbage {{{'), 0)
})

test('writeCriticalStateBackupAtomic quarantines a real-shaped EMPTY dump and keeps the good one', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'f1-crit-'))
  try {
    const good = realDump({ todoList: [{ taskId: 'a' }] })
    assert.equal(dbRecovery.writeCriticalStateBackupAtomic(root, good), path.join(root, 'critical-state-backup.json'))
    const empty = realDump()
    const landed = dbRecovery.writeCriticalStateBackupAtomic(root, empty)
    assert.notEqual(landed, path.join(root, 'critical-state-backup.json'), 'red before the fix: the counter read 0 on BOTH sides, so the empty dump overwrote the good backup')
    assert.ok(/critical-state-backup\.empty-/.test(landed), 'the empty dump is quarantined to a side file')
    assert.equal(fs.readFileSync(path.join(root, 'critical-state-backup.json'), 'utf8'), good, 'the freshest good recovery source survives')
  } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }) }
})

test('META_RESTORE_PREFIXES preserves sync.deviceId / sync.pairingSecret (identity survive a JSON restore)', () => {
  const wl = dbRecovery.META_RESTORE_PREFIXES
  assert.ok(wl.includes('sync.deviceId'), 'red before the fix: a JSON restore minted a fresh deviceId and broke every peer pairing/watermark')
  assert.ok(wl.includes('sync.pairingSecret'), 'pairing secret rides with the identity or peers cannot re-authenticate')
  // machine-local display name / local sync config must NOT cross the restore
  assert.ok(!wl.some(p => p.startsWith('sync.deviceName')), 'donor device name is machine-local branding, never restored')
})

test('restoreMetaEntriesFromCriticalBackup routes identity keys to settingsPut, not metaPut', () => {
  const metaPuts = []
  const settingsPuts = []
  const raw = { backup: { metaState: JSON.stringify({ schemaV: 1, entries: [
    { key: 'sync.deviceId', value: 'dev-uuid-1' },
    { key: 'sync.pairingSecret', value: 'sekret' },
    { key: 'userTags', value: '["x"]' }
  ] }) } }
  const n = dbRecovery.restoreMetaEntriesFromCriticalBackup(raw, pair => metaPuts.push(pair), pair => settingsPuts.push(pair))
  assert.equal(n, 3)
  assert.deepEqual(metaPuts.map(p => p[0]), ['userTags'], 'identity keys must NOT land in the meta table (wrong table — inert)')
  assert.deepEqual(settingsPuts, [['sync.deviceId', 'dev-uuid-1'], ['sync.pairingSecret', 'sekret']])
})

test('without settingsPut the identity keys are honestly skipped (no wrong-table write)', () => {
  const metaPuts = []
  const raw = { backup: { metaState: JSON.stringify({ schemaV: 1, entries: [{ key: 'sync.deviceId', value: 'dev' }] }) } }
  const n = dbRecovery.restoreMetaEntriesFromCriticalBackup(raw, pair => metaPuts.push(pair))
  assert.equal(n, 0)
  assert.equal(metaPuts.length, 0)
})

test('a plain-bak copy failure surfaces source:"error" instead of crashing startup', () => {
  const durable = require_(path.resolve(import.meta.dirname, '../../../src/main/durable-fs'))
  const orig = durable.writeFileDurable
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'f1-plain-'))
  try {
    // corrupt main db (no SQLite magic) + usable plain-bak + no JSON → plain-bak branch
    fs.writeFileSync(path.join(root, 'todos.db'), Buffer.alloc(100, 7))
    fs.writeFileSync(path.join(root, 'todos.db.plain-bak'), 'SQLite format 3\x00' + 'x'.repeat(84))
    durable.writeFileDurable = () => { throw new Error('ENOSPC: no space left on device') }
    const r = dbRecovery.attemptDbRecovery(root)
    assert.equal(r && r.source, 'error', 'red before the fix: the bare copyFileSync call propagated ENOSPC out of attemptDbRecovery and crashed startup')
    assert.ok(/plain-bak restore copy failed/.test(r.label), 'the error text reaches the recovery dialog')
    assert.ok(fs.existsSync(path.join(root, 'todos.db.plain-bak')), 'the backup is preserved for manual salvage')
  } finally {
    durable.writeFileDurable = orig
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('startup JSON restore demotes rows with dangling repeatIds (parity with SettingsDataTab)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'f1-demote-'))
  try {
    fs.mkdirSync(path.join(root, 'backups'), { recursive: true })
    fs.writeFileSync(path.join(root, 'backups', 'critical-state-backup.json'), realDump({
      todoList: [{ taskId: 't1', repeatId: 'r1' }, { taskId: 't2', repeatId: 'r9' }],
      metaEntries: [{ key: 'repeatRule:r1', value: '{"id":"r1"}' }]
    }))
    const upserts = []
    const report = dbRecovery.restoreSegmentsFromCriticalBackup(root, list => upserts.push(...list))
    assert.equal(report.tasks, 2)
    const t1 = upserts.find(t => t.taskId === 't1')
    const t2 = upserts.find(t => t.taskId === 't2')
    assert.equal(t1.repeatId, 'r1', 'a repeatId backed by a repeatRule in the same backup is kept')
    assert.equal(t2.repeatId, null, 'red before the fix: the startup path imported a dangling repeatId (UI path already demoted)')
    assert.equal(report.imported, 2, 'demotion does not zero out the import count (proved gate must stay reachable)')
  } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }) }
})

test('no metaState segment in the backup → demotion conservatively skipped', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'f1-demote2-'))
  try {
    fs.mkdirSync(path.join(root, 'backups'), { recursive: true })
    fs.writeFileSync(path.join(root, 'backups', 'critical-state-backup.json'), realDump({
      todoList: [{ taskId: 't1', repeatId: 'r1' }]
    }))
    const upserts = []
    dbRecovery.restoreSegmentsFromCriticalBackup(root, list => upserts.push(...list))
    assert.equal(upserts[0].repeatId, 'r1', 'an old backup without meta state must not lose its repeat rules')
  } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }) }
})

/* ---------- W80-F3: project-v2 entities survive the disaster restore ---------- */

test('restoreMetaEntriesFromCriticalBackup restores pd.project.v2 / pd.taskProject.v2 entries', () => {
  const metaPuts = []
  const raw = { backup: { metaState: JSON.stringify({ schemaV: 1, entries: [
    { key: 'pd.project.v2:prj_legacy_7', value: '{"id":"prj_legacy_7","name":"Work"}' },
    { key: 'pd.taskProject.v2:task-1', value: '"prj_legacy_7"' },
    { key: 'pd.taskProject.v2:task-2', value: '"prj_native_9"' }
  ] }) } }
  const n = dbRecovery.restoreMetaEntriesFromCriticalBackup(raw, pair => metaPuts.push(pair))
  assert.equal(n, 3, 'red before the fix: the whitelist dropped both prefixes, so projects and every task assignment were lost on restore')
  assert.deepEqual(metaPuts.map(p => p[0]).sort(), ['pd.project.v2:prj_legacy_7', 'pd.taskProject.v2:task-1', 'pd.taskProject.v2:task-2'])
})

/* ---------- W80-F3: restore strips dangling predecessor edges ---------- */

/* W80-F3 fixture: the todoState importer is not re-exported through the dbRecovery facade —
 * load the pure-with-callbacks module directly (w32-f2-maintenance-fixes precedent). */
const restoreModule = require_(path.resolve(import.meta.dirname, '../../../src/main/db-recovery-restore.cjs'))({
  parseSegment: seg => {
    let o = seg || {}
    if (typeof o === 'string') { try { o = JSON.parse(o) } catch { return {} } }
    return o
  },
  criticalBackupPath: ud => path.join(ud, 'critical-state-backup.json'),
  logWarn: () => {},
  SUPPORTED_SCHEMA_V: 1,
  attLoss: {}
})

test('restoreTodoRowsFromCriticalBackup strips predecessor edges pointing outside the restore', () => {
  const imported = []
  const raw = { backup: { todoState: JSON.stringify({ schemaV: 1, todoList: [
    { taskId: 'a', taskContent: 'A', predecessors: '["b","ghost-id"]' },
    { taskId: 'b', taskContent: 'B', predecessors: '["a"]' },
    // the purged row `c` is filtered out by the taskId-less filter: nothing may keep pointing at it
    { taskId: '', taskContent: 'dropped row' }
  ], recycleList: [] }) } }
  const n = restoreModule.restoreTodoRowsFromCriticalBackup(raw, rows => imported.push(...rows))
  assert.equal(n, 2, 'only rows with a taskId import')
  const a = imported.find(r => r.taskId === 'a')
  assert.deepEqual(JSON.parse(a.predecessors), ['b'], 'red before the fix: the dangling edge survived verbatim')
  const b = imported.find(r => r.taskId === 'b')
  assert.deepEqual(JSON.parse(b.predecessors), ['a'], 'edges inside the restored set are kept verbatim')
})

test('restore keeps array-shaped predecessors and leaves unparseable columns verbatim', () => {
  const imported = []
  const raw = { backup: { todoState: JSON.stringify({ schemaV: 1, todoList: [
    { taskId: 'x', taskContent: 'X', predecessors: ['y', 'ghost'] },
    { taskId: 'y', taskContent: 'Y', predecessors: 'not-json{{' }
  ] }) } }
  restoreModule.restoreTodoRowsFromCriticalBackup(raw, rows => imported.push(...rows))
  const x = imported.find(r => r.taskId === 'x')
  assert.deepEqual(JSON.parse(x.predecessors), ['y'], 'array-shaped input is normalized and stripped the same way')
  const y = imported.find(r => r.taskId === 'y')
  assert.equal(y.predecessors, 'not-json{{', 'a malformed predecessors column is left for the writer-side guard, not corrupted further')
})
