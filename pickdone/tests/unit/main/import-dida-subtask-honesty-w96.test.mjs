/* W96 F4 — dida/TickTick subtask import honesty (the W77 F2 #5 twin for the parentId branch).
 *
 * The dida365/TickTick parentId subtask path used to push { text, checked } and silently
 * discard the child row's due/notes/tags/reminder/priority. The Todoist indent branch already
 * counts every unrepresentable field into report.skipped with a reason (W77 F2 #5 honesty
 * contract); this suite pins the twin behavior on the dida branch:
 *   - a child row carrying due/notes/tags/reminder/priority gets a `lost` list naming each
 *     dropped field, and importItems surfaces one skipped entry per lossy subtask with a reason;
 *   - a plain child row keeps the exact { text, checked } shape (no `lost` key) so existing
 *     consumers and the dedup write path stay pinned;
 *   - the Todoist W77 pins stay green (its branch is untouched — covered by the existing
 *     tests/unit/main/import-dates-reminders-labels.test.mjs (formerly w77-f2-import.test.mjs), which must keep passing).
 *
 * Isolation: TODO_DB_DIR + TODO_USER_DATA_DIR point at temp dirs; TZ pinned for determinism.
 * Run: node --test tests/unit/main/import-dida-subtask-honesty-w96.test.mjs
 */
process.env.TZ = 'America/New_York'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { createRequire } from 'module'

const require_ = createRequire(import.meta.url)

process.env.TODO_DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'w96-f4-dida-db-'))
process.env.TODO_USER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'w96-f4-dida-ud-'))
const db = require_('../../../src/main/db.js')
db.init(process.env.TODO_DB_DIR)
const importer = require_('../../../src/main/import/index.js')

const didaCsv = [
  'Date: 2026-11-20 09:00:00',
  'Version: 3.0',
  '',
  'List Name,Title,Content,Due Date,Reminder,Priority,Status,Completed Time,TaskId,ParentId',
  'Inbox,dida parent task,,2026-11-20,,0,0,,p1,',
  'Inbox,dida rich child,child notes,2026-11-21 08:30,2026-11-21 07:00,High,0,,c1,p1',
  'Inbox,dida plain child,,,,0,0,,c2,p1'
].join('\n')

test('W96-F4: dida child row with due/notes/tags/reminder/priority gets a lost[] naming each dropped field', () => {
  const items = importer.rowsToItems(didaCsv, 'dida365')
  const parent = items.find(it => it.title === 'dida parent task')
  assert.ok(parent, 'parent task parsed as a root')
  assert.ok(parent.subs && parent.subs.length === 2, 'both child rows attach as subs')
  const rich = parent.subs.find(s => s.text === 'dida rich child')
  assert.ok(rich, 'the rich child attaches as a subtask')
  assert.ok(Array.isArray(rich.lost), 'the rich child carries a lost list')
  for (const field of ['date', 'notes', 'reminder', 'priority']) {
    assert.ok(rich.lost.includes(field), `the dropped ${field} is named in lost`)
  }
})

test('W96-F4: plain dida child row keeps the exact { text, checked } sub shape (no lost key)', () => {
  const items = importer.rowsToItems(didaCsv, 'dida365')
  const parent = items.find(it => it.title === 'dida parent task')
  const plain = parent.subs.find(s => s.text === 'dida plain child')
  assert.ok(plain, 'the plain child attaches as a subtask')
  assert.deepEqual(plain, { text: 'dida plain child', checked: false }, 'plain sub shape is untouched')
})

test('W96-F4: importItems counts the dida child field loss into report.skipped with a reason', () => {
  const report = importer.importItems(importer.rowsToItems(didaCsv, 'dida365'), { dryRun: true, format: 'dida365' })
  const losses = report.tasks.filter(t => t.action === 'skipped' && /subtask/i.test(t.reason || ''))
  assert.equal(losses.length, 1, 'the single lossy subtask is surfaced exactly once')
  assert.equal(report.skipped, 1, 'loss accounting lands in report.skipped')
  assert.match(losses[0].reason, /date/, 'the reason names the dropped date')
  assert.match(losses[0].reason, /priority/, 'the reason names the dropped priority')
  assert.equal(report.wouldImport, 1, 'the parent still imports alongside the accounted loss')
})
