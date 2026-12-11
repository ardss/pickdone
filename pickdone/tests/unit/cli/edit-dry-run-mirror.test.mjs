/**
 * cli/edit-dry-run.cjs — the `edit --dry-run` mirror builder, driven directly the way
 * cli/pickdone.js drives it (DI: opts + lib + isDateClear/isReminderClear/range3). Every branch
 * the real write path applies must appear in the preview: the empty-content USAGE guard, the
 * --date/--reminder clear shapes, the priority<->important coupling, the --deadline clear words,
 * the dateless backfill (skipped on a date clear), the reschedule re-anchor (suppressed by an
 * explicit --reminder) and the trailing sub-op wouldApply section. Pure DI fakes, no DB, no disk.
 * Run: node --test tests/unit/cli/edit-dry-run-mirror.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const editDryMirror = require_('../../../cli/edit-dry-run.cjs')
// The real clear-word predicates from cli-format.cjs (same single source pickdone.js passes in).
const { isDateClear, isReminderClear } = require_('../../../cli/cli-format.cjs')

// Same 0-3 bound cli/pickdone.js hoists above the dry branch (App parity B10-P3/W42 F3).
const range3 = (v, name) => {
  const n = parseInt(v, 10)
  if (!(n >= 0 && n <= 3)) throw new (class CliError extends Error { constructor (m, c) { super(m); this.code = c } })(name + ' must be within 0-3 (App parity)', 'USAGE')
  return n
}

class CliError extends Error { constructor (msg, code) { super(msg); this.code = code } }

// Deterministic parseDate: one fixed epoch for every input, so patch assertions are exact.
const STUB_TS = 1760000000000

/** Fake lib: records which write-side helpers the mirror consulted, with scripted returns. */
function makeLib (overrides = {}) {
  const calls = { resolveTask: [], backfill: [], reanchor: [] }
  const lib = {
    CliError,
    parseDate: () => STUB_TS,
    resolveCategory: () => 42,
    resolveTask: ref => { calls.resolveTask.push(ref); return { taskId: 'T1', taskContent: 'seed task', dayStart: STUB_TS } },
    reminderDateBackfill: (target, patch) => { calls.backfill.push([target, patch]) },
    dateChangeReminderPatch: (target, todoTime) => { calls.reanchor.push([target, todoTime]); return { reminderTime: STUB_TS + 5 * 60 * 1000, reminderOffsets: [10] } },
    ...overrides
  }
  return { lib, calls }
}

const mirror = (opts, overrides = {}) => {
  const { lib, calls } = makeLib(overrides)
  return { ...editDryMirror({ opts, lib, isDateClear, isReminderClear, range3 }), calls }
}

test('empty/whitespace --content throws USAGE exactly like the real write', () => {
  for (const bad of ['', '   ']) {
    assert.throws(() => mirror({ _: ['T1'], content: bad }), e => e.code === 'USAGE' && /--content cannot be empty/.test(e.message),
      `content ${JSON.stringify(bad)} must be rejected`)
  }
})

test('explicit field values map onto the real patch keys (presence checks, not truthiness)', () => {
  // no --important here on purpose: the important<->priority coupling has its own test below
  const { patch, target } = mirror({ _: ['T1'], content: 'renamed', desc: 'the what', urgent: '0' })
  assert.deepEqual(patch, { taskContent: 'renamed', taskDescribe: 'the what', urgent: 0 })
  assert.equal(mirror({ _: ['T1'], urgent: '2' }).patch.urgent, 1, 'a truthy --urgent maps to 1')
  assert.deepEqual(target, { taskId: 'T1', taskContent: 'seed task', dayStart: STUB_TS })
})

test('--date none mirrors the full clear shape and skips backfill + re-anchor', () => {
  const { patch, calls } = mirror({ _: ['T1'], date: 'none' })
  assert.equal(patch.todoTime, 0)
  assert.equal(patch.reminderTime, 0, 'reminders die with the date (B3/B13)')
  assert.deepEqual(patch.reminderOffsets, [])
  assert.deepEqual(patch.reminderExtra, [])
  assert.equal(patch.wouldClearChips, true, 'the clear also removes the anchored chips')
  assert.equal(calls.backfill.length, 0, 'the dateless backfill is skipped on a CLEAR (W90 F2)')
  assert.equal(calls.reanchor.length, 0, 'no re-anchor when the day is cleared, not moved')
})

