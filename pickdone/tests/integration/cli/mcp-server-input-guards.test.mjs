/**
 * cli/mcp-server.mjs input guards:
 *   - pickdone_update_task rejects blank/whitespace content with a USAGE-class tool error;
 *   - {limit:null} / {n:null} use the DEFAULT page size (not an empty array); negative values are
 *     USAGE errors, not a silent clamp to 0;
 *   - the write-gate error message states the real contract (MCP_ALLOW_WRITES=1 AND an isolated
 *     data dir or aiAllowWrite), not Settings alone;
 *   - a JSON-RPC batch of only notifications produces NO response (never a literal []); a mixed
 *     batch answers only its requests.
 * Also drives every pickdone_* tool implementation in-process (add/complete/plan/overview/weekly
 * review context/list filters/search/backfill/tomato list/audit log) and the protocol hardening
 * branches (invalid envelopes, methodless requests, missing arguments, blank stdio lines).
 * Runs in-process (handleMessage) on an isolated TODO_DB_DIR with MCP_ALLOW_WRITES=1.
 * Run: node --test tests/integration/cli/mcp-server-input-guards.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import dayjs from 'dayjs'

const PICKDONE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const require = createRequire(import.meta.url)

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-input-guards-'))
process.env.TODO_DB_DIR = sandbox
process.env.MCP_ALLOW_WRITES = '1' // write-gate env leg; TODO_DB_DIR is the isolation leg

const { handleMessage, startServer } = await import('file://' + path.join(PICKDONE_ROOT, 'cli', 'mcp-server.mjs').split(path.sep).join('/'))
const lib = require(path.join(PICKDONE_ROOT, 'cli', 'lib.js'))

const callTool = (name, args) => {
  const res = handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  const text = res.result.content[0].text
  return { isError: res.result.isError === true, text, res }
}

test('update_task rejects blank/whitespace content with a USAGE-class tool error (no blank title write)', () => {
  const t = lib.addTodo({ content: 'seed task w93' })
  const blank = callTool('pickdone_update_task', { taskId: String(t.taskId), content: '   ' })
  assert.ok(blank.isError, 'blank content is a tool-level error')
  assert.match(blank.text, /content required/)
  const after = lib.liveTasks().find(x => x.taskId === t.taskId)
  assert.equal(after.taskContent, 'seed task w93', 'the task title was NOT blanked')
  const empty = callTool('pickdone_update_task', { taskId: String(t.taskId), content: '' })
  assert.ok(empty.isError && /content required/.test(empty.text))
})

test('update_task still accepts real content (guard adds no false failures)', () => {
  const t = lib.addTodo({ content: 'rename me w93' })
  const r = callTool('pickdone_update_task', { taskId: String(t.taskId), content: 'renamed w93' })
  assert.ok(!r.isError, r.text)
  assert.equal(lib.liveTasks().find(x => x.taskId === t.taskId).taskContent, 'renamed w93')
})

test('audit_log {n:null} uses the DEFAULT page size, not an empty array', () => {
  // seed at least one audit entry
  const t = lib.addTodo({ content: 'audit seed w93' })
  lib.patchTodo(t.taskId, { taskContent: 'audit seed w93 edited' }, { action: 'edit' })
  const withNull = callTool('pickdone_audit_log', { n: null })
  assert.ok(!withNull.isError, withNull.text)
  const entries = JSON.parse(withNull.text).entries
  assert.ok(Array.isArray(entries) && entries.length >= 1,
    'null n must fall back to the default (>=1 seeded entry), got ' + entries.length)
})

test('audit_log negative n is a USAGE error, not a silent clamp to 0', () => {
  const r = callTool('pickdone_audit_log', { n: -3 })
  assert.ok(r.isError && /must be >= 0/.test(r.text))
})

test('tomato_list {limit:null} uses the default page size, not an empty array', () => {
  const t = lib.addTodo({ content: 'tomato seed w93' })
  lib.backfillRecord({ taskId: t.taskId, content: 'tomato seed w93', minutes: 25 })
  const withNull = callTool('pickdone_tomato_list', { limit: null })
  assert.ok(!withNull.isError, withNull.text)
  const arr = JSON.parse(withNull.text)
  assert.ok(Array.isArray(arr) && arr.length >= 1, 'null limit must use the default (>=1 seeded record), got ' + withNull.text.slice(0, 120))
  
  
})

test('tomato_list negative limit is a USAGE error, not a silent clamp to 0', () => {
  const r = callTool('pickdone_tomato_list', { limit: -1 })
  assert.ok(r.isError && /must be >= 0/.test(r.text))
})

test('write-gate error message states the REAL contract (flag AND data-dir authorization), not Settings alone', () => {
  delete process.env.MCP_ALLOW_WRITES
  try {
    const r = callTool('pickdone_add_task', { content: 'x' })
    assert.ok(r.isError)
    assert.match(r.text, /MCP_ALLOW_WRITES=1/, 'names the env flag leg')
    assert.match(r.text, /TODO_DB_DIR/, 'names the isolation-dir leg')
    assert.match(r.text, /BOTH/i, 'states the conjunction — Settings alone is not sufficient')
  } finally {
    process.env.MCP_ALLOW_WRITES = '1'
  }
})

test('a JSON-RPC batch of ONLY notifications produces NO response (never a literal [])', () => {
  const res = handleMessage([
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7 } }
  ])
  assert.equal(res, null, 'no response object at all — the stdio loop writes nothing')
})

test('a mixed batch still answers only its requests', () => {
  const res = handleMessage([
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'ping' }
  ])
  assert.equal(res.length, 1)
  assert.equal(res[0].id, 2)
})

/* ---- tool-surface round trips: the remaining pickdone_* implementations dispatched through
 * handleMessage with the write gate armed above (MCP_ALLOW_WRITES=1 + isolated TODO_DB_DIR) ---- */

