#!/usr/bin/env node
/**
 * PickDone MCP Server — zero third-party dependencies, JSON-RPC 2.0 over stdio
 * (Model Context Protocol: initialize → notifications/initialized → tools/list → tools/call).
 *
 * Data access is DELEGATED to the existing CLI lib (pickdone/cli/lib.js) — the same SQLite
 * single source the CLI and the App use. Nothing here re-implements data access.
 *
 * Write posture: the five write-capable tools (add/complete/update task, plan task, tomato backfill) refuse to run unless BOTH
 *   1. the server was started with writes enabled (`pickdone mcp --allow-writes` or
 *      MCP_ALLOW_WRITES=1), AND
 *   2. one of: the CLI's isolation gate passes (an explicit TODO_DB_DIR pointing at an isolated
 *      data dir), OR the user explicitly enabled "Allow AI writes" in PickDone Settings -> AI
 *      (config.json aiAllowWrite=true, read via lib-ai.cjs — fail-closed on any read error).
 *
 * Read posture (honest statement, W80 F6): read tools are NOT isolated — they open the
 * real user database unless the server process is started with TODO_DB_DIR set, exactly
 * the same documented contract as the CLI's own read commands.
 *
 * Framing: newline-delimited JSON (one request per line, one response per line).
 * Launch (from Claude Desktop / Cursor / Windsurf / any MCP host):
 *   node <repo>/pickdone/cli/mcp-server.mjs
 * or via the CLI subcommand: node <repo>/pickdone/cli/pickdone.js mcp [--allow-writes]
 */
import { createRequire } from 'node:module'
import readline from 'node:readline'
import path from 'node:path'

const require = createRequire(import.meta.url)
const lib = require('./lib.js')

const SERVER_INFO = { name: 'pickdone-mcp', version: '1.0.0' }
const PROTOCOL_VERSION = '2024-11-05'
// Versions this server can actually speak (W80 F4): an initialize request asking for an
// unsupported version gets OUR latest supported version back (per the MCP spec — the client
// then disconnects if it cannot work with it), not a blind echo of the requested string.
const SUPPORTED_PROTOCOL_VERSIONS = ['2024-11-05']

/* ---------------- tool registry ---------------- */

// Same values the schema advertises (and the CLI's `list <token>` accepts). The enum in the
// inputSchema is documentation-only for dispatch — lib.listTodos silently returns the WHOLE
// library for an unknown range (no dayStart filter), so a typo like "tomorow" used to read as
// "everything" with exit 0. Mirror the CLI's W91 USAGE rejection; an ABSENT range keeps the
// no-date/all-tasks query behavior (a real use case, not gated).
const LIST_RANGES = ['today', 'tomorrow', 'week', 'next7d', 'overdue', 'future']

const listTasks = (args = {}) => {
  if (args.range != null && !LIST_RANGES.includes(String(args.range))) {
    throw new lib.CliError(`range must be one of ${LIST_RANGES.join('|')} (got "${args.range}")`, 'USAGE')
  }
  const quadArg = args.quad != null ? String(args.quad) : undefined
  let quad = null
  if (quadArg != null) {
    const q = quadArg.toLowerCase().replace(/^q/, '')
    if (!['1', '2', '3', '4'].includes(q)) throw new lib.CliError('quad must be one of q1|q2|q3|q4', 'USAGE')
    quad = { important: q === '1' || q === '2' ? 1 : 0, urgent: q === '1' || q === '3' ? 1 : 0 }
  }
  // W91-F2: a negative limit passed the Number.isFinite gate and reached db.js, which threw a
  // plain INTERNAL-class Error. Reject it here with a structured USAGE error the model can
  // self-correct from (covers pickdone_search_tasks too — it delegates into listTasks).
  const limitN = args.limit != null ? Number(args.limit) : NaN
  if (Number.isFinite(limitN) && limitN < 0) throw new lib.CliError(`limit must be >= 0 (got ${limitN})`, 'USAGE')
  const rows = lib.listTodos({
    range: args.range != null ? String(args.range) : undefined,
    done: typeof args.done === 'boolean' ? args.done : undefined,
    noDate: typeof args.noDate === 'boolean' ? args.noDate : undefined,
    keyword: args.keyword != null ? String(args.keyword) : undefined,
    category: args.category != null ? lib.resolveCategory(String(args.category)) : null,
    limit: Number.isFinite(limitN) ? limitN : undefined,
    quad
  })
  // W80 F3: lib.listTodos appends a truncation sentinel row ({taskId:null, truncated:true, hint
  // in a non-enumerable taskContent}) when the row cap cut the result. Project it as result
  // meta instead of a phantom task: machines see truncated:true + the hint, and no fake row
  // with taskId null rides in the task list.
  const sentinel = rows.find(r => r && r.truncated === true && r.taskId == null)
  const tasks = rows.filter(r => r !== sentinel).map(t => ({ taskId: t.taskId, content: t.taskContent, date: t.todoTime || null, done: !!t.complete, category: t.categoryId ?? null, priority: t.priority ?? null }))
  return {
    tasks,
    truncated: !!sentinel,
    hint: sentinel ? sentinel.taskContent : null
  }
}

