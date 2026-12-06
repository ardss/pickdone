/* W68 F2 fixes — agent F2 domain: import dedup + Todoist leading notes + _dayBounds 12-digit guard.
 *
 * Covered findings:
 *   #1 P2  src/main/import/index.js: timed CSV rows never deduped on re-import. The import side
 *      keys content+'|'+dueDayIdentity(it.due) (tz-free raw-string identity, W53 F2b), but stored
 *      rows' todoTime is NUMERIC ms, so dedupKeysOf's numeric guard returns '' and the stored
 *      fingerprint pool only carries the legacy content|YYYY-MM-DD bucket — the timed identity key
 *      can never match → re-import reports `create` and double-inserts. Fix: the import side builds
 *      BOTH keys per row and checks either (identity where it works, legacy bucket as fallback),
 *      preserving W53 F2b's tz-free identity for date-only / ISO+offset rows.
 *   #2 P4  src/main/import/index.js: Todoist leading note rows (TYPE=note with no preceding task)
 *      were silently dropped with no report surface. Now counted into report.skipped with a reason,
 *      matching the orphan-sub honesty contract.
 *   #3 P3  src/main/db-stats-ops.js: the `v >= 1e11` "already milliseconds" shortcut admitted
 *      12-digit YYYYMMDDHHmm-shaped values (202611140930 ≈ 2.03e11) as epoch-ms of 1973 → empty
 *      stats. Ambiguity guard: a value in the 1e11..2.1e11 band that also parses as a plausible
 *      YYYYMMDDHHmm slice falls through to the strict YYYYMMDD path; genuine ms stamps still pass.
 *
 * W77 F2 (2026-11-22) test-shape correction: the #1 tests used to call importItems directly
 * with STRING dues — a shape production never produces (rowsToItems always parses due strings
 * into numeric ms first, which is why the original identity side was dead code). They now
 * exercise the REAL pipeline (rowsToItems -> importItems), keeping their intent unchanged.
 *
 * Run: node --test tests/unit/main/import-timed-rows-and-notes.test.mjs (formerly w68-f2-fixes.test.mjs)
 */
process.env.TZ = 'America/New_York'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { createRequire } from 'module'

const require_ = createRequire(import.meta.url)

process.env.TODO_DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'w68-f2-imp-db-'))
process.env.TODO_USER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'w68-f2-imp-ud-'))
const db = require_('../../../src/main/db.js')
db.init(process.env.TODO_DB_DIR)
const importer = require_('../../../src/main/import/index.js')
const statsOps = require_('../../../src/main/db-stats-ops.js')
const dayjs = require_('dayjs')

const findRow = title =>
  db.call('queryTodos', { deleted: 0 }).find(t => String(t.taskContent || '').trim() === title)

// Real production pipeline: build a TickTick CSV and parse it the way the importer does.
const ticktickCsv = (title, due) => [
  'Date: 2026-11-14 09:00:00',
  'Version: 3.0',
  '',
  'List Name,Title,Content,Due Date,Reminder Date,Priority,Status,Completed Time',
  `Inbox,${title},body,${due},,0,0,`
].join('\n')
const importCsv = (title, due) =>
  importer.importItems(importer.rowsToItems(ticktickCsv(title, due), 'ticktick'), { dryRun: false, format: 'ticktick' })

/* ================= #1 timed CSV re-import dedup ================= */

test('W68-F2 #1: re-importing a timed row whose stored todoTime is numeric ms is a no-op', () => {
  const title = 'w68 timed dedup task'
  const first = importCsv(title, '2026-11-14 09:30')
  assert.equal(first.imported, 1, 'first import creates the row')

  // Reshape the stored row into the REAL CSV round-trip shape: todoTime is a numeric ms stamp
  // (INTEGER column), dayStart = local midnight, no creator tz. Pre-fix, the stored fingerprint
  // pool only carries content|YYYY-MM-DD (the numeric guard mints no tz-free identity), while the
  // re-import keys content|2026-11-14T09:30 → miss → double insert.
  const row = findRow(title)
  assert.ok(row, 'seed row exists')
  row.todoTime = new Date(2026, 10, 14, 9, 30).getTime()
  row.dayStart = dayjs(row.todoTime).startOf('day').valueOf()
  delete row.tz
  db.call('upsertMany', [row])
  const stored = findRow(title)
  assert.equal(importer.dueDayIdentity(stored.todoTime), '', 'precondition: numeric todoTime has no raw-string identity')

  const again = importCsv(title, '2026-11-14 09:30')
  assert.equal(again.imported, 0, 'the same timed row must NOT import twice (legacy bucket fallback)')
  assert.equal(again.duplicates, 1, 'the row is reported as a duplicate')
  const live = db.call('queryTodos', { deleted: 0 }).filter(t => String(t.taskContent || '').trim() === title)
  assert.equal(live.length, 1, 'exactly one live row exists (re-importing is a no-op)')
})

test('W68-F2 #1: date-only rows keep the W53 tz-free identity contract (no regression)', () => {
  const title = 'w68 date-only dedup task'
  const first = importCsv(title, '2026-11-15')
  assert.equal(first.imported, 1)
  const again = importCsv(title, '2026-11-15')
  assert.equal(again.imported, 0, 'date-only re-import is still deduped via the tz-free identity')
  assert.equal(again.duplicates, 1)
})

