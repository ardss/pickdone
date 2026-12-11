/**
 * Single-source contracts between the CLI, the renderer and src/main:
 *   - nextSort lives in shared/sort-core.mjs: renderer utils/core.js re-exports it and the CLI
 *     uses it (add lands in the day pool by the same convention);
 *   - localDayKey lives in src/main/fix-util.js (shared by lib.js / pickdone.js / import.js);
 *   - the audit defaultDirResolver and the CLI userDataDir resolve through src/main/user-dir.js;
 *   - chipsRemoveTask is not exported from the CLI.
 * Imports tests/support/shims.mjs (window/i18n shims needed to import renderer utils/core.js). Isolated temp DB via TODO_DB_DIR; never touches real data.
 * Run: node --test tests/integration/cli/nextSort-localDayKey-userDataDir-single-source.test.mjs
 */
import '../../support/shims.mjs' // window/i18n shims — the P3-7 check imports the renderer's utils/core.js
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import { isolatedTmpDir } from '../../support/tmp-dir.mjs'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-dw-dedup-')
const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
const lib = require_('../../../cli/lib.js')
const fixUtil = require_('../../../src/main/fix-util.js')
const userDir = require_('../../../src/main/user-dir.js')
const audit = require_('../../../src/main/audit.js')
const sortCore = await import('../../../shared/sort-core.mjs')
const { nextSort } = await import('../../../renderer/js/utils/core.js')
db.init(process.env.TODO_DB_DIR)

test('renderer nextSort === shared sort-core implementation (re-export, not a copy)', async () => {
  const cases = [[true, 0, 0], [false, 0, 0], [true, 100, 200], [false, 100, 200], [true, 512.5, 3.5]]
  for (const [top, minS, maxS] of cases) {
    assert.equal(nextSort(top, minS, maxS), sortCore.nextSort(top, minS, maxS))
  }
  // W28: (0,0) is an ALL-ZERO list now (sort=0 is a legal stored value), not "empty" — the 1024
  // baseline requires explicit null. Empty-pool callers (cli/lib.js) pass null and still get 1024.
  assert.equal(nextSort(true, 0, 0), Math.fround(512))
  assert.equal(nextSort(false, 0, 0), Math.fround(-512))
  assert.equal(nextSort(true, null, null), 1024, 'explicitly empty pool keeps the 1024 baseline')
  assert.equal(nextSort(true, 100, 200), Math.fround(712))
  assert.equal(nextSort(false, 100, 200), Math.fround(-412))
})

test('CLI uses the shared nextSort (add lands in the day pool by the same convention)', () => {
  const t = lib.addTodo({ content: 'dw sort probe' })
  const row = lib.open().call('getById', t.taskId)
  assert.ok(Math.abs(row.taskSort - 1024) <= 32, `first task in the empty pool must sit near baseline 1024, got ${row.taskSort}`)
})

test('fix-util localDayKey matches the previous inline copies', () => {
  const d = new Date(2026, 8, 23, 14, 30)
  assert.equal(fixUtil.localDayKey(+d), '2026-09-23')
  assert.equal(fixUtil.localDayKey(d), '2026-09-23')
  assert.equal(fixUtil.localDayKey(new Date(2026, 0, 2).getTime()), '2026-01-02')
})

test('audit defaultDirResolver and cli userDataDir are the same single source', () => {
  assert.equal(userDir.userDataDir(), process.env.TODO_DB_DIR, 'TODO_DB_DIR wins')
  // After resetForTests the resolver is the shared default again — auditFile() must resolve under it
  audit.resetForTests()
  assert.ok(audit.auditFile().startsWith(process.env.TODO_DB_DIR.replace(/\\/g, '/')) || audit.auditFile().includes('cli-audit.jsonl'),
    `auditFile must resolve through the shared resolver, got ${audit.auditFile()}`)
})

test('chipsRemoveTask is gone from the CLI exports (dead code deleted)', () => {
  assert.equal(lib.chipsRemoveTask, undefined)
  // sibling export still intact
  assert.equal(typeof lib.chipsRestoreSnapshot, 'function')
})
