/**
 * W81 F2 — repeatOn's batch expansion must keep the min-512 descending taskSort chain WITHIN
 * a day when several instances land on the SAME scheduled day.
 *
 * The D22 perf pass gave the expansion loop one pre-fetched allRows snapshot, but never wrote
 * each minted instance's taskSort back into it — so two instances expanding onto the same day
 * both computed their sort from the same stale snapshot and received an IDENTICAL taskSort,
 * violating the bottom-insert min-512 descending-chain contract.
 *
 * Same-day batch landing is reached through the engine itself: a 'day'-type rule with a
 * sub-day repeatInterval (rule objects are stored raw; only the CLI flag is integer-validated —
 * synced rule payloads can carry fractional intervals) expands base, base+12h, base+24h, ... —
 * the base+24h and base+36h instances share one dayStart.
 *
 * Pinned at the cli/lib-repeat.cjs factory boundary with an in-memory row store: the real
 * SQLite layer enforces idx_todos_repeat_day (UNIQUE recurGroupId+day for live rows) and would
 * mask the sort arithmetic behind a constraint error, but the module's observable contract —
 * "each batch instance sees its batch predecessors when computing its sort" — is tested here
 * exactly as the module consumes it (the open/commit deps).
 *
 * Run: node --test tests/unit/cli/repeat-batch-same-day-sort-chain.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import dayjs from 'dayjs'

const require_ = createRequire(import.meta.url)
const core = require_('../../../src/main/core/todo-core.js')
const buildRepeatModule = require_('../../../cli/lib-repeat.cjs')

const dayStartOf = ts => +dayjs(ts).startOf('day')

/** Minimal facade with the exact deps repeatOn consumes; minted todo rows are captured. */
function makeDeps (template) {
  const minted = []
  const rows = [template]
  const deps = {
    open: () => ({ call: (op, args) => { if (op === 'queryTodos') return rows.filter(r => !r.delete); return null } }),
    commit: (op, cmd, args) => { if (op === 'todo' && cmd === 'put') { const row = Array.isArray(args) ? args[0] : args; rows.push(row); minted.push(row) } },
    audit: { record () { /* no-op */ } },
    CliError: class CliError extends Error { constructor (msg, code) { super(msg); this.code = code } },
    dayjs,
    core,
    resolveTask: (input, list) => list.find(t => t.taskId === input) || list[0],
    liveTasks: () => rows,
    normKey: s => String(s || '').toLowerCase(),
    settingsDoc: () => ({}),
    chipsSnapshotForDelete: () => {},
    dayStartOf,
    clampEstimate: v => v,
    getEstimateOf: () => 0,
    estimateKey: () => 'estimate:0',
    _minted: minted
  }
  return deps
}

function makeTemplate (todoTime, taskSort) {
  const now = Date.now()
  return {
    complete: false, createTime: now, delete: false,
    reminderTime: 0, reminderOffsets: [], reminderExtra: [], estimate: 0,
    difficulty: 0, priority: 0, deadlineTs: 0, important: 0, urgent: 0,
    repeatId: null, subtasks: null, image: null, files: null,
    categoryId: 0, updateTime: now, syncTime: 0,
    taskContent: 'repeat sort chain probe', taskDescribe: '',
    taskSort, todoTime, userId: 1, status: 'add', version: 0,
    taskId: core.genTaskId(1, now)
  }
}

test('repeatOn batch expansion gives two same-day instances distinct descending taskSorts (1024 then 512)', () => {
  // A mid-morning template: with repeatInterval 0.5 the engine expands base, base+12h,
  // base+24h, base+36h, ...; the >base filter drops base, and base+24h/base+36h (09:00/21:00
  // the next day) are the same-day pair under test. Cap 3 stops the batch there.
  const base = +dayjs().add(1, 'day').startOf('day').hour(9)
  const tpl = makeTemplate(base, 1024)
  const deps = makeDeps(tpl)
  const r = buildRepeatModule(deps).repeatOn(tpl.taskId, { repeatType: 'day', repeatInterval: 0.5, repeatDayCount: 4 }, 3)
  assert.equal(r.made, 3, 'the expansion produced three future instances')
  const minted = deps._minted.slice().sort((a, b) => a.todoTime - b.todoTime)
  const day = dayStartOf(minted[1].todoTime)
  const sameDay = minted.filter(x => dayStartOf(x.todoTime) === day)
  assert.equal(sameDay.length, 2, 'scenario precondition: exactly two instances land on the same day')
  assert.ok(sameDay[0].taskSort !== sameDay[1].taskSort,
    `red before the fix: same-day instances shared the stale-snapshot taskSort (${sameDay[0].taskSort} === ${sameDay[1].taskSort})`)
  assert.ok(sameDay[0].taskSort > sameDay[1].taskSort,
    `the min-512 chain must descend within the day (${sameDay[0].taskSort} → ${sameDay[1].taskSort})`)
  assert.deepEqual(sameDay.map(x => x.taskSort), [1024, 512], 'empty-day baseline 1024, then one min-512 step')
})

test('repeatOn distinct-day expansion keeps the untouched behavior (each fresh day starts at 1024)', () => {
  const base = +dayjs().add(10, 'day').startOf('day')
  const tpl = makeTemplate(base, 1024)
  const deps = makeDeps(tpl)
  const r = buildRepeatModule(deps).repeatOn(tpl.taskId, { repeatType: 'day', repeatInterval: 1, repeatDayCount: 4 }, 3)
  const minted = deps._minted.slice().sort((a, b) => a.todoTime - b.todoTime)
  assert.equal(r.made, 3)
  assert.deepEqual(minted.map(x => x.taskSort), [1024, 1024, 1024, 1024],
    'distinct-day instances each take the empty-day 1024 baseline (unchanged legacy behavior)')
})