test('pickdone_add_task creates the row through lib.js; blank content is a USAGE tool error', () => {
  const ok = callTool('pickdone_add_task', { content: 'mcp add probe w93', desc: 'why', date: 'today', difficulty: 2 })
  assert.ok(!ok.isError, ok.text)
  const added = JSON.parse(ok.text)
  assert.ok(added.taskId, 'the created row carries its id')
  const stored = lib.liveTasks().find(x => x.taskId === added.taskId)
  assert.equal(stored.taskContent, 'mcp add probe w93')
  assert.equal(stored.taskDescribe, 'why')
  assert.ok(stored.todoTime, 'the date landed on the row')
  const blank = callTool('pickdone_add_task', { content: '   ' })
  assert.ok(blank.isError && /content required/.test(blank.text), 'the addTask guard mirrors the updateTask one')
})

test('pickdone_complete_task completes once and reports the second call as skipped', () => {
  const t = lib.addTodo({ content: 'complete probe w93' })
  const first = callTool('pickdone_complete_task', { taskId: String(t.taskId) })
  assert.ok(!first.isError, first.text)
  const done = JSON.parse(first.text)
  assert.equal(done.taskId, t.taskId)
  assert.ok(done.completedAt > 0, 'the completion carries a real timestamp')
  assert.equal(done.renewed, null, 'a non-repeat task renews nothing')
  const again = callTool('pickdone_complete_task', { taskId: String(t.taskId) })
  assert.deepEqual(JSON.parse(again.text), { skipped: true, taskId: t.taskId, note: 'already complete' })
  const missing = callTool('pickdone_complete_task', {})
  assert.ok(missing.isError && /taskId \(id or keyword\) required/.test(missing.text))
})

test('pickdone_complete_task accepts the keyword ref form too (taskId omitted)', () => {
  const t = lib.addTodo({ content: 'complete ref probe w93' })
  const r = callTool('pickdone_complete_task', { ref: 'complete ref probe w93' })
  assert.ok(!r.isError, r.text)
  assert.equal(JSON.parse(r.text).taskId, t.taskId)
})

test('pickdone_plan_task places a chip; missing ref/time are USAGE errors', () => {
  const t = lib.addTodo({ content: 'plan probe w93' })
  const noTime = callTool('pickdone_plan_task', { taskId: String(t.taskId) })
  assert.ok(noTime.isError && /time required/.test(noTime.text))
  const noRef = callTool('pickdone_plan_task', { time: '09:00' })
  assert.ok(noRef.isError && /taskId \(id or keyword\) required/.test(noRef.text))
  const ok = callTool('pickdone_plan_task', { ref: 'plan probe w93', time: '09:00' })
  assert.ok(!ok.isError, ok.text)
  const chip = JSON.parse(ok.text)
  assert.equal(chip.taskId, t.taskId)
  assert.deepEqual(chip.chips, ['09:00'], 'planSet returns the re-read chip list for the day')
})

