/* W53 F2b fix 3 — CSV import dedup fingerprint was timezone-asymmetric for TIMED rows.
 *
 * The stored side (creatorDayBucket) re-expressed the row's dayStart in the CREATOR's tz;
 * the import side derived the bucket from the READER-local calendar of the parsed due
 * instant. For an ISO due with an offset ("2026-11-14T02:00:00+08:00"), a reader west of
 * the creator landed on the PREVIOUS calendar date, so re-importing the same row against a
 * synced library double-inserted — the "re-importing is a no-op" contract broke.
 *
 * Fix contract: BOTH sides derive the day identity from one shared tz-free form. Legacy key
 * form (content|YYYY-MM-DD via creatorDayBucket) stays in the fingerprint pool for backward
 * compatibility with pre-fix rows. Date-only rows keep their current shape.
 *
 * W77 F2 #1 (2026-11-22) test-shape correction: these tests used to call importItems
 * directly with STRING dues — a shape production never produces, because rowsToItems always
 * parses due strings into numeric ms before importItems sees them (which is exactly why the
 * original tz-free identity was dead code there). The suite now exercises the REAL pipeline
 * (rowsToItems → importItems) while keeping its cross-timezone intent unchanged.
 *
 * Isolation: TODO_DB_DIR + TODO_USER_DATA_DIR point at temp dirs; process TZ is pinned to
 * America/New_York BEFORE any require so this test is deterministic on any dev machine.
 * Run: node --test tests/unit/main/import-timezone-dedup.test.mjs (formerly w53-f2b-import-tz-dedup.test.mjs)
 */
process.env.TZ = 'America/New_York'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { createRequire } from 'module'

const require_ = createRequire(import.meta.url)

process.env.TODO_DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'w53-f2b-imp-db-'))
process.env.TODO_USER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'w53-f2b-imp-ud-'))
const db = require_('../../../src/main/db.js')
db.init(process.env.TODO_DB_DIR)
const importer = require_('../../../src/main/import/index.js')

// Real production pipeline: build a TickTick CSV and parse it the way the importer does.
const ticktickCsv = (title, due) => [
  'Date: 2026-11-14 09:00:00',
  'Version: 3.0',
  '',
  'List Name,Title,Content,Due Date,Reminder Date,Priority,Status,Completed Time',
  `Inbox,${title},body,${due},,0,0,`
].join('\n')

const findRows = title =>
  db.call('queryTodos', { deleted: 0 }).filter(t => String(t.taskContent || '').trim() === title)

test('W53-F2b: dueDayIdentity is derived from the raw due string, timezone-free', () => {
  const id = importer.dueDayIdentity
  assert.equal(id('2026-11-14'), '2026-11-14', 'date-only rows keep the plain YYYY-MM-DD identity')
  assert.equal(id('2026-11-14 23:30'), '2026-11-14T23:30', 'timed rows fold HH:mm into the identity')
  assert.equal(id('2026-11-14T02:00:00+08:00'), '2026-11-14T02:00', 'ISO+offset rows use the creator-literal local calendar, NOT the reader-instant calendar')
  assert.equal(id(''), '', 'empty due has no identity')
  assert.equal(id(1731600000000), '', 'numeric stamps have no string identity (the raw string side covers them)')
})

test('W53-F2b: re-importing an ISO+offset row created in another timezone is a no-op (no double insert)', () => {
  const csv = ticktickCsv('w53 tz timed task', '2026-11-14T02:00:00+08:00')
  const first = importer.importItems(importer.rowsToItems(csv, 'ticktick'), { dryRun: false, format: 'ticktick' })
  assert.equal(first.imported, 1, 'first import creates the row')

  // Reshape the stored timed row into what a UTC+8 creator machine would have synced over:
  // dayStart = creator-local midnight (2026-11-14 00:00 UTC+8), creator tz stamped. todoTime
  // stays the tz-invariant numeric instant the parse produced.
  const row = db.call('queryTodos', { deleted: 0 }).find(t => String(t.taskContent || '').trim() === 'w53 tz timed task')
  assert.ok(row, 'seed row exists')
  row.dayStart = Date.parse('2026-11-13T16:00:00Z') // 2026-11-14 00:00 in Asia/Shanghai
  row.tz = 'Asia/Shanghai'
  db.call('upsertMany', [row])

  // Pre-fix, the reader (America/New_York) computed '2026-11-13' from the instant while the
  // stored side said '2026-11-14' (creator calendar) → duplicate insert. The fix fingerprints
  // the literal string identity on both sides → duplicate detected, nothing written.
  const again = importer.importItems(importer.rowsToItems(csv, 'ticktick'), { dryRun: false, format: 'ticktick' })
  assert.equal(again.imported, 0, 'the same row must NOT import twice across timezones')
  assert.equal(again.duplicates, 1, 'the row is reported as a duplicate')
  assert.equal(findRows('w53 tz timed task').length, 1, 'exactly one live row exists (re-importing is a no-op)')
})

test('W53-F2b: date-only rows keep the legacy no-op contract', () => {
  const csv = ticktickCsv('w53 tz date-only task', '2026-11-15')
  const first = importer.importItems(importer.rowsToItems(csv, 'ticktick'), { dryRun: false, format: 'ticktick' })
  assert.equal(first.imported, 1)
  const again = importer.importItems(importer.rowsToItems(csv, 'ticktick'), { dryRun: false, format: 'ticktick' })
  assert.equal(again.imported, 0, 'date-only re-import is still deduped')
  assert.equal(again.duplicates, 1)
  assert.equal(findRows('w53 tz date-only task').length, 1)
})

test('W53-F2b: legacy fingerprint pool still matches rows with an unparseable due string (backward compat)', () => {
  // A stored row whose raw due string has NO tz-free identity (exotic vendor format) must
  // still dedup through the legacy content|YYYY-MM-DD form.
  const rows = db.call('queryTodos', { deleted: 0 })
  const row = rows.find(t => String(t.taskContent || '').trim() === 'w53 tz date-only task')
  row.todoTime = '11/15/2026' // MM/DD/YYYY: dayjs parses it, dueDayIdentity does not
  db.call('upsertMany', [row])
  const stored = db.call('queryTodos', { deleted: 0 }).find(t => String(t.taskContent || '').trim() === 'w53 tz date-only task')
  assert.equal(importer.dueDayIdentity(stored.todoTime), '', 'the exotic string has no tz-free identity — only the legacy key can match')
  const csv = ticktickCsv('w53 tz date-only task', '11/15/2026')
  const again = importer.importItems(importer.rowsToItems(csv, 'ticktick'), { dryRun: false, format: 'ticktick' })
  assert.equal(again.duplicates, 1, 'legacy key form (content|YYYY-MM-DD) still matches')
  assert.equal(again.imported, 0, 'nothing new is written')
})