const searchTasks = (args = {}) => {
  const kw = args.keyword != null ? String(args.keyword) : ''
  if (!kw.trim()) throw new lib.CliError('keyword required', 'USAGE')
  return listTasks({ keyword: String(kw).trim(), done: typeof args.done === 'boolean' ? args.done : undefined, limit: args.limit })
}

const addTask = (args = {}) => {
  if (!args.content || !String(args.content).trim()) throw new lib.CliError('content required', 'USAGE')
  return lib.addTodo({
    content: String(args.content),
    desc: args.desc != null ? String(args.desc) : undefined,
    date: args.date != null ? String(args.date) : undefined,
    category: args.category != null ? String(args.category) : undefined,
    difficulty: args.difficulty != null ? Number(args.difficulty) : undefined
  })
}

const completeTask = (args = {}) => {
  const ref = args.taskId != null ? String(args.taskId) : args.ref
  if (!ref) throw new lib.CliError('taskId (id or keyword) required', 'USAGE')
  const r = lib.toggleComplete(ref, true)
  return r.skipped
    ? { skipped: true, taskId: r.completed.taskId, note: 'already complete' }
    : { taskId: r.completed.taskId, completedAt: r.completed.completedAt, renewed: r.renewed ? { taskId: r.renewed.taskId, content: r.renewed.taskContent } : null }
}

const updateTask = (args = {}) => {
  const ref = args.taskId != null ? String(args.taskId) : args.ref
  if (!ref) throw new lib.CliError('taskId (id or keyword) required', 'USAGE')
  const t = lib.resolveTask(ref, lib.liveTasks())
  let patch = {}
  // W93 F4: content:'' / whitespace used to slip past (addTask rejects it at :93; the CLI edit
  // surface rejects it too) and write a BLANK task title. Mirror the addTask guard exactly.
  if (args.content != null) {
    const c = String(args.content).trim()
    if (!c) throw new lib.CliError('content required (must be non-blank)', 'USAGE')
    patch.taskContent = c
  }
  if (args.desc != null) patch.taskDescribe = String(args.desc)
  let dateChanged = false
  let clearDate = false
  // W88 F2: '' used to hit parseDate('') = 0 and clear ONLY todoTime — a partial clear the App
  // can never produce (reminder/chips stranded). Route it through the same full clear path
  // (lib.clearTodoDate) the CLI twin uses: reminder/offsets/extras zeroed + chip snapshot migration.
  if (args.date !== undefined) {
    if (args.date === null || args.date === 'none' || args.date === '') clearDate = true
    else { patch.todoTime = lib.parseDate(String(args.date)); dateChanged = true }
  }
  if (args.category != null) patch.categoryId = lib.resolveCategory(String(args.category)) || 0
  if (args.priority != null) { const n = Number(args.priority); if (!(n >= 0 && n <= 3)) throw new lib.CliError('priority must be within 0-3', 'USAGE'); patch.priority = n }
  if (!clearDate && !Object.keys(patch).length) throw new lib.CliError('nothing to update (give content/desc/date/category/priority)', 'USAGE')
  if (clearDate) {
    const cleared = lib.clearTodoDate(t.taskId)
    let updated = cleared.task
    if (Object.keys(patch).length) updated = lib.patchTodo(t.taskId, patch, { action: 'edit' })
    return { taskId: updated.taskId, content: updated.taskContent, changed: true }
  }
  // W86 F2: a bare todoTime patch split semantics from `edit --date` / `batch date` — the main
  // reminder stayed anchored on the old day and schedule chips stayed on the old day grid.
  // Mirror lib-tags.cjs exec.date: merge dateChangeReminderPatch into the patch (reminder
  // re-anchors to the new day at its original time-of-day, extras shift by the day diff) and
  // migrate the task's chips to the new day after the patch lands.
  if (dateChanged) patch = { ...patch, ...lib.dateChangeReminderPatch(t, patch.todoTime) }
  const updated = lib.patchTodo(t.taskId, patch, { action: 'edit' })
  if (dateChanged) lib.migrateChipsOnDayChange(t.taskId, t.dayStart, updated.dayStart)
  return { taskId: updated.taskId, content: updated.taskContent, changed: true }
}

