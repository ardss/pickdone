#!/usr/bin/env node
/**
 * PickDone MCP Server — zero third-party dependencies, JSON-RPC 2.0 over stdio
 * (Model Context Protocol: initialize → notifications/initialized → tools/list → tools/call).
 *
 * Data access is DELEGATED to the existing CLI lib (pickdone/cli/lib.js) — the same SQLite
 * single source the CLI and the App use. Nothing here re-implements data access.
 *
 * Default posture is READ-ONLY: the four write-capable tools refuse to run unless BOTH
 *   1. the server was started with writes enabled (`pickdone mcp --allow-writes` or
 *      MCP_ALLOW_WRITES=1), AND
 *   2. the CLI's own isolation gate passes (lib.assertIsolationForWrite — an explicit
 *      TODO_DB_DIR pointing at an isolated data dir; the real user DB is never touched
 *      from an MCP session without that explicit override).
 * This mirrors the CLI's `--dry-run`/isolation contract at the server boundary.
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

/* ---------------- tool registry ---------------- */

const listTasks = (args = {}) => {
  const quadArg = args.quad != null ? String(args.quad) : undefined
  let quad = null
  if (quadArg != null) {
    const q = quadArg.toLowerCase().replace(/^q/, '')
    if (!['1', '2', '3', '4'].includes(q)) throw new lib.CliError('quad must be one of q1|q2|q3|q4', 'USAGE')
    quad = { important: q === '1' || q === '2' ? 1 : 0, urgent: q === '1' || q === '3' ? 1 : 0 }
  }
  const rows = lib.listTodos({
    range: args.range != null ? String(args.range) : undefined,
    done: typeof args.done === 'boolean' ? args.done : undefined,
    noDate: typeof args.noDate === 'boolean' ? args.noDate : undefined,
    keyword: args.keyword != null ? String(args.keyword) : undefined,
    category: args.category != null ? lib.resolveCategory(String(args.category)) : null,
    limit: Number.isFinite(Number(args.limit)) ? Number(args.limit) : undefined,
    quad
  })
  return rows.map(t => ({ taskId: t.taskId, content: t.taskContent, date: t.todoTime || null, done: !!t.complete, category: t.categoryId ?? null, priority: t.priority ?? null }))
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
  const patch = {}
  if (args.content != null) patch.taskContent = String(args.content)
  if (args.desc != null) patch.taskDescribe = String(args.desc)
  if (args.date !== undefined) patch.todoTime = (args.date === null || args.date === 'none') ? 0 : lib.parseDate(String(args.date))
  if (args.category != null) patch.categoryId = lib.resolveCategory(String(args.category)) || 0
  if (args.priority != null) { const n = Number(args.priority); if (!(n >= 0 && n <= 3)) throw new lib.CliError('priority must be within 0-3', 'USAGE'); patch.priority = n }
  if (!Object.keys(patch).length) throw new lib.CliError('nothing to update (give content/desc/date/category/priority)', 'USAGE')
  const updated = lib.patchTodo(t.taskId, patch)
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

const WRITE_TOOLS = new Set(['pickdone_add_task', 'pickdone_complete_task', 'pickdone_update_task'])

const TOOLS = [
  {
    name: 'pickdone_overview',
    description: 'PickDone task overview: today done/total, overdue, no-date (inbox), next 7 days, completed total, recycle bin, categories.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'pickdone_list_tasks',
    description: 'List PickDone tasks. Defaults to today; range: today|tomorrow|week|next7d|overdue|future; use noDate:true for the inbox, all:true for everything, quad q1..q4 for quadrants.',
    inputSchema: {
      type: 'object',
      properties: {
        range: { type: 'string', enum: ['today', 'tomorrow', 'week', 'next7d', 'overdue', 'future'] },
        all: { type: 'boolean', description: 'ignore the date window and list everything' },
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
  }
]

/* ---------------- write gate (same isolation contract as the CLI) ---------------- */

function assertWriteAllowed (tool) {
  if (!WRITE_TOOLS.has(tool)) return
  const flagOn = process.env.MCP_ALLOW_WRITES === '1'
  if (!flagOn) {
    throw new lib.CliError('MCP write tools are disabled (read-only server). Start the server with `pickdone mcp --allow-writes` (or MCP_ALLOW_WRITES=1) after the user explicitly approved writes.', 'WRITES_DISABLED')
  }
  // Same gate the CLI applies before every write: an explicit isolated data dir, never the real user DB.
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
    return rpcResult(id, {
      protocolVersion: (params && params.protocolVersion) || PROTOCOL_VERSION,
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
      const data = name === 'pickdone_overview'
        ? lib.overview()
        : name === 'pickdone_list_tasks'
          ? listTasks(args)
          : name === 'pickdone_search_tasks'
            ? searchTasks(args)
            : name === 'pickdone_add_task'
              ? addTask(args)
              : name === 'pickdone_complete_task'
                ? completeTask(args)
                : name === 'pickdone_update_task'
                  ? updateTask(args)
                  : weeklyReviewContext()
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

/** Handle one parsed JSON-RPC message (exported for tests). */
export function handleMessage (msg) {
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
