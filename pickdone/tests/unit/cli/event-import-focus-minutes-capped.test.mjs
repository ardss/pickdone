/* W85-F2: a near-all-day event (09:00-24:00 = 960 wall-clock minutes) maps to 720 focus minutes at
 * the x0.75 factor — above FOCUS_MAX_MINUTES (600, the DB-layer clamp). Before the fix that value
 * flowed into backfillRecord, which throws USAGE on over-cap durations, and importEvents then
 * ROLLED BACK the already-created task: the event landed permanently in `failed` and could never
 * be imported. The duration is now clamped at the source so the event imports with a capped ledger
 * row (truncation, not row-splitting — see the comment in cli/event-utils.cjs).
 * Run: node --test tests/unit/cli/event-import-focus-minutes-capped.test.mjs */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import { isolatedTmpDir } from '../../lib/tmp-dir.mjs'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-cli-evfocuscap-')
const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
const lib = require_('../../../cli/lib.js')
const evu = require_('../../../cli/event-utils.cjs')
const { FOCUS_MAX_MINUTES } = require_('../../../shared/limits.mjs')

db.init(process.env.TODO_DB_DIR)

test('eventFocusMinutes never exceeds the DB focus cap', () => {
  assert.ok(evu.eventFocusMinutes(960) <= FOCUS_MAX_MINUTES)
  assert.equal(evu.eventFocusMinutes(960), FOCUS_MAX_MINUTES)
  // normal durations still round x0.75 to whole tomatoes (60min -> 45 -> rounds to 50)
  assert.equal(evu.eventFocusMinutes(60), 50)
  assert.equal(evu.eventFocusMinutes(30), 25)
})

test('import: a 09:00-24:00 all-day event imports successfully with a capped focus row', async () => {
  const res = await lib.importEvents([
    { date: '2026-11-20', start: '09:00', end: '24:00', title: 'W85AllDayBlock' }
  ])
  assert.equal(res.created, 1, 'the over-cap event must import, not fail')
  assert.equal(res.failed.length, 0)
  // the task row was NOT rolled back
  const t = lib.listTodos({ keyword: 'w85alldayblock' })[0]
  assert.ok(t, 'task exists after import')
  assert.equal(t.complete, true)
  // the ledger row exists and its duration respects the DB-layer clamp
  const rows = lib.tomatoRecords().filter(r => r.focusTaskId === t.taskId)
  assert.equal(rows.length, 1)
  assert.ok(rows[0].focusDuration <= FOCUS_MAX_MINUTES, 'focus duration clamped to ' + FOCUS_MAX_MINUTES)
})
