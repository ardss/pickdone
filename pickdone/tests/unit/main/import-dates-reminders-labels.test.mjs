/* W77 F2 fixes — agent F2 domain: the CSV import pipeline, exercised through the REAL
 * production path (rowsToItems → importItems), plus the db-rows packReminders caliber.
 *
 * Covered findings:
 *   #1 HIGH src/main/import/index.js: the W53 F2b tz-free dedup identity was DEAD CODE in
 *      production — rowsToItems always converts due strings to numeric ms before importItems
 *      sees them, and dueDayIdentity bails on numeric input, so only the legacy reader-local
 *      calendar bucket ever fired. A timed row whose stored creator-tz calendar date differs
 *      from the reader's (cross-timezone re-import of a synced library) still double-inserted.
 *      Fix: rowsToItems carries the raw due string (rawDue); the import side derives the
 *      tz-free identity from it, and the stored side reconstructs the creator-literal
 *      identity from the row's tz + numeric todoTime.
 *   #2 MEDIUM src/main/import/index.js: strict multi-format parsing (dayjs 3-arg `true`) was
 *      a no-op — dayjs/plugin/customParseFormat was never registered. Out-of-range dates
 *      ("2026-02-31") silently ROLLED to 2026-03-03 instead of failing strict parse → 0.
 *      BEHAVIOR CHANGE: dates that previously rolled now import as 0 (= undated).
 *   #3 MEDIUM src/main/import/index.js: dedup fingerprinted RAW CSV titles while the DB stores
 *      sanitizeText-normalized content — titles with tabs/double-spaces/control chars
 *      permanently double-imported. The import side now sanitizes content with the same
 *      sanitizeText before fingerprinting and writing.
 *   #4 LOW-M src/main/db-rows.js packReminders: accepted values the read-side normOffsets
 *      destroys (out-of-range/0/non-numeric, duplicates, unsorted) — write-A/read-B drift
 *      where re-writing the read-back object mutates the column. packReminders now routes
 *      through the exact same normOffsets/normAbs caliber.
 *   #5 LOW src/main/import/index.js Todoist branch: the labels column was never read (tags []
 *      hardcoded) while ticktick maps tags → #suffix; and subtask rows silently dropped
 *      their own date/priority. Labels now map like ticktick tags, and subtask field loss is
 *      counted into report.skipped with a reason (honesty contract).
 *   (#6 is a comment-only fix in src/main/db-sync-schema.js — no runtime test.)
 *
 * Isolation: TODO_DB_DIR + TODO_USER_DATA_DIR point at temp dirs; process TZ is pinned to
 * America/New_York BEFORE any require so the cross-timezone scenarios are deterministic.
 * Run: node --test tests/unit/main/import-dates-reminders-labels.test.mjs (formerly w77-f2-import.test.mjs)
 */
process.env.TZ = 'America/New_York'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { createRequire } from 'module'

const require_ = createRequire(import.meta.url)

process.env.TODO_DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'w77-f2-imp-db-'))
process.env.TODO_USER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'w77-f2-imp-ud-'))
const db = require_('../../../src/main/db.js')
db.init(process.env.TODO_DB_DIR)
const importer = require_('../../../src/main/import/index.js')
const { packReminders } = require_('../../../src/main/db-rows.js')

const findRows = title =>
  db.call('queryTodos', { deleted: 0 }).filter(t => String(t.taskContent || '').trim() === title)

const ticktickCsv = dueCol => [
  'Date: 2026-11-14 09:00:00',
  'Version: 3.0',
  '',
  'List Name,Title,Content,Due Date,Reminder Date,Priority,Status,Completed Time',
  `Inbox,${'w77 pipeline task'},body,${dueCol},,0,0,`
].join('\n')

/* ================= #1 production-pipeline dedup (rowsToItems → importItems) ================= */