const weeklyReviewContext = () => {
  // Composed READ-ONLY view for AI deep review: 7-day done/focus trend + today/overdue counters
  // + the live undone pool. Same lib sources the CLI's stats/overview/list use.
  const dayjsLib = require('dayjs')
  const to = dayjsLib().format('YYYY-MM-DD')
  const from = dayjsLib().subtract(6, 'day').format('YYYY-MM-DD')
  return {
    window: { from, to },
    stats: lib.stats({ from, to }),
    overview: lib.overview(),
    ready: lib.listReady().slice(0, 50).map(t => ({ taskId: t.taskId, content: t.taskContent }))
  }
}

// ---- closed-loop tools: the app's own plan -> focus -> auto-log pipeline, exposed to AI ----

const planTask = (args = {}) => {
  const ref = args.taskId != null ? String(args.taskId) : args.ref
  if (!ref) throw new lib.CliError('taskId (id or keyword) required', 'USAGE')
  if (args.time == null) throw new lib.CliError('time required (HH:mm)', 'USAGE')
  return lib.planSet(ref, String(args.time), { date: args.date != null ? String(args.date) : undefined, replace: !!args.replace })
}

const resolveDay = (v, fallbackDays = 0) => {
  // Normalize relative day words (today/tomorrow/+Nd/ISO) to the YYYY-MM-DD backfillRecord expects.
  const dayjs = require('dayjs')
  if (v == null || v === '') return dayjs().add(fallbackDays, 'day').format('YYYY-MM-DD')
  const s = String(v)
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    // W95 (maintenance wave): the shape check alone let impossible calendar dates through —
    // {date:"2026-02-30"} silently returned an EMPTY tomato ledger (the shape passed, the day
    // never existed) while tomato backfill caught the same input via lib-focus's strict parse.
    // Validate calendar validity so both tools fail loud with a USAGE-class error.
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
    const month = Number(m[2])
    const day = Number(m[3])
    const valid = month >= 1 && month <= 12 && day >= 1 && day <= dayjs(`${m[1]}-${m[2]}-01`).daysInMonth()
    if (!valid) throw new lib.CliError(`invalid calendar date: ${s}`, 'USAGE')
    return s
  }
  return dayjs(lib.parseDate(s)).format('YYYY-MM-DD')
}

const tomatoBackfill = (args = {}) => {
  const ref = args.taskId != null ? String(args.taskId) : args.ref
  let taskId = null
  let content = ''
  if (ref) {
    const t = lib.resolveTask(ref, lib.liveTasks())
    taskId = t.taskId
    content = t.taskContent
  }
  const data = lib.backfillRecord({ taskId, content, date: resolveDay(args.date), at: args.at != null ? String(args.at) : '20:00', minutes: args.minutes != null ? Number(args.minutes) : 25 })
  return { backfilled: data.backfilled || data, taskId: taskId || null }
}