test('pickdone_weekly_review_context composes window/stats/overview/ready (read-only)', () => {
  lib.addTodo({ content: 'weekly review probe w93' })
  const r = callTool('pickdone_weekly_review_context', {})
  assert.ok(!r.isError, r.text)
  const ctx = JSON.parse(r.text)
  assert.equal(ctx.window.from, dayjs().subtract(6, 'day').format('YYYY-MM-DD'), 'the window is the trailing 7 days')
  assert.equal(ctx.window.to, dayjs().format('YYYY-MM-DD'))
  assert.ok(Array.isArray(ctx.stats) && ctx.stats.length >= 1, 'stats rows exist for the window')
  for (const row of ctx.stats) {
    assert.deepEqual(Object.keys(row).sort(), ['day', 'done', 'doneCompleted', 'focusMinutes', 'total'])
  }
  assert.deepEqual(Object.keys(ctx.overview).sort(), ['categories', 'completedTotal', 'noDate', 'overdue', 'recycleBin', 'today', 'upcoming7days'])
  assert.ok(Array.isArray(ctx.ready) && ctx.ready.length <= 50, 'the ready pool is capped at 50')
  assert.ok(ctx.ready.every(t2 => t2.taskId != null && typeof t2.content === 'string'), 'ready rows project {taskId, content}')
})

test('pickdone_overview exposes the counter groups (today block + recycle bin + categories)', () => {
  lib.addTodo({ content: 'overview probe w93', date: 'today' })
  const r = callTool('pickdone_overview', {})
  assert.ok(!r.isError, r.text)
  const ov = JSON.parse(r.text)
  assert.deepEqual(Object.keys(ov).sort(), ['categories', 'completedTotal', 'noDate', 'overdue', 'recycleBin', 'today', 'upcoming7days'])
  assert.ok(ov.today.total >= 1, 'the dated seed is counted in the today block')
})

test('pickdone_update_task: ref form, desc, category, priority bound, date move and null clear', () => {
  lib.addCategory('w93 upd cat')
  const t = lib.addTodo({ content: 'update probe w93', date: 'today' })
  const byRef = callTool('pickdone_update_task', { ref: 'update probe w93', desc: 'the new why', category: 'w93 upd cat', priority: 3 })
  assert.ok(!byRef.isError, byRef.text)
  let stored = lib.liveTasks().find(x => x.taskId === t.taskId)
  assert.equal(stored.taskDescribe, 'the new why')
  assert.equal(stored.priority, 3)
  const catId = lib.resolveCategory('w93 upd cat')
  assert.equal(stored.categoryId, catId, 'the category resolved to the real id')
  const badPriority = callTool('pickdone_update_task', { taskId: String(t.taskId), priority: 9 })
  assert.ok(badPriority.isError && /priority must be within 0-3/.test(badPriority.text))
  const moved = callTool('pickdone_update_task', { taskId: String(t.taskId), date: '2026-11-25' })
  assert.ok(!moved.isError, moved.text)
  stored = lib.liveTasks().find(x => x.taskId === t.taskId)
  assert.equal(stored.todoTime, lib.parseDate('2026-11-25'), 'a real date routes through the re-anchor path')
  const cleared = callTool('pickdone_update_task', { taskId: String(t.taskId), date: null })
  assert.ok(!cleared.isError, cleared.text)
  stored = lib.liveTasks().find(x => x.taskId === t.taskId)
  assert.equal(stored.todoTime, 0, 'date:null routes through the full clearTodoDate path')
  const nothing = callTool('pickdone_update_task', { taskId: String(t.taskId) })
  assert.ok(nothing.isError && /nothing to update/.test(nothing.text))
})

