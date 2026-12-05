/** W89 F3 fix 4 (P3): the corrupt-reminders warn in rowToTodo used to fire on EVERY row
 *  materialization — every queryTodos scan of the row logged the full warn again, indefinitely.
 *  Now the first occurrence per row id keeps the full warn, repeats are counted silently and
 *  summarized in a one-line count every CORRUPT_WARN_REPEAT_STRIDE repeats.
 *  Run: node --test tests/unit/main/corrupt-reminders-warn-dedupe.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const rows = require_('../../../src/main/db/rows.js')
const electronLog = require_('electron-log')

test('W89 F3: repeated materialization of a corrupt row warns once in full, repeats are counted', () => {
  const origWarn = electronLog.warn
  const calls = []
  electronLog.warn = (...a) => calls.push(a.map(String).join(' '))
  try {
    rows.resetCorruptReminderWarnsForTest()
    const raw = JSON.stringify({ garbage: true })
    for (let i = 0; i < 250; i++) rows.rowToTodo({ id: 'w89corrupt1', reminders: raw })
    const full = calls.filter(c => c.includes('kept verbatim'))
    const summaries = calls.filter(c => c.includes('repeats'))
    assert.equal(full.length, 1, 'red pre-fix: the full warn fired on every scan; now exactly once per row id')
    assert.ok(full[0].includes('w89corrupt1'), 'the full warn keeps the row id and value preview')
    assert.equal(summaries.length, 2, 'repeats are summarized at the stride boundaries only (100, 200), not per scan')
    assert.ok(summaries.every(c => c.includes('w89corrupt1')), 'the one-line count names the row')
    // A DIFFERENT corrupt row id gets its own first full warn (dedupe is per id).
    rows.rowToTodo({ id: 'w89corrupt2', reminders: raw })
    const full2 = calls.filter(c => c.includes('kept verbatim'))
    assert.equal(full2.length, 2, 'each row id warns in full exactly once')
  } finally {
    electronLog.warn = origWarn
    rows.resetCorruptReminderWarnsForTest()
  }
})