// W93 F4: shared list-size normalization for tomatoList/auditLog. The raw `Number(args.limit)`
// chain had two bug classes listTasks' W91 gate already fixed: Number(null)===0 → a
// {limit:null} caller got an EMPTY list instead of the default, and negative values clamped
// silently to 0 instead of a self-correctable USAGE error. Contract: null/''/non-finite →
// default; negative → USAGE; otherwise clamp to max.
const listSizeOr = (raw, dflt, max, what) => {
  if (raw == null || raw === '') return dflt
  const n = Number(raw)
  if (!Number.isFinite(n)) return dflt
  if (n < 0) throw new lib.CliError(`${what} must be >= 0 (got ${n})`, 'USAGE')
  return Math.min(max, n)
}

const tomatoList = (args = {}) => {
  const recs = lib.tomatoRecords().sort((a, b) => (b.endTime || 0) - (a.endTime || 0))
  const dateKey = resolveDay(args.date)
  const limit = listSizeOr(args.limit, 30, 200, 'limit')
  const live = lib.liveTasks()
  return recs.filter(r => r.dateKey === dateKey).slice(0, limit).map(r => ({
    tomatoId: r.tomatoId, dateKey: r.dateKey, endTime: r.endTime, focusDuration: r.focusDuration,
    restDuration: r.restDuration, succeed: r.succeed !== false, manual: !!r.manual,
    focusTaskId: r.focusTaskId || null, content: (live.find(x => x.taskId === r.focusTaskId) || {}).taskContent || r.focus || ''
  }))
}

const auditLog = (args = {}) => {
  const n = listSizeOr(args.n, 20, 200, 'n')
  return { entries: lib.readAuditLog({ n, action: args.action != null ? String(args.action) : undefined }) }
}

const WRITE_TOOLS = new Set(['pickdone_add_task', 'pickdone_complete_task', 'pickdone_update_task', 'pickdone_plan_task', 'pickdone_tomato_backfill'])