test('pickdone_search_tasks: keyword hit with done/limit filters; blank keyword is USAGE', () => {
  lib.addTodo({ content: 'search needle w93 unique' })
  const hit = callTool('pickdone_search_tasks', { keyword: 'search needle w93 unique', done: false, limit: 5 })
  assert.ok(!hit.isError, hit.text)
  const data = JSON.parse(hit.text)
  assert.equal(data.tasks.length, 1)
  assert.equal(data.tasks[0].content, 'search needle w93 unique')
  assert.equal(data.truncated, false, 'a clean hit is not truncated')
  const blank = callTool('pickdone_search_tasks', { keyword: '   ' })
  assert.ok(blank.isError && /keyword required/.test(blank.text))
})

test('pickdone_list_tasks quad filter: q1 keeps important+urgent, q3 urgent-only, q4 neither; bad quad is USAGE', () => {
  const q1 = lib.addTodo({ content: 'quad probe q1 w93' })
  const q3 = lib.addTodo({ content: 'quad probe q3 w93' })
  const q4 = lib.addTodo({ content: 'quad probe q4 w93' })
  lib.patchTodo(q1.taskId, { important: 1, urgent: 1 }, { action: 'edit' })
  lib.patchTodo(q3.taskId, { important: 0, urgent: 1 }, { action: 'edit' })
  const topRight = JSON.parse(callTool('pickdone_list_tasks', { quad: 'q1' }).text)
  assert.ok(topRight.tasks.some(x => x.taskId === q1.taskId), 'q1 returns the important+urgent task')
  assert.ok(!topRight.tasks.some(x => x.taskId === q3.taskId), 'q1 must not return the urgent-only task')
  const bottomLeft = JSON.parse(callTool('pickdone_list_tasks', { quad: 'q3' }).text)
  assert.ok(bottomLeft.tasks.some(x => x.taskId === q3.taskId), 'q3 keeps the urgent-only task')
  assert.ok(!bottomLeft.tasks.some(x => x.taskId === q1.taskId), 'q3 must not return the important+urgent task')
  const nothing = JSON.parse(callTool('pickdone_list_tasks', { quad: 'q4' }).text)
  assert.ok(nothing.tasks.some(x => x.taskId === q4.taskId), 'q4 keeps the plain (neither) task')
  const bad = callTool('pickdone_list_tasks', { quad: 'q9' })
  assert.ok(bad.isError && /quad must be one of q1\|q2\|q3\|q4/.test(bad.text))
})

test('pickdone_list_tasks noDate/category filters and a finite positive limit reach lib.listTodos', () => {
  lib.addCategory('w93 list cat')
  const catted = lib.addTodo({ content: 'cat list probe w93', category: 'w93 list cat' })
  const inbox = lib.addTodo({ content: 'inbox list probe w93' })
  const listed = JSON.parse(callTool('pickdone_list_tasks', { category: 'w93 list cat' }).text)
  const catId = lib.resolveCategory('w93 list cat')
  assert.ok(listed.tasks.some(x => x.taskId === catted.taskId), 'the categorized probe is found by name')
  assert.ok(listed.tasks.every(x => x.category === catId), 'every returned row belongs to the resolved category')
  const noDate = JSON.parse(callTool('pickdone_list_tasks', { noDate: true, keyword: 'inbox list probe w93' }).text)
  assert.deepEqual(noDate.tasks.map(x => x.taskId), [inbox.taskId], 'noDate keeps the undated probe only')
  const limited = callTool('pickdone_list_tasks', { keyword: 'w93', limit: 5000 })
  assert.ok(!limited.isError, limited.text)
  assert.ok(JSON.parse(limited.text).tasks.every(x => x.taskId != null), 'a finite limit still returns real rows')
})

test('pickdone_tomato_backfill: task ref + relative day word, and the free-focus form', () => {
  const t = lib.addTodo({ content: 'backfill probe w93' })
  const r = callTool('pickdone_tomato_backfill', { ref: 'backfill probe w93', date: 'yesterday', at: '21:15', minutes: 30 })
  assert.ok(!r.isError, r.text)
  const body = JSON.parse(r.text)
  assert.equal(body.taskId, t.taskId)
  assert.equal(body.backfilled.dateKey, dayjs().subtract(1, 'day').format('YYYY-MM-DD'), 'the relative day word resolves to yesterday')
  assert.equal(body.backfilled.focusDuration, 30, 'the explicit duration lands on the ledger row')
  const free = callTool('pickdone_tomato_backfill', { minutes: 15 })
  assert.ok(!free.isError, free.text)
  const freeBody = JSON.parse(free.text)
  assert.equal(freeBody.taskId, null, 'no ref means a free-focus row')
  assert.equal(freeBody.backfilled.focusDuration, 15)
})