test('W77-F2 #1: cross-timezone timed re-import through rowsToItems is a no-op (no double insert)', () => {
  const csv = ticktickCsv('2026-11-14T02:00:00+08:00') // 02:00 creator-local (Asia/Shanghai) = PREVIOUS calendar day in America/New_York
  const first = importer.importItems(importer.rowsToItems(csv, 'ticktick'), { dryRun: false, format: 'ticktick' })
  assert.equal(first.imported, 1, 'first import creates the row')

  // Reshape the stored row into what a Asia/Shanghai creator machine would have synced over:
  // creator tz stamped, dayStart = creator-local midnight (2026-11-14 00:00 UTC+8). todoTime
  // stays the tz-invariant instant the parse produced.
  const row = db.call('queryTodos', { deleted: 0 }).find(t => String(t.taskContent || '').includes('w77 pipeline task'))
  assert.ok(row, 'seed row exists')
  row.dayStart = Date.parse('2026-11-13T16:00:00Z') // 2026-11-14 00:00 in Asia/Shanghai
  row.tz = 'Asia/Shanghai'
  db.call('upsertMany', [row])

  const again = importer.importItems(importer.rowsToItems(csv, 'ticktick'), { dryRun: false, format: 'ticktick' })
  assert.equal(again.imported, 0, 'the same timed row must NOT import twice across timezones')
  assert.equal(again.duplicates, 1, 'the row is reported as a duplicate')
  assert.equal(findRows('w77 pipeline task').length, 1, 'exactly one live row exists (re-importing is a no-op)')
})

test('W77-F2 #1: date-only rows keep the pipeline dedup contract (no regression)', () => {
  const csv = ticktickCsv('2026-11-15')
  const first = importer.importItems(importer.rowsToItems(csv, 'ticktick'), { dryRun: false, format: 'ticktick' })
  assert.equal(first.imported, 1)
  const again = importer.importItems(importer.rowsToItems(csv, 'ticktick'), { dryRun: false, format: 'ticktick' })
  assert.equal(again.imported, 0, 'date-only re-import is still deduped')
  assert.equal(again.duplicates, 1)
})

/* ================= #2 customParseFormat strict rejection ================= */

test('W77-F2 #2: an out-of-range date (2026-02-31) parses to 0 instead of rolling to March', () => {
  const items = importer.rowsToItems(ticktickCsv('2026-02-31'), 'ticktick')
  assert.equal(items[0].due, 0, '2026-02-31 must fail strict parse → 0 (undated), not roll to 2026-03-03')
})

test('W77-F2 #2: an out-of-range TIMED date (2026-02-31 10:00) parses to 0 as well', () => {
  const items = importer.rowsToItems(ticktickCsv('2026-02-31 10:00'), 'ticktick')
  assert.equal(items[0].due, 0, 'the lenient ISO fallback must not resurrect a rolled date')
})

test('W77-F2 #2: in-range dates still parse to their real instants', () => {
  const items = importer.rowsToItems(ticktickCsv('2026-02-28 10:00'), 'ticktick')
  assert.ok(items[0].due > 0, '2026-02-28 10:00 is a real date and still parses')
})

/* ================= #3 sanitizeText fingerprint parity ================= */

test('W77-F2 #3: a tabbed CSV title dedupes against the sanitized stored content', () => {
  const { sanitizeText } = require_('../../../src/main/sanitize.js')
  const csv = [
    'Date: 2026-11-14 09:00:00',
    'Version: 3.0',
    '',
    'List Name,Title,Content,Due Date,Reminder Date,Priority,Status,Completed Time',
    'Inbox,"w77 tabbed\ttitle",,2026-11-15,,0,0,'
  ].join('\n')
  const first = importer.importItems(importer.rowsToItems(csv, 'ticktick'), { dryRun: false, format: 'ticktick' })
  assert.equal(first.imported, 1, 'first import creates the row')
  // The stored content must be exactly what sanitizeText makes of the raw CSV title —
  // the same caliber db.js upsertMany applies via db-rows.normalizeContent. (Note: a tab is
  // control-class, so sanitizeText DELETES it rather than spacing it — that shape is what
  // both sides must agree on.)
  const expected = sanitizeText('w77 tabbed\ttitle')
  const stored = findRows(expected)
  assert.equal(stored.length, 1, 'the stored title is the sanitizeText-normalized form')
  const again = importer.importItems(importer.rowsToItems(csv, 'ticktick'), { dryRun: false, format: 'ticktick' })
  assert.equal(again.imported, 0, 'the raw-tab title must dedupe against the sanitized stored content')
  assert.equal(again.duplicates, 1, 'the row is reported as a duplicate')
  assert.equal(findRows(expected).length, 1, 'exactly one live row exists')
})

