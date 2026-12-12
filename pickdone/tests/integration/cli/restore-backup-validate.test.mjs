/**
 * CLI `restore-backup` validates the REAL dump shape and discovers from the REAL backup dir:
 *   - a renderer-shape dump (segments nested under dump.backup.* as JSON strings) validates with
 *     real counts (todos = todoList + recycleList); non-dump JSON is rejected;
 *   - a schemaV>1 segment is SNAPSHOT_FUTURE on the counted and the non-counted segments alike;
 *   - discovery lists snapshots from the user-chosen settings.backupDir.
 * Spawns the real CLI against an isolated temp DB.
 * Run: node --test tests/live/cli/restore-backup-validate.test.mjs
 */
import { test } from 'vitest'
import path from 'node:path'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-cli-restorebak-')
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
import { createRequire } from 'module'
import { isolatedTmpDir } from '../../support/tmp-dir.mjs'
const require_ = createRequire(import.meta.url)
const dbm = require_(path.join(ROOT, 'src/main/db.js'))
dbm.init(process.env.TODO_DB_DIR)

const cliPath = path.join(ROOT, 'cli', 'pickdone.js')
const runCli = args => JSON.parse(execFileSync(process.execPath, [cliPath, ...args], { timeout: 180000, encoding: 'utf8' })).data
const runCliFail = args => {
  try { execFileSync(process.execPath, [cliPath, ...args], { timeout: 180000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); return null } catch (e) {
    try { return JSON.parse(e.stderr || e.stdout) } catch { return { error: 'UNKNOWN', message: String(e.message) } }
  }
}

function realDump ({ todos = 3, cats = 2, schemaV = 1 } = {}) {
  return JSON.stringify({
    backup: {
      settingsState: JSON.stringify({ backupDir: '', schemaV: 1 }),
      todoState: JSON.stringify({
        schemaV, version: 0, remoteVersion: 0, todayTimestamp: Date.now(), todosVersion: '0', isSyncing: false, views: {},
        todoList: Array.from({ length: todos }, (_, i) => ({ taskId: 'rt' + i, taskContent: '任务' + i })),
        recycleList: [{ taskId: 'rb1', taskContent: '回收站', delete: true }]
      }),
      tomatoRecords: JSON.stringify([]),
      categoryState: JSON.stringify({ schemaV, list: Array.from({ length: cats }, (_, i) => ({ categoryId: i + 1, categoryName: '分类' + i })) })
    }
  })
}

test('a real renderer-shape dump validates with real counts (todos = todoList+recycleList)', () => {
  const f = path.join(process.env.TODO_DB_DIR, 'real-dump.json')
  fs.writeFileSync(f, realDump({ todos: 3, cats: 2 }))
  const out = runCli(['restore-backup', f, '--json'])
  assert.equal(out.todos, 4, '3 main + 1 recycle row counted from the real todoState segment (old code: null)')
  assert.equal(out.categories, 2, 'categories counted from the real categoryState segment')
  assert.ok(out.segments >= 4, 'the dump segment count is reported')
  assert.equal(out.savedAt != null, true, 'savedAt falls back to todoState.todayTimestamp')
})

test('non-dump JSON is rejected, not greeted with "Snapshot OK"', () => {
  const f = path.join(process.env.TODO_DB_DIR, 'garbage.json')
  fs.writeFileSync(f, JSON.stringify({ foo: 1, todos: 'not-an-array' }))
  const r = runCliFail(['restore-backup', f, '--json'])
  assert.equal(r && r.error, 'SNAPSHOT_INVALID', 'a JSON with no backup segments must fail validation')
  assert.match(r && r.message, /not a pickdone backup dump/)
})

test('schemaV>1 segment is refused with SNAPSHOT_FUTURE (same guard as the restore side)', () => {
  const f = path.join(process.env.TODO_DB_DIR, 'future-dump.json')
  fs.writeFileSync(f, realDump({ schemaV: 2 }))
  const r = runCliFail(['restore-backup', f, '--json'])
  assert.equal(r && r.error, 'SNAPSHOT_FUTURE', 'a future-version segment must not be misread')
  assert.match(r && r.message, /schemaV=2/)
})

test('adversarial round: schemaV>1 on the NON-counted segments (filterState) is refused too', () => {
  const f = path.join(process.env.TODO_DB_DIR, 'future-filter.json')
  const dump = JSON.parse(realDump({}))
  dump.backup.filterState = JSON.stringify({ schemaV: 9, list: [] })
  fs.writeFileSync(f, JSON.stringify(dump))
  const r = runCliFail(['restore-backup', f, '--json'])
  assert.equal(r && r.error, 'SNAPSHOT_FUTURE', 'the whole versioned segment set is guarded, not just the counted two')
  assert.match(r && r.message, /filterState\.schemaV=9/)
})

test('discovery lists snapshots from the user-chosen settings.backupDir', () => {
  const userDir = isolatedTmpDir('dw6-user-backupdir-')
  try {
    fs.writeFileSync(path.join(userDir, 'auto-20260924-120000.json'), realDump({ todos: 1, cats: 0 }))
    // maint/d23: discovery routes through resolveBackupDir semantics — only dialog-registered
    // dirs are honored, so register userDir the same way the App's pick-backup-dir dialog
    // persists its choice (userData/allowed-backup-dirs.json).
    fs.writeFileSync(path.join(process.env.TODO_DB_DIR, 'allowed-backup-dirs.json'), JSON.stringify([userDir]))
    // Point settings.backupDir at it (blob only; settings_rows overlay absent → doc = blob)
    dbm.call('setMeta', ['db.settingsState', JSON.stringify({ schemaV: 1, backupDir: userDir })])
    const out = runCli(['restore-backup', '--json'])
    const found = (out.snapshots || []).find(s => s.file === 'auto-20260924-120000.json')
    assert.ok(found, 'the snapshot in the user-chosen dir is listed (old code: "(no auto-*.json snapshots)")')
    assert.equal(path.resolve(found.dir), path.resolve(userDir), 'the listed dir is the user-chosen one')
    assert.ok(Array.isArray(out.backupDir) && out.backupDir.length >= 2, 'all candidate dirs are reported')
  } finally { fs.rmSync(userDir, { recursive: true, force: true, maxRetries: 3 }) }
})