const TOOLS = [
  {
    name: 'pickdone_overview',
    description: 'PickDone task overview: today done/total, overdue, no-date (inbox), next 7 days, completed total, recycle bin, categories.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'pickdone_list_tasks',
    description: 'List PickDone tasks. Defaults to today; range: today|tomorrow|week|next7d|overdue|future; use noDate:true for the inbox, quad q1..q4 for quadrants. Result is {tasks, truncated, hint} — truncated:true means the row cap cut the list (raise limit).',
    inputSchema: {
      type: 'object',
      properties: {
        range: { type: 'string', enum: ['today', 'tomorrow', 'week', 'next7d', 'overdue', 'future'] },
        done: { type: 'boolean' },
        noDate: { type: 'boolean', description: 'inbox tasks without a date' },
        keyword: { type: 'string' },
        category: { type: 'string', description: 'category name or id' },
        limit: { type: 'number', description: 'row cap (default 200, max 5000)' },
        quad: { type: 'string', enum: ['q1', 'q2', 'q3', 'q4'] }
      },
      additionalProperties: false
    }
  },
  {
    name: 'pickdone_search_tasks',
    description: 'Search PickDone tasks by keyword in content/description.',
    inputSchema: {
      type: 'object',
      properties: { keyword: { type: 'string' }, done: { type: 'boolean' }, limit: { type: 'number' } },
      required: ['keyword'],
      additionalProperties: false
    }
  },
  {
    name: 'pickdone_add_task',
    description: 'Create a PickDone task. WRITE tool: requires the server to run with writes enabled AND an isolated TODO_DB_DIR. Without --date the task lands in the inbox.',
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string' },
        desc: { type: 'string' },
        date: { type: 'string', description: 'today|tomorrow|+Nd|YYYY-MM-DD[ HH:mm]' },
        category: { type: 'string' },
        difficulty: { type: 'number' }
      },
      required: ['content'],
      additionalProperties: false
    }
  },
  {
    name: 'pickdone_complete_task',
    description: 'Complete a PickDone task (by id or unique keyword). WRITE tool: same gate as pickdone_add_task. Completing a repeat-group instance renews the next one.',
    inputSchema: {
      type: 'object',
      properties: { taskId: { type: 'string', description: 'task id or unique keyword' } },
      required: ['taskId'],
      additionalProperties: false
    }
  },
  {
    name: 'pickdone_update_task',
    description: 'Edit a PickDone task: content, desc, date (string, or null to clear), category, priority 0-3. WRITE tool: same gate as pickdone_add_task.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        content: { type: 'string' },
        desc: { type: 'string' },
        date: { type: ['string', 'null'] },
        category: { type: 'string' },
        priority: { type: 'number' }
      },
      required: ['taskId'],
      additionalProperties: false
    }
  },
  {
    name: 'pickdone_weekly_review_context',
    description: 'Deep-review context bundle (read-only): 7-day done/focus stats, overview counters, and the current ready pool — feed this to an AI weekly review.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'pickdone_plan_task',
    description: 'Place a task on the 24h timeline (schedule chip) at HH:mm. WRITE tool: same gate as pickdone_add_task. date defaults to the task\'s own day.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'task id or unique keyword' },
        time: { type: 'string', description: 'HH:mm (00:00-23:59)' },
        date: { type: 'string', description: 'today|tomorrow|YYYY-MM-DD (optional)' },
        replace: { type: 'boolean', description: 'replace all existing chips for that day' }
      },
      required: ['taskId', 'time'],
      additionalProperties: false
    }
  },
  {
    name: 'pickdone_tomato_backfill',
    description: 'Log a finished focus block to the ledger and the timeline (the same auto-log a completed pomodoro produces). WRITE tool: same gate as pickdone_add_task.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'task id or unique keyword (omit for free focus)' },
        date: { type: 'string', description: 'today|yesterday|YYYY-MM-DD (default today)' },
        at: { type: 'string', description: 'end time HH:mm (default 20:00)' },
        minutes: { type: 'number', description: 'focused minutes (default 25)' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'pickdone_tomato_list',
    description: 'Read the focus ledger (pomodoro records) for a day: duration, success, backfilled flag and the task it is attached to.',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'today|yesterday|YYYY-MM-DD (default today)' },
        limit: { type: 'number', description: 'row cap (default 30, max 200)' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'pickdone_audit_log',
    description: 'Read the audit trail of AI/CLI writes (every automated change is recorded with before/after snapshots).',
    inputSchema: {
      type: 'object',
      properties: {
        n: { type: 'number', description: 'entries (default 20, max 200)' },
        action: { type: 'string', description: 'filter by action, e.g. add / done / tomato.backfill' }
      },
      additionalProperties: false
    }
  }
]

/* ---------------- write gate (same isolation contract as the CLI) ---------------- */

function assertWriteAllowed (tool) {
  if (!WRITE_TOOLS.has(tool)) return
  const flagOn = process.env.MCP_ALLOW_WRITES === '1'
  if (!flagOn) {
    // W93 F4: the old message offered "or enable 'Allow AI writes' in Settings" — but Settings
    // ALONE never satisfies this gate. The real contract is MCP_ALLOW_WRITES=1 AND (an explicit
    // isolated data dir (TODO_DB_DIR) OR the user's Settings -> AI write authorization).
    throw new lib.CliError('MCP write tools are disabled (read-only server). The write gate needs BOTH: MCP_ALLOW_WRITES=1 (start with `pickdone mcp --allow-writes`) AND write authorization for the data dir — either an explicit isolated TODO_DB_DIR, or "Allow AI writes" enabled in PickDone Settings -> AI.', 'WRITES_DISABLED')
  }
  // Same gate the CLI applies before every write: an explicit isolated data dir, or the user's
  // explicit Settings -> AI write authorization (config.json aiAllowWrite=true).
  lib.assertIsolationForWrite()
}

/* ---------------- JSON-RPC / MCP plumbing ---------------- */

function rpcResult (id, result) {
  return { jsonrpc: '2.0', id, result }
}
function rpcError (id, code, message) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } }
}