test('pickdone_tomato_list: rows resolve the live task content; limit caps the day rows', () => {
  const yesterday = JSON.parse(callTool('pickdone_tomato_list', { date: 'yesterday' }).text)
  const withTask = yesterday.find(x => x.focusTaskId != null)
  assert.ok(withTask, 'the attached backfill row is listed for its day')
  assert.equal(withTask.content, 'backfill probe w93', 'content resolves through liveTasks when the task is live')
  assert.equal(withTask.succeed, true, 'a backfilled row records success')
  const today = JSON.parse(callTool('pickdone_tomato_list', { date: 'today' }).text)
  assert.ok(today.some(x => x.focusTaskId === null), 'the free-focus row (defaulted to today) is listed too')
  const limited = JSON.parse(callTool('pickdone_tomato_list', { date: 'yesterday', limit: 1 }).text)
  assert.equal(limited.length, 1, 'a positive limit caps the rows')
})

test('pickdone_audit_log: an action filter returns only that action; an oversized n clamps to the cap', () => {
  const t = lib.addTodo({ content: 'audit action probe w93' })
  lib.patchTodo(t.taskId, { taskContent: 'audit action probe w93 edited' }, { action: 'edit' })
  const edits = JSON.parse(callTool('pickdone_audit_log', { action: 'edit' }).text)
  assert.ok(edits.entries.length >= 1, 'at least the seeded edit entry is returned')
  assert.ok(edits.entries.every(e => e.action === 'edit'), 'the action filter reaches lib.readAuditLog')
  const clamped = JSON.parse(callTool('pickdone_audit_log', { n: 100000 }).text)
  assert.ok(Array.isArray(clamped.entries) && clamped.entries.length <= 200, 'a huge n clamps to the 200 cap')
})

test('protocol hardening: null/non-2.0 messages are -32600; a methodless request is -32601; tools/call without arguments still dispatches', () => {
  assert.equal(handleMessage(null).error.code, -32600, 'a null body is an invalid request, not a crash')
  assert.equal(handleMessage({ jsonrpc: '1.0', id: 1, method: 'ping' }).error.code, -32600, 'a non-2.0 envelope is rejected')
  const methodless = handleMessage({ jsonrpc: '2.0', id: 2 })
  assert.equal(methodless.error.code, -32601)
  assert.match(methodless.error.message, /method not found/)
  const bare = handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'pickdone_overview' } })
  assert.ok(!bare.error && bare.result.content, 'missing params.arguments defaults to {}')
})

test('startServer ignores blank lines without answering them', async () => {
  const { PassThrough } = await import('node:stream')
  const input = new PassThrough()
  const chunks = []
  const output = new PassThrough()
  output.on('data', d => chunks.push(d.toString()))
  const rl = startServer({ input, output })
  input.write('\n')
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) + '\n')
  await new Promise(r => setTimeout(r, 50))
  rl.close()
  const lines = chunks.join('').trim().split('\n').filter(Boolean)
  assert.equal(lines.length, 1, 'exactly one response: the blank line produced none')
  assert.equal(JSON.parse(lines[0]).id, 1)
})

/* ---- argument-form parity: every optional field also works when ABSENT, and the alternate
 * argument forms (taskId vs ref, explicit date, bare defaults) dispatch the same impls ---- */

test('pickdone_add_task: the bare content-only form and an explicit category both work', () => {
  lib.addCategory('w93 add cat')
  const bare = callTool('pickdone_add_task', { content: 'bare add probe w93' })
  assert.ok(!bare.isError, bare.text)
  const bareRow = lib.liveTasks().find(x => x.taskId === JSON.parse(bare.text).taskId)
  assert.ok(bareRow.taskId, 'the inbox add carries no date/desc/difficulty')
  const catted = callTool('pickdone_add_task', { content: 'catted add probe w93', category: 'w93 add cat' })
  assert.ok(!catted.isError, catted.text)
  const catId = lib.resolveCategory('w93 add cat')
  assert.equal(lib.liveTasks().find(x => x.taskId === JSON.parse(catted.text).taskId).categoryId, catId,
    'the category name resolved onto the row')
})