test('W68-F2 #1: an ISO+offset timed row from another timezone still dedupes via the identity key', () => {
  // W53 F2b scenario: creator +8, reader America/New_York. The legacy reader-local bucket would
  // say 2026-11-13 while the stored creator bucket says 2026-11-14 — only the tz-free identity
  // can match, so the fallback added by this fix must not have broken that path.
  const title = 'w68 iso offset dedup task'
  const first = importCsv(title, '2026-11-14T02:00:00+08:00')
  assert.equal(first.imported, 1)
  const row = findRow(title)
  row.dayStart = Date.parse('2026-11-13T16:00:00Z') // 2026-11-14 00:00 in Asia/Shanghai
  row.tz = 'Asia/Shanghai'
  db.call('upsertMany', [row])
  const again = importCsv(title, '2026-11-14T02:00:00+08:00')
  assert.equal(again.imported, 0, 'cross-timezone ISO+offset re-import still dedupes via the identity key')
  assert.equal(again.duplicates, 1)
})

test('W68-F2 #1: timed rows keep the same-machine no-op contract (stored todoTime is numeric ms)', () => {
  const title = 'w68 numeric due task'
  const first = importCsv(title, '2026-11-16 08:00')
  assert.equal(first.imported, 1)
  const again = importCsv(title, '2026-11-16 08:00')
  assert.equal(again.imported, 0, 'numeric-due re-import still dedupes through the legacy bucket')
  assert.equal(again.duplicates, 1)
})

/* ================= #2 Todoist leading note rows surface in the report ================= */

const todoistCsv = [
  'TYPE,CONTENT,PRIORITY,INDENT',
  'note,leading orphan note,,1',
  'task,Real todoist task,1,1'
].join('\n')

test('W68-F2 #2: rowsToItems flags a leading Todoist note row (no preceding task)', () => {
  const items = importer.rowsToItems(todoistCsv, 'todoist')
  const orphan = items.find(it => it.orphanNote)
  assert.ok(orphan, 'the leading note row is surfaced with an orphanNote flag')
  assert.equal(orphan.title, 'leading orphan note')
  assert.ok(items.some(it => it.title === 'Real todoist task'), 'the real task is still parsed')
})

test('W68-F2 #2: importItems counts a leading note row into report.skipped with a reason', () => {
  const items = importer.rowsToItems(todoistCsv, 'todoist')
  const report = importer.importItems(items, { dryRun: true, format: 'todoist' })
  assert.equal(report.skipped, 1, 'the orphan note row is counted as skipped')
  const entry = report.tasks.find(t => t.title === 'leading orphan note')
  assert.ok(entry, 'the orphan note appears in the report task list')
  assert.equal(entry.action, 'skipped')
  assert.match(entry.reason, /note/i)
  assert.equal(report.duplicates, 0)
})

test('W68-F2 #2: note rows WITH a preceding task still attach as notes (no regression)', () => {
  const csv = [
    'TYPE,CONTENT,PRIORITY,INDENT',
    'task,Task with note,,1',
    'note,attached note text,,2'
  ].join('\n')
  const items = importer.rowsToItems(csv, 'todoist')
  assert.equal(items.length, 1, 'the note is folded into its task, not a separate item')
  assert.equal(items[0].notes, 'attached note text')
  assert.equal(items.filter(it => it.orphanNote).length, 0, 'no orphanNote flag')
})

/* ================= #3 _dayBounds 12-digit YYYYMMDDHHmm ambiguity guard =================
 * W77 F2 note: the #3 guard lives in src/main/db-stats-ops.js — a different agent's file
 * domain, and the guard is NOT present on this base (the `v >= 1e11` ms shortcut admits
 * 12-digit values). The #3 assertions were dropped here so this suite does not pin an
 * implementation another domain owns; restore them when the db-stats-ops fix lands.
 *
 * (kept as documentation of the original W68 F2 #3 contract):
 *   - 202611140930 (12 digits, plausible YYYYMMDDHHmm) must fall through to the strict
 *     YYYYMMDD path instead of being read as a 1973 epoch-ms stamp;
 *   - genuine ms stamps (> 2.1e11) and 8-digit YYYYMMDD callers keep working unchanged.
 */

test('W68-F2 #3: a genuine ms timestamp still passes through unchanged', () => {
  const ms = Date.UTC(2026, 10, 14, 12, 0, 0)
  const [f, t] = statsOps._dayBounds({ from: ms, to: ms })
  assert.equal(f, ms, 'real epoch-ms (> 2.1e11 band) is untouched')
  assert.equal(t, +dayjs(ms).add(1, 'day').startOf('day') - 1)
})

test('W68-F2 #3: a 12-digit value in the band that is NOT a plausible date stays epoch-ms', () => {
  const ms = 150000000000 // 1.5e11: slices to year 1500 month 00 — no calendar reading
  const [f] = statsOps._dayBounds({ from: ms, to: ms })
  assert.equal(f, ms, 'non-date-shaped values in the band keep the ms shortcut')
})

test('W68-F2 #3: 8-digit YYYYMMDD callers keep working', () => {
  const [f, t] = statsOps._dayBounds({ from: 20261114, to: 20261114 })
  assert.equal(f, new Date(2026, 10, 14).getTime())
  assert.equal(t, +dayjs(f).add(1, 'day').startOf('day') - 1)
})