function toolText (payload, isError = false) {
  return {
    content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2) }],
    isError
  }
}

function dispatch (msg) {
  const { id, method, params } = msg
  if (method === 'initialize') {
    const requested = params && params.protocolVersion
    // W80 F4: echo the requested version only when we support it; otherwise answer with the
    // server's own supported version (MCP spec — the client decides whether to continue).
    const agreed = requested && SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSION
    return rpcResult(id, {
      protocolVersion: agreed,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO
    })
  }
  if (method === 'notifications/initialized' || (method || '').startsWith('notifications/')) {
    return null // notifications get no response
  }
  if (method === 'tools/list') {
    return rpcResult(id, { tools: TOOLS })
  }
  if (method === 'tools/call') {
    const name = params && params.name
    const tool = TOOLS.find(t => t.name === name)
    if (!tool) return rpcError(id, -32602, `unknown tool: ${name}`)
    try {
      assertWriteAllowed(name)
      const args = (params && params.arguments) || {}
      const TOOL_IMPL = {
        pickdone_overview: () => lib.overview(),
        pickdone_list_tasks: () => listTasks(args),
        pickdone_search_tasks: () => searchTasks(args),
        pickdone_add_task: () => addTask(args),
        pickdone_complete_task: () => completeTask(args),
        pickdone_update_task: () => updateTask(args),
        pickdone_weekly_review_context: () => weeklyReviewContext(),
        pickdone_plan_task: () => planTask(args),
        pickdone_tomato_backfill: () => tomatoBackfill(args),
        pickdone_tomato_list: () => tomatoList(args),
        pickdone_audit_log: () => auditLog(args)
      }
      const data = (TOOL_IMPL[name] || weeklyReviewContext)()
      return rpcResult(id, toolText(data))
    } catch (e) {
      // Structured CLI errors (USAGE etc.) are tool-level results, not protocol errors —
      // the model can read the message and correct its arguments.
      return rpcResult(id, toolText(String(e && e.message || e), true))
    }
  }
  if (method === 'ping') return rpcResult(id, {})
  return rpcError(id, -32601, `method not found: ${method}`)
}

/** Handle one parsed JSON-RPC message or batch (exported for tests). */
export function handleMessage (msg) {
  // W80 F5: JSON-RPC 2.0 batch — the 2024-11-05 protocol we declare allows array bodies, but
  // they used to be rejected wholesale as "not a JSON-RPC 2.0 message". Process element-wise
  // and answer with an array of responses (notifications inside a batch produce no entry).
  // Per spec, an empty batch is a single -32600 error.
  if (Array.isArray(msg)) {
    if (!msg.length) return rpcError(null, -32600, 'invalid request: empty batch')
    // W93 F4: a batch of ONLY notifications must emit NO response (JSON-RPC 2.0 spec —
    // notifications are never answered). The old code returned [] (truthy) and the stdio loop
    // wrote a literal '[]' line back to the client.
    const responses = msg.map(entry => handleMessage(entry)).filter(res => res !== null)
    return responses.length ? responses : null
  }
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') {
    return rpcError(null, -32600, 'invalid request: not a JSON-RPC 2.0 message')
  }
  return dispatch(msg)
}

/** Start the stdio loop. Returns the readline interface (exported for tests). */
export function startServer ({ input = process.stdin, output = process.stdout } = {}) {
  const rl = readline.createInterface({ input, terminal: false })
  rl.on('line', line => {
    const trimmed = line.trim()
    if (!trimmed) return
    let msg
    try { msg = JSON.parse(trimmed) } catch {
      const res = rpcError(null, -32700, 'parse error: input line is not valid JSON')
      output.write(JSON.stringify(res) + '\n')
      return
    }
    const res = handleMessage(msg)
    if (res) output.write(JSON.stringify(res) + '\n')
  })
  return rl
}

/* Direct `node mcp-server.mjs` execution — the `pickdone mcp` subcommand imports startServer itself. */
import { pathToFileURL } from 'node:url'
const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (invokedDirectly) {
  startServer()
}