test('pickdone_search_tasks: an absent keyword is USAGE; the minimal keyword form works without done', () => {
  lib.addTodo({ content: 'minimal search probe w93' })
  const none = callTool('pickdone_search_tasks', {})
  assert.ok(none.isError && /keyword required/.test(none.text), 'no keyword at all is the same USAGE as a blank one')
  const minimal = callTool('pickdone_search_tasks', { keyword: 'minimal search probe w93' })
  assert.ok(!minimal.isError, minimal.text)
  assert.equal(JSON.parse(minimal.text).tasks.length, 1)
})

test('pickdone_update_task: a missing ref is USAGE; desc survives a date:null clear in one call', () => {
  const noRef = callTool('pickdone_update_task', {})
  assert.ok(noRef.isError && /taskId \(id or keyword\) required/.test(noRef.text))
  const t = lib.addTodo({ content: 'clear-with-desc probe w93', date: 'today' })
  const r = callTool('pickdone_update_task', { taskId: String(t.taskId), date: null, desc: 'survives the clear' })
  assert.ok(!r.isError, r.text)
  const stored = lib.liveTasks().find(x => x.taskId === t.taskId)
  assert.equal(stored.todoTime, 0, 'the clear still went through clearTodoDate')
  assert.equal(stored.taskDescribe, 'survives the clear', 'the remaining patch keys applied after the clear')
})

test('pickdone_plan_task: an explicit --date places the chip on that day, not today', () => {
  lib.addTodo({ content: 'plan dated probe w93' })
  const r = callTool('pickdone_plan_task', { ref: 'plan dated probe w93', time: '10:30', date: '2026-11-25' })
  assert.ok(!r.isError, r.text)
  const chip = JSON.parse(r.text)
  assert.equal(chip.day, '2026-11-25')
  assert.deepEqual(chip.chips, ['10:30'])
})

test('pickdone_tomato_backfill: the taskId form and the default 25-minute duration both work', () => {
  const t = lib.addTodo({ content: 'backfill id form probe w93' })
  const r = callTool('pickdone_tomato_backfill', { taskId: String(t.taskId), date: 'today' })
  assert.ok(!r.isError, r.text)
  const body = JSON.parse(r.text)
  assert.equal(body.taskId, t.taskId, 'the taskId argument form resolves like the ref form')
  assert.equal(body.backfilled.focusDuration, 25, 'an omitted minutes lands on the documented default')
})

test('pickdone_audit_log: a non-numeric n falls back to the default page size (no crash)', () => {
  const r = callTool('pickdone_audit_log', { n: 'abc' })
  assert.ok(!r.isError, r.text)
  assert.ok(Array.isArray(JSON.parse(r.text).entries))
})

test('pickdone_complete_task: completing a repeat-group instance reports the renewed next one', () => {
  const t = lib.addTodo({ content: 'repeat renewal tool probe w93', date: 'today' })
  lib.repeatOn(String(t.taskId), lib.buildRepeatRule({ type: 'daily' }), 3)
  // renewal (ensureNextRepeatInstance semantics) fires only when the LATEST instance of the
  // group is completed — repeatOn pre-expands 3 future copies, so complete the one whose
  // dayStart is highest, not today's seed row
  const rid = lib.resolveTask(String(t.taskId)).repeatId
  const group = lib.liveTasks().filter(x => x.repeatId === rid).sort((a, b) => a.dayStart - b.dayStart)
  const latest = group[group.length - 1]
  const r = callTool('pickdone_complete_task', { taskId: String(latest.taskId) })
  assert.ok(!r.isError, r.text)
  const body = JSON.parse(r.text)
  assert.ok(body.renewed, 'completing the latest repeat instance renews the next one')
  assert.ok(!group.some(x => x.taskId === body.renewed.taskId), 'the renewal is a brand-new row, not an existing group member')
  assert.equal(typeof body.renewed.content, 'string')
})