/* ================= #4 packReminders write-A/read-B caliber parity ================= */

test('W77-F2 #4: packReminders applies the read-side normOffsets caliber (clamp/dedupe/sort)', () => {
  // 0, out-of-range and non-numeric values are what normOffsets drops on read; duplicates and
  // order are what it dedupes/sorts. Pre-fix packReminders stored all of them verbatim.
  const packed = JSON.parse(packReminders([-30, 0, 15, 15, 99999, -99999, 'x', 30], [5, 5, 0, -3]))
  assert.deepEqual(packed, { o: [-30, 15, 30], x: [5] }, 'packed shape matches exactly what parseReminders would hand back')
})

test('W77-F2 #4: re-packing the read-back reminders object is an identity (no write-A/read-B drift)', () => {
  const first = packReminders([60, -15, 0, 'junk', 100000], [Date.now(), 0, -1, Date.now()])
  const readBack = require_('../../../src/main/db-rows.js').parseReminders(first)
  const second = packReminders(readBack.o, readBack.x)
  assert.equal(second, first, 'pack(parse(pack(x))) must be byte-identical to pack(x)')
})

/* ================= #5 Todoist labels + subtask field-loss accounting ================= */

const todoistCsv = [
  'TYPE,CONTENT,PRIORITY,INDENT,Checked,DATE,LABELS',
  'task,Parent todoist task,2,1,,,home;work',
  'task,Child with priority,3,2,,,#urgent',
  'task,Child with date,1,2,,2026-11-20,'
].join('\n')

test('W77-F2 #5: Todoist labels map to tags like ticktick tags (#suffix)', () => {
  const items = importer.rowsToItems(todoistCsv, 'todoist')
  const parent = items.find(it => it.title === 'Parent todoist task')
  assert.ok(parent, 'parent task parsed')
  assert.deepEqual(parent.tags, ['home', 'work'], 'labels column is read into tags')
})

test('W77-F2 #5: labels survive as #tag content and dedupe on re-import', () => {
  const first = importer.importItems(importer.rowsToItems(todoistCsv, 'todoist'), { dryRun: false, format: 'todoist' })
  assert.equal(first.imported, 1, 'the parent task (with its subs) imports')
  assert.ok(findRows('Parent todoist task #home #work').length === 1, 'labels land as a #tag content suffix like ticktick tags')
  const again = importer.importItems(importer.rowsToItems(todoistCsv, 'todoist'), { dryRun: false, format: 'todoist' })
  assert.equal(again.duplicates, 1, 'labels-tagged content is part of the fingerprint')
  assert.equal(again.imported, 0, 're-import is a no-op')
})

test('W77-F2 #5: subtask rows with their own date/priority are counted as skipped with a reason', () => {
  const items = importer.rowsToItems(todoistCsv, 'todoist')
  const parent = items.find(it => it.title === 'Parent todoist task')
  assert.ok(parent.subs && parent.subs.length === 2, 'both subtask rows attach as subs')
  const report = importer.importItems(items, { dryRun: true, format: 'todoist' })
  const losses = report.tasks.filter(t => t.action === 'skipped' && /subtask/i.test(t.reason || ''))
  assert.equal(losses.length, 2, 'both subtask field losses are surfaced')
  assert.equal(report.skipped, 2, 'loss accounting lands in report.skipped')
  assert.ok(losses.some(t => /priority/.test(t.reason)), 'the dropped priority is named in the reason')
  assert.ok(losses.some(t => /date/.test(t.reason)), 'the dropped date is named in the reason')
})