test('--date <real day> sets todoTime, feeds the dateless backfill and merges the re-anchor', () => {
  const { patch, calls } = mirror({ _: ['T1'], date: '2026-11-20' })
  assert.equal(patch.todoTime, STUB_TS)
  assert.equal(calls.backfill.length, 1, 'dateless backfill resolves the target ONCE and runs on a real day')
  assert.deepEqual(calls.backfill[0][0], { taskId: 'T1', taskContent: 'seed task', dayStart: STUB_TS })
  assert.equal(calls.reanchor.length, 1, 'the reschedule re-anchor carries reminders along (W42 F3 #2)')
  assert.equal(patch.reminderTime, STUB_TS + 5 * 60 * 1000, 'the re-anchor patch is merged into the preview')
  assert.deepEqual(patch.reminderOffsets, [10])
})

test('an explicit --reminder suppresses the reschedule re-anchor (W42 F3 #2)', () => {
  const { patch, calls } = mirror({ _: ['T1'], date: '2026-11-20', reminder: '2026-12-05 09:30' })
  assert.equal(patch.todoTime, STUB_TS)
  assert.equal(patch.reminderTime, STUB_TS, '--reminder wins over the re-anchor')
  assert.deepEqual(patch.reminderOffsets, undefined, 'the scripted re-anchor values must NOT leak in')
  assert.equal(calls.reanchor.length, 0)
})

test('--reminder none clears the anchored rows; a real --reminder parses through parseDate', () => {
  const cleared = mirror({ _: ['T1'], reminder: 'none' }).patch
  assert.deepEqual({ reminderTime: cleared.reminderTime, reminderOffsets: cleared.reminderOffsets, reminderExtra: cleared.reminderExtra },
    { reminderTime: 0, reminderOffsets: [], reminderExtra: [] })
  const kept = mirror({ _: ['T1'], reminder: '2026-12-05 09:30' }).patch
  assert.equal(kept.reminderTime, STUB_TS)
})

test('priority is bounded 0-3 in dry-run too (same USAGE the real run throws)', () => {
  assert.throws(() => mirror({ _: ['T1'], priority: '9' }), e => e.code === 'USAGE' && /priority must be within 0-3/.test(e.message))
})

test('the priority<->important coupling is previewed exactly like the real write (D17)', () => {
  assert.equal(mirror({ _: ['T1'], priority: '3' }).patch.important, 1, 'priority 3 implies important')
  assert.equal(mirror({ _: ['T1'], priority: '1' }).patch.important, 0, 'priority 1 implies not important')
  assert.equal(mirror({ _: ['T1'], priority: '3', important: '0' }).patch.important, 0, 'an explicit --important wins over the coupling')
  assert.equal(mirror({ _: ['T1'], important: '1' }).patch.priority, 3, 'important alone lifts priority to 3')
  assert.equal(mirror({ _: ['T1'], important: '0' }).patch.priority, 1, 'not-important alone drops priority to 1')
})

test('--deadline accepts the same clear words as --date/--reminder', () => {
  assert.equal(mirror({ _: ['T1'], deadline: 'clear' }).patch.deadlineTs, 0, 'a clear word must not reach parseDate')
  assert.equal(mirror({ _: ['T1'], deadline: '2026-11-21' }).patch.deadlineTs, STUB_TS)
})

test('--category resolves to an id, or falls back to 0 (unfiled)', () => {
  assert.equal(mirror({ _: ['T1'], category: 'work' }).patch.categoryId, 42)
  assert.equal(mirror({ _: ['T1'], category: 'ghost' }, { resolveCategory: () => 0 }).patch.categoryId, 0)
})

test('--difficulty is bounded via range3; the bare flag form (true) is skipped', () => {
  assert.equal(mirror({ _: ['T1'], difficulty: '2' }).patch.difficulty, 2)
  assert.throws(() => mirror({ _: ['T1'], difficulty: '7' }), e => e.code === 'USAGE' && /difficulty must be within 0-3/.test(e.message))
  assert.equal(mirror({ _: ['T1'], difficulty: true }).patch.difficulty, undefined, 'a bare --difficulty carries no value')
})

test('bare --estimate throws USAGE; the trailing sub-ops preview under wouldApply (W92 F3)', () => {
  assert.throws(() => mirror({ _: ['T1'], estimate: true }), e => e.code === 'USAGE' && /--estimate requires a value/.test(e.message))
  const { wouldApply } = mirror({ _: ['T1'], 'remind-offset': '10,30', 'remind-extra': '2026-12-06 14:00', estimate: '7' })
  assert.deepEqual(wouldApply, { reminderOffsets: '10,30', reminderExtra: '2026-12-06 14:00', estimate: '7' },
    'the raw values the real path feeds setReminderOffsets/setReminderExtra/setEstimate')
  const bareSkipped = mirror({ _: ['T1'], 'remind-offset': true, 'remind-extra': true, estimate: 0 })
  assert.deepEqual(bareSkipped.wouldApply, { estimate: 0 }, 'a bare sub-op flag is skipped; a real 0 estimate still applies')
  assert.equal(mirror({ _: ['T1'] }).wouldApply, null, 'no sub-ops -> no wouldApply section at all')
})
